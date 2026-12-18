// Spell checking: red squiggles under misspelled words, and spell mode to fix them.
//
// The server checks the words (American English, Aspell; British spellings are errors) and
// knows each document's own words (texdojo.toml [spell] words) and the person's. This file
// decides which words a reader sees (LaTeX commands, keys, math and code are skipped), keeps
// a cache so a word goes over the wire once, and runs spell mode: ␣z or :Spell steps through
// the errors like a search with n/N, with an overlay over the preview listing the fixes and
// keys. Both apps use it: Electron draws the overlay in the page, the native app natively.

import type { CheckAnswer, SpellMenu, SpellMenuItem, SuggestAnswer, WordScope } from "../shared/types.js";
export type { CheckAnswer, SpellMenu, SpellMenuItem, SuggestAnswer, WordScope };

/** Commands whose arguments are keys or code, never text (src/spell/tex.rs has the same). */
const KEY_ARG_CMDS = new Set([
  "ref", "eqref", "cref", "Cref", "autoref", "pageref", "nameref", "vref", "label",
  "cite", "citep", "citet", "citealt", "citeauthor", "citeyear", "parencite", "textcite", "autocite", "footcite", "nocite",
  "usepackage", "RequirePackage", "documentclass", "includegraphics", "input", "include", "includeonly",
  "bibliography", "bibliographystyle", "addbibresource", "url", "path",
  "si", "SI", "qty", "num", "unit", "ang", "SIrange", "numrange", "qtyrange", "ce",
  "color", "pagecolor", "hspace", "vspace", "setlength", "addtolength", "setcounter", "addtocounter",
  "newcommand", "renewcommand", "providecommand", "newenvironment", "renewenvironment", "DeclareMathOperator", "def",
  "gls", "Gls", "glspl", "Glspl", "acrshort", "acrlong", "acrfull", "ac", "Ac", "acp", "acs", "acl",
  "hypersetup", "geometry", "graphicspath", "inputminted", "lstinputlisting", "pgfplotsset", "tikzset", "usetikzlibrary", "sisetup",
]);
/** The first braced argument is a key, the rest text (\href{url}{text}). */
const FIRST_KEY_CMDS = new Set(["href", "textcolor", "colorbox", "hyperref"]);
/** The rest is read verbatim up to a delimiter. */
const VERB_CMDS = new Set(["verb", "Verb", "lstinline", "mintinline"]);
/** Environments of math, pictures or code: nothing in them is checked. */
const SKIP_ENVS = new Set([
  "equation", "equation*", "align", "align*", "alignat", "alignat*", "flalign", "flalign*", "gather", "gather*",
  "multline", "multline*", "eqnarray", "eqnarray*", "math", "displaymath", "dmath", "dmath*",
  "tikzpicture", "pgfpicture", "circuitikz", "axis", "forest",
  "verbatim", "verbatim*", "Verbatim", "lstlisting", "minted", "comment", "filecontents", "filecontents*",
]);
/** BibTeX fields whose words a reader sees. */
const BIB_FIELDS = new Set(["title", "booktitle", "abstract", "note", "annote"]);

/** A word in the text: offsets into it, end exclusive. */
export interface WordAt {
  from: number;
  to: number;
  word: string;
}

const isLetter = (c: string) => /\p{L}/u.test(c);
const isApos = (c: string) => c === "'" || c === "’";

/** A word worth checking: two letters or more, no capital past the first (acronyms, LuaLaTeX). */
export function keepWord(w: string): boolean {
  return [...w].filter(isLetter).length >= 2 && !/\p{Lu}/u.test([...w].slice(1).join(""));
}

/** The index past the group that opens at `i`, nesting counted. */
function closeGroup(t: string, i: number, open: string, shut: string): number {
  let depth = 0;
  for (let j = i; j < t.length; j++) {
    const c = t[j];
    if (c === "\\") {
      j++;
      continue;
    }
    if (c === open) depth++;
    else if (c === shut && --depth === 0) return j + 1;
  }
  return t.length;
}

/** Past spaces, `*`, and `[…]` and `{…}` groups (at most `max` braced ones). */
function skipArgs(t: string, i: number, max: number): number {
  let braced = 0;
  if (t[i] === "*") i++;
  for (;;) {
    let j = i;
    while (t[j] === " ") j++;
    if (t[j] === "[") i = closeGroup(t, j, "[", "]");
    else if (t[j] === "{" && braced < max) {
      i = closeGroup(t, j, "{", "}");
      braced++;
    } else return i;
  }
}

/**
 * The words a reader sees in a `.tex` text, in order. With a `\begin{document}`, only its
 * body; comments only when `comments` is set.
 */
export function texWords(t: string, opts: { comments?: boolean } = {}): WordAt[] {
  const out: WordAt[] = [];
  let inBody = !/\\begin\s*\{document\}/.test(t);
  let word = "";
  let start = 0;
  let last = 0; // past the word's last character (a word split by \- is longer than its letters)
  const flush = () => {
    const w = word.replace(/^['’]+|['’]+$/g, "");
    if (inBody && w && keepWord(w)) {
      const lead = word.length - word.replace(/^['’]+/, "").length;
      const from = start + lead;
      const end = last;
      const trail = word.length - word.replace(/['’]+$/, "").length;
      out.push({ from, to: end - trail, word: w });
    }
    word = "";
  };
  let i = 0;
  while (i < t.length) {
    const c = t[i];
    if (c === "%") {
      flush();
      const eol = t.indexOf("\n", i);
      const end = eol < 0 ? t.length : eol;
      if (opts.comments && inBody) for (const w of plainWords(t.slice(i + 1, end))) out.push({ from: w.from + i + 1, to: w.to + i + 1, word: w.word });
      i = end;
      continue;
    }
    if (c === "\\") {
      const n = t[i + 1];
      if (n === "-" && word) {
        // a hyphenation point inside a word: the word goes on after it
        i += 2;
        continue;
      }
      flush();
      if (n === "(" || n === "[") {
        const end = t.indexOf(n === "(" ? "\\)" : "\\]", i + 2);
        i = end < 0 ? t.length : end + 2;
        continue;
      }
      let j = i + 1;
      while (j < t.length && /[A-Za-z]/.test(t[j])) j++;
      if (j === i + 1) {
        i += 2; // \%, \&, \\ …
        continue;
      }
      const name = t.slice(i + 1, j);
      i = j;
      if (name === "begin" || name === "end") {
        const m = /^\s*\{([^}]*)\}/.exec(t.slice(i));
        if (!m) continue;
        const env = m[1].trim();
        i += m[0].length;
        if (name === "begin" && env === "document") inBody = true;
        else if (name === "end" && env === "document") inBody = false;
        else if (name === "begin" && SKIP_ENVS.has(env)) {
          const end = t.indexOf(`\\end{${env}}`, i);
          i = end < 0 ? t.length : end + `\\end{${env}}`.length;
        } else if (name === "begin") i = skipArgs(t, i, 0); // [options]
        continue;
      }
      if (VERB_CMDS.has(name)) {
        if (t[i] === "*") i++;
        while (t[i] === "[") i = closeGroup(t, i, "[", "]");
        if (t[i] === "{") i = closeGroup(t, i, "{", "}");
        else if (i < t.length) {
          const end = t.indexOf(t[i], i + 1);
          i = end < 0 ? t.length : end + 1;
        }
      } else if (KEY_ARG_CMDS.has(name)) i = skipArgs(t, i, Infinity);
      else if (FIRST_KEY_CMDS.has(name)) i = skipArgs(t, i, 1);
      else if (name !== "item" && name !== "section" && name !== "caption") {
        if (t[i] === "*") i++;
        while (t[i] === "[") i = closeGroup(t, i, "[", "]");
      }
      continue;
    }
    if (c === "$") {
      flush();
      const display = t[i + 1] === "$";
      let j = i + (display ? 2 : 1);
      for (; j < t.length; j++) {
        if (t[j] === "\\") {
          j++;
          continue;
        }
        if (t[j] === "$" && (!display || t[j + 1] === "$")) break;
      }
      i = Math.min(t.length, j + (display ? 2 : 1));
      continue;
    }
    if (isLetter(c) || (isApos(c) && word)) {
      if (!word) start = i;
      word += c;
      last = i + 1;
    } else flush();
    i++;
  }
  flush();
  return out;
}

/** Words of plain text (a comment, a BibTeX field). */
export function plainWords(t: string): WordAt[] {
  const out: WordAt[] = [];
  for (const m of t.matchAll(/\p{L}[\p{L}'’]*/gu)) {
    const w = m[0].replace(/['’]+$/, "");
    if (keepWord(w)) out.push({ from: m.index, to: m.index + w.length, word: w });
  }
  return out;
}

/** The words of a `.bib` file's titles, abstracts and notes. */
export function bibWords(t: string): WordAt[] {
  const out: WordAt[] = [];
  const field = /(\w+)\s*=\s*([{"])/g;
  for (let m: RegExpExecArray | null; (m = field.exec(t)); ) {
    const open = field.lastIndex - 1;
    const end = m[2] === "{" ? closeGroup(t, open, "{", "}") - 1 : t.indexOf('"', open + 1);
    if (end < 0) break;
    if (BIB_FIELDS.has(m[1].toLowerCase())) {
      const body = t.slice(open + 1, end);
      // braces protect capitals in BibTeX; commands are skipped as in .tex
      for (const w of texWords(body)) out.push({ from: w.from + open + 1, to: w.to + open + 1, word: w.word });
    }
    field.lastIndex = end + 1;
  }
  return out;
}

/** The words to check in a file, by its kind; none for files that aren't prose. */
export function fileWords(path: string, text: string, opts: { comments?: boolean } = {}): WordAt[] {
  if (path.endsWith(".bib")) return bibWords(text);
  if (path.endsWith(".tex") || path.endsWith(".ltx")) return texWords(text, opts);
  return [];
}

/** Suggestions to offer for `word`: in its capitals, each once, no single letters. */
export function tidySuggestions(list: string[], word: string, max: number): string[] {
  const out: string[] = [];
  for (const s of list) {
    const w = matchCase(s, word);
    if ([...w].length < 2 || out.some((o) => o.toLowerCase() === w.toLowerCase())) continue;
    out.push(w);
  }
  return out.slice(0, max);
}

/** `word` in the capitals of `like`: Teh → The, TEH stays as given. */
export function matchCase(word: string, like: string): string {
  if (like && /^\p{Lu}/u.test(like) && !/^\p{Lu}/u.test(word)) return word[0].toUpperCase() + word.slice(1);
  return word;
}

/** The sentence around offsets in a text, for Claude: up to a few hundred characters. */
export function sentenceAround(text: string, from: number, to: number): string {
  let a = from;
  while (a > 0 && from - a < 300 && !/[.!?]\s/.test(text.slice(a - 2, a)) && text.slice(a - 2, a) !== "\n\n") a--;
  let b = to;
  while (b < text.length && b - to < 300 && !/[.!?]/.test(text[b - 1] ?? "") && text.slice(b, b + 2) !== "\n\n") b++;
  return text.slice(a, b).replace(/\s+/g, " ").trim();
}

// ------------------------------------------------------------------ the checker

/** The spell-mode overlay over the preview, or null when the mode is off. */
export interface SpellView {
  word: string;
  /** "British spelling" or "Not in the dictionary". */
  kind: "british" | "unknown";
  british?: string;
  /** Up to nine, keyed 1–9. */
  suggestions: string[];
  /** Claude's pick, keyed 0: asking, its word, or nothing found. */
  claude: { state: "asking" } | { state: "done"; word: string | null } | null;
  /** 1-based place among the errors in the file, and how many there are. */
  index: number;
  count: number;
  file: string;
  /** The keys and what they do, for the overlay's list. */
  keys: { key: string; label: string }[];
}

/** The keys of spell mode, as the overlay lists them. */
export const SPELL_KEYS: { key: string; label: string }[] = [
  { key: "n N", label: "Next / previous" },
  { key: "1–9", label: "Use that suggestion" },
  { key: "c", label: "Ask Claude (then 0 uses it)" },
  { key: "a", label: "Add to this document" },
  { key: "A", label: "Add to my words" },
  { key: "i", label: "Ignore here" },
  { key: "e", label: "Edit by hand (esc comes back)" },
  { key: "u", label: "Undo the last fix" },
  { key: "esc q", label: "Leave spell mode" },
];

export interface SpellHost {
  check(words: string[]): Promise<CheckAnswer>;
  suggest(word: string): Promise<SuggestAnswer>;
  ask(word: string, sentence: string): Promise<{ word: string | null }>;
  addWord(word: string, scope: WordScope, remove: boolean): Promise<void>;
  menu(m: SpellMenu): Promise<SpellMenuItem | null>;
  message(text: string, kind?: "info" | "error"): void;
  /** The overlay to show (null hides it). */
  overlay(v: SpellView | null): void;
  /** Whether comments are checked (the Check comments setting). */
  comments(): boolean;
  /** Whether Claude can be asked (a credential on the server, the chat on). */
  canAsk(): boolean;
}

/** A misspelled word in a file, as marked. */
export interface Mark {
  from: number;
  to: number;
  word: string;
  british?: string;
}

/** The editor, as spell checking needs it (SourceEditor in the app, a fake in the tests). */
export interface SpellEditor {
  readonly text: string;
  /** The cursor as an offset. */
  cursorOffset(): number;
  /** True while a word is being typed (insert or replace mode). */
  typing(): boolean;
  setSpellMarks(marks: Mark[], current: Mark | null): void;
  /** Replaces a range as one undoable change and puts the cursor at its start. */
  replaceText(from: number, to: number, text: string): void;
  /** Moves the cursor to an offset and shows it. */
  gotoOffset(offset: number): void;
  /** Takes keys before vim does: return true to keep one. null gives them back. */
  setKeyFilter(f: ((key: string) => boolean) | null): void;
  /** Types keys into vim. */
  feed(keys: string): void;
  readonly mode: string;
}

type Verdict = { bad: false } | { bad: true; british?: string };

/** The checker for one window: a cache of verdicts, the marks of each editor, spell mode. */
export class Spell {
  private cache = new Map<string, Verdict>();
  private ignored = new Set<string>();
  private marks = new Map<SpellEditor, Mark[]>();
  private paths = new Map<SpellEditor, string>();
  private timers = new Map<SpellEditor, ReturnType<typeof setTimeout>>();
  private off = new Set<SpellEditor>();
  /** False once the server says it has no checker: nothing is marked then. */
  available = true;
  private mode: SpellMode | null = null;

  constructor(private host: SpellHost) {}

  /** A file opened in an editor: its words get checked. */
  attach(ed: SpellEditor, path: string) {
    this.paths.set(ed, path);
    void this.refresh(ed);
  }
  detach(ed: SpellEditor) {
    this.paths.delete(ed);
    this.marks.delete(ed);
    clearTimeout(this.timers.get(ed));
    if (this.mode?.ed === ed) this.leave();
  }

  /** `:set spell` / `:set nospell` for one editor. */
  setOn(ed: SpellEditor, on: boolean) {
    if (on) this.off.delete(ed);
    else this.off.add(ed);
    void this.refresh(ed);
  }
  isOn(ed: SpellEditor) {
    return !this.off.has(ed);
  }

  /** The text changed: check again once typing pauses. */
  changed(ed: SpellEditor) {
    clearTimeout(this.timers.get(ed));
    this.timers.set(
      ed,
      setTimeout(() => void this.refresh(ed), 900),
    );
  }

  /** Words in the cache are known again (a word list changed). */
  forget(word?: string) {
    if (word === undefined) this.cache.clear();
    else for (const w of [word, word.toLowerCase()]) this.cache.delete(w);
    for (const ed of this.paths.keys()) void this.refresh(ed);
  }

  /** Checks an editor's words (new ones over the wire) and redraws its marks. */
  async refresh(ed: SpellEditor): Promise<Mark[]> {
    const path = this.paths.get(ed);
    if (path === undefined || this.off.has(ed) || !this.available) {
      this.marks.set(ed, []);
      ed.setSpellMarks([], null);
      return [];
    }
    const text = ed.text;
    const words = fileWords(path, text, { comments: this.host.comments() });
    const fresh = [...new Set(words.map((w) => w.word).filter((w) => !this.cache.has(w)))];
    for (let i = 0; i < fresh.length; i += 4000) {
      const batch = fresh.slice(i, i + 4000);
      let a: CheckAnswer;
      try {
        a = await this.host.check(batch);
      } catch {
        return this.marks.get(ed) ?? [];
      }
      if (!a.available) {
        this.available = false;
        ed.setSpellMarks([], null);
        return [];
      }
      const bad = new Map(a.unknown.map((u) => [u.word, u.british]));
      for (const w of batch) this.cache.set(w, bad.has(w) ? { bad: true, british: bad.get(w) } : { bad: false });
    }
    // the text moved on while the words were out: the next refresh has it
    if (ed.text !== text) return this.marks.get(ed) ?? [];
    const cursor = ed.cursorOffset();
    const typing = ed.typing();
    const marks: Mark[] = [];
    for (const w of words) {
      const v = this.cache.get(w.word);
      if (!v?.bad || this.ignored.has(w.word)) continue;
      // the word under the cursor while typing is never flagged mid-word
      if (typing && cursor >= w.from && cursor <= w.to) continue;
      marks.push({ ...w, british: v.british });
    }
    this.marks.set(ed, marks);
    const cur = this.mode?.ed === ed ? this.mode.current : null;
    ed.setSpellMarks(marks, cur && marks.find((m) => m.from === cur.from && m.word === cur.word) ? cur : null);
    return marks;
  }

  marksOf(ed: SpellEditor): Mark[] {
    return this.marks.get(ed) ?? [];
  }

  /** The misspelled word at an offset, if any. */
  markAt(ed: SpellEditor, offset: number): Mark | null {
    return this.marksOf(ed).find((m) => offset >= m.from && offset <= m.to) ?? null;
  }

  ignore(word: string) {
    this.ignored.add(word);
    for (const ed of this.paths.keys()) void this.refresh(ed);
  }
  unignore(word: string) {
    this.ignored.delete(word);
    for (const ed of this.paths.keys()) void this.refresh(ed);
  }

  async add(word: string, scope: WordScope, remove = false) {
    try {
      await this.host.addWord(word, scope, remove);
    } catch (e) {
      this.host.message(`Couldn't ${remove ? "take back" : "add"} “${word}”: ${(e as Error)?.message ?? e}`, "error");
      return false;
    }
    this.cache.set(word, remove ? { bad: true } : { bad: false });
    if (remove) this.cache.delete(word);
    this.host.message(
      remove
        ? `Took “${word}” back off ${scope === "document" ? "this document's" : "your"} words`
        : `Added “${word}” to ${scope === "document" ? "this document's words (texdojo.toml)" : "your words, for every document"}`,
    );
    for (const ed of this.paths.keys()) void this.refresh(ed);
    return true;
  }

  // ------------------------------------------------------------------ right-click

  /** The right-click menu on a misspelled word. True when there was one. */
  async contextMenu(ed: SpellEditor, offset: number): Promise<boolean> {
    const m = this.markAt(ed, offset);
    if (!m) return false;
    let suggestions: string[] = [];
    let british = m.british;
    try {
      const s = await this.host.suggest(m.word);
      suggestions = s.suggestions;
      british = s.british ?? british;
    } catch {}
    suggestions = tidySuggestions(suggestions, m.word, 6);
    const pick = await this.host.menu({ word: m.word, british, suggestions, canAsk: this.host.canAsk() });
    if (!pick) return true;
    if (pick.startsWith("s")) {
      const s = suggestions[Number(pick.slice(1))];
      if (s) this.replace(ed, m, s);
    } else if (pick === "ask") {
      this.host.message(`Asking Claude about “${m.word}”…`);
      const w = await this.askClaude(ed, m);
      if (w) {
        const now = this.marksOf(ed).find((x) => x.from === m.from && x.word === m.word);
        if (now) this.replace(ed, now, w);
        this.host.message(`Claude: “${m.word}” → “${w}” (u undoes it)`);
      } else this.host.message(`Claude had no better word for “${m.word}”`);
    } else if (pick === "add-document") await this.add(m.word, "document");
    else if (pick === "add-personal") await this.add(m.word, "personal");
    else if (pick === "ignore") this.ignore(m.word);
    return true;
  }

  private replace(ed: SpellEditor, m: Mark, word: string) {
    ed.replaceText(m.from, m.to, matchCase(word, m.word));
    void this.refresh(ed);
  }

  private async askClaude(ed: SpellEditor, m: Mark): Promise<string | null> {
    try {
      const a = await this.host.ask(m.word, sentenceAround(ed.text, m.from, m.to));
      return a.word && a.word !== m.word ? matchCase(a.word, m.word) : null;
    } catch (e) {
      this.host.message(`Claude couldn't be asked: ${(e as Error)?.message ?? e}`, "error");
      return null;
    }
  }

  // ------------------------------------------------------------------ spell mode

  get active() {
    return !!this.mode;
  }

  /** ␣z / :Spell: steps through the errors from the cursor. */
  async enter(ed: SpellEditor) {
    if (this.mode) this.leave();
    if (!this.paths.has(ed)) return this.host.message("Spell checking is for .tex and .bib files");
    if (!this.available) return this.host.message("The server has no spell checker (it needs aspell)", "error");
    if (this.off.has(ed)) this.setOn(ed, true);
    if (ed.mode !== "normal") ed.feed("<Esc>");
    const marks = await this.refresh(ed);
    if (!this.available) return this.host.message("The server has no spell checker (it needs aspell)", "error");
    if (!marks.length) return this.host.message("No misspellings in this file");
    const at = ed.cursorOffset();
    const first = marks.find((m) => m.to > at) ?? marks[0];
    this.mode = new SpellMode(this, this.host, ed, this.paths.get(ed)!);
    ed.setKeyFilter((k) => this.mode?.key(k) ?? false);
    await this.mode.show(first);
  }

  leave() {
    const m = this.mode;
    if (!m) return;
    this.mode = null;
    m.ed.setKeyFilter(null);
    m.ed.setSpellMarks(this.marksOf(m.ed), null);
    this.host.overlay(null);
  }

  /** For SpellMode. */
  _replace(ed: SpellEditor, m: Mark, word: string) {
    this.replace(ed, m, word);
  }
  _ask(ed: SpellEditor, m: Mark) {
    return this.askClaude(ed, m);
  }
}

type Undo = { kind: "fix" } | { kind: "add"; word: string; scope: WordScope } | { kind: "ignore"; word: string };

/** Spell mode in one editor: the current error, its suggestions, the overlay, the keys. */
class SpellMode {
  current: Mark | null = null;
  private suggestions: string[] = [];
  private british?: string;
  private claude: SpellView["claude"] = null;
  private undos: Undo[] = [];
  /** `e`: vim has the keys until the next Esc in normal mode. */
  private editing = false;
  private seq = 0;

  constructor(
    private spell: Spell,
    private host: SpellHost,
    readonly ed: SpellEditor,
    private path: string,
  ) {}

  /** Makes `m` the current error: cursor on it, suggestions fetched, overlay drawn. */
  async show(m: Mark) {
    const seq = ++this.seq;
    this.current = m;
    this.claude = null;
    this.british = m.british;
    this.suggestions = [];
    this.ed.gotoOffset(m.from);
    this.ed.setSpellMarks(this.spell.marksOf(this.ed), m);
    this.draw();
    try {
      const s = await this.host.suggest(m.word);
      if (seq !== this.seq) return;
      this.suggestions = tidySuggestions(s.suggestions, m.word, 9);
      this.british = s.british ?? this.british;
    } catch {}
    this.draw();
  }

  private draw() {
    const m = this.current;
    if (!m) return this.host.overlay(null);
    const marks = this.spell.marksOf(this.ed);
    const index = marks.findIndex((x) => x.from === m.from && x.word === m.word);
    this.host.overlay({
      word: m.word,
      kind: this.british ? "british" : "unknown",
      british: this.british,
      suggestions: this.suggestions,
      claude: this.claude,
      index: index + 1,
      count: marks.length,
      file: this.path,
      keys: SPELL_KEYS,
    });
  }

  /** The error after (or before) the cursor, wrapping at the file's ends. */
  private async step(dir: 1 | -1, from = this.ed.cursorOffset()) {
    const marks = await this.spell.refresh(this.ed);
    if (!marks.length) {
      this.host.message("No misspellings left in this file");
      return this.spell.leave();
    }
    const next = dir === 1 ? (marks.find((m) => m.from > from) ?? marks[0]) : ([...marks].reverse().find((m) => m.from < from) ?? marks[marks.length - 1]);
    await this.show(next);
  }

  /** After a fix: on to the next error from where this one was. */
  private async onward(at: number) {
    await this.step(1, at - 1);
  }

  key(k: string): boolean {
    if (this.editing) {
      if (k === "<Esc>" || k === "<C-[>") {
        // vim leaves insert mode first, then spell mode takes the keys again
        setTimeout(() => {
          if (this.ed.mode !== "normal") return;
          this.editing = false;
          this.undos.push({ kind: "fix" });
          void this.step(1, this.ed.cursorOffset() - 1);
        });
      }
      return false;
    }
    const m = this.current;
    if (!m) return false;
    if (k === "n") void this.step(1);
    else if (k === "N") void this.step(-1);
    else if (/^[0-9]$/.test(k)) {
      const word = k === "0" ? (this.claude?.state === "done" ? this.claude.word : null) : this.suggestions[Number(k) - 1];
      if (!word) {
        this.host.message(k === "0" ? "Press c first to ask Claude" : `No suggestion ${k}`);
        return true;
      }
      this.spell._replace(this.ed, m, word);
      this.undos.push({ kind: "fix" });
      void this.onward(m.from);
    } else if (k === "c") {
      if (!this.host.canAsk()) {
        this.host.message("Claude isn't available on this server", "error");
        return true;
      }
      const seq = this.seq;
      this.claude = { state: "asking" };
      this.draw();
      void this.spell._ask(this.ed, m).then((w) => {
        if (seq !== this.seq) return;
        this.claude = { state: "done", word: w };
        this.draw();
      });
    } else if (k === "a" || k === "A") {
      const scope: WordScope = k === "a" ? "document" : "personal";
      void this.spell.add(m.word, scope).then((ok) => {
        if (!ok) return;
        this.undos.push({ kind: "add", word: m.word, scope });
        void this.onward(m.from);
      });
    } else if (k === "i") {
      this.spell.ignore(m.word);
      this.undos.push({ kind: "ignore", word: m.word });
      void this.onward(m.from);
    } else if (k === "e") {
      this.editing = true;
      this.host.overlay(null);
      this.ed.gotoOffset(m.from);
      this.ed.feed("ciw");
    } else if (k === "u") {
      const u = this.undos.pop();
      if (!u) this.host.message("Nothing to undo in spell mode");
      else if (u.kind === "fix") {
        this.ed.feed("u");
        void this.step(1, this.ed.cursorOffset() - 1);
      } else if (u.kind === "add") {
        void this.spell.add(u.word, u.scope, true).then(() => this.step(1, this.ed.cursorOffset() - 1));
      } else {
        this.spell.unignore(u.word);
        void this.step(1, this.ed.cursorOffset() - 1);
      }
    } else if (k === "<Esc>" || k === "q" || k === "<C-[>" || k === "<C-c>") this.spell.leave();
    // other keys do nothing in spell mode, so a stray one can't edit the text
    return true;
  }
}
