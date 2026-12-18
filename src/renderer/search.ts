// "/" and "?": a small find-and-replace form that slides out of the source pane's right edge
// like a folder tab, over the PDF. It is vim search underneath: the pattern is a vim regex
// (or literal text with the .* toggle off), Enter commits like /pattern<CR> so n and N carry
// on, and Esc puts the cursor back. Tab goes to the replace field.
// FindSession is the search itself; SearchTab is the Electron app's form for it, and the
// native Mac app draws its own (mac/Sources/Find.swift) and drives the session over the bridge.

import type { VimEngine } from "../vim/engine.js";
import { expandReplacement } from "../vim/regex.js";
import type { Pos } from "../vim/types.js";

/** What a search runs in: a SourceEditor, or anything with a vim engine that redraws. */
export interface Searchable {
  vim: VimEngine;
  render(scroll?: "center" | "none"): void;
  focus(): void;
  /** The cursor is on a match now: the PDF highlights it. */
  jumpedToMatch?(): void;
}

/** What the form shows beside the field: "3 of 12", "No results" or nothing, and whether it is red. */
export interface FindStatus {
  count: string;
  bad: boolean;
}

const h = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...kids: (Node | string | null | false)[]) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    else if (k === "class") el.className = String(v);
    else if (k === "text") el.textContent = String(v);
    else el.setAttribute(k, String(v));
  }
  for (const c of kids) if (c !== null && c !== false) el.append(c);
  return el;
};

interface Match {
  line: number;
  ch: number;
  len: number;
  m: RegExpExecArray;
}

/** One search, from "/" until Enter or Esc. */
export class FindSession {
  private editor: Searchable | null = null;
  private origin: Pos | null = null;
  private prevSearch: { pattern: string; forward: boolean } | null = null;
  private lastRep = "";
  private histIdx = -1;
  forward = true;
  matchCase = false;
  useRegex = true;
  /** What is typed in the search field. */
  query = "";
  open = false;
  status: FindStatus = { count: "", bad: false };

  constructor(private message: (t: string, kind?: "info" | "error") => void) {}

  /** "/" or "?" in this editor: the cursor comes back here on Esc. */
  begin(editor: Searchable, forward: boolean, initial = ""): FindStatus {
    const v = editor.vim;
    if (v.mode !== "normal") v.feed("<Esc>");
    this.editor = editor;
    this.forward = forward;
    this.origin = { ...v.cursor };
    this.prevSearch = v.lastSearch ? { ...v.lastSearch } : null;
    this.histIdx = -1;
    this.query = initial;
    this.open = true;
    return this.update();
  }

  /** Commit (like /pat<CR>) or cancel (like <Esc>); the editor it ran in, which takes the keys back. */
  end(commit: boolean): Searchable | null {
    if (!this.open) return null;
    const ed = this.editor;
    this.open = false;
    if (ed) {
      const v = ed.vim;
      const pat = this.pattern();
      if (commit && pat) {
        v.lastSearch = { pattern: pat, forward: this.forward };
        v.hlsearch = true;
        if (v.searchHistory[v.searchHistory.length - 1] !== pat) v.searchHistory.push(pat);
        if (this.origin && (this.origin.line !== v.cursor.line || this.origin.ch !== v.cursor.ch)) v.jumps.push(this.origin);
      } else if (!commit) {
        if (this.origin) v.cursor = v.doc.clip(this.origin);
        v.lastSearch = this.prevSearch;
      }
      ed.render();
      ed.focus();
      if (commit && pat && this.current(this.matches()) >= 0) ed.jumpedToMatch?.();
    }
    return ed;
  }

  setQuery(query: string): FindStatus {
    this.query = query;
    return this.update();
  }

  setOptions(o: { matchCase?: boolean; useRegex?: boolean }): FindStatus {
    if (o.matchCase !== undefined) this.matchCase = o.matchCase;
    if (o.useRegex !== undefined) this.useRegex = o.useRegex;
    return this.update();
  }

  // ------------------------------------------------------------------ matching

  /** The vim pattern for what is typed, with the toggles applied. */
  private pattern(): string {
    let p = this.query;
    if (!p) return "";
    if (!this.useRegex) p = "\\V" + p.replace(/\\/g, "\\\\");
    return (this.matchCase ? "\\C" : "\\c") + p;
  }

  private matches(): Match[] {
    const ed = this.editor;
    const pat = this.pattern();
    if (!ed || !pat) return [];
    const re = ed.vim.regex(pat);
    if (!re) return [];
    const out: Match[] = [];
    const n = ed.vim.doc.lines;
    for (let l = 0; l < n && out.length < 10000; l++) {
      const s = ed.vim.doc.line(l);
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(s))) {
        out.push({ line: l, ch: m.index, len: m[0].length, m });
        if (!m[0].length) re.lastIndex++;
        if (!re.global) break;
      }
    }
    return out;
  }

  private current(ms: Match[]): number {
    const c = this.editor!.vim.cursor;
    return ms.findIndex((m) => m.line === c.line && m.ch === c.ch);
  }

  private say(count: string, bad = this.status.bad): FindStatus {
    this.status = { count, bad };
    return this.status;
  }

  /** Incremental search: highlight and move to the next match from where the search began. */
  update(): FindStatus {
    const ed = this.editor;
    if (!ed || !this.origin) return this.status;
    const v = ed.vim;
    const pat = this.pattern();
    if (!pat) {
      v.cursor = v.doc.clip(this.origin);
      v.lastSearch = this.prevSearch;
      ed.render();
      return this.say("", false);
    }
    const ms = this.matches();
    v.lastSearch = { pattern: pat, forward: this.forward };
    v.hlsearch = true;
    if (!ms.length) {
      v.cursor = v.doc.clip(this.origin);
      ed.render();
      return this.say("No results", true);
    }
    const o = this.origin;
    const after = (m: Match) => m.line > o.line || (m.line === o.line && m.ch > o.ch);
    const before = (m: Match) => m.line < o.line || (m.line === o.line && m.ch < o.ch);
    const pick = this.forward ? (ms.find(after) ?? ms[0]) : ([...ms].reverse().find(before) ?? ms[ms.length - 1]);
    v.cursor = { line: pick.line, ch: pick.ch };
    v.curswant = pick.ch;
    ed.render("center");
    return this.say(`${ms.indexOf(pick) + 1} of ${ms.length}`, false);
  }

  /** The next match (n) or the one before (N), from the cursor. */
  step(next: boolean): FindStatus {
    const ed = this.editor;
    if (!ed) return this.status;
    const ms = this.matches();
    if (!ms.length) return this.status;
    const i = this.current(ms);
    const c = ed.vim.cursor;
    let j: number;
    if (i >= 0) j = (i + (next ? 1 : -1) + ms.length) % ms.length;
    else {
      const k = ms.findIndex((m) => m.line > c.line || (m.line === c.line && m.ch > c.ch));
      j = next ? (k < 0 ? 0 : k) : (k <= 0 ? ms.length - 1 : k - 1);
    }
    ed.vim.cursor = { line: ms[j].line, ch: ms[j].ch };
    ed.vim.curswant = ms[j].ch;
    this.origin = { ...ed.vim.cursor };
    ed.render("center");
    ed.jumpedToMatch?.();
    return this.say(`${j + 1} of ${ms.length}`);
  }

  // ------------------------------------------------------------------ replacing

  /** Replaces the match under the cursor and goes to the next; with none there, goes to the next. */
  replaceOne(replacement: string): FindStatus {
    const ed = this.editor;
    if (!ed) return this.status;
    const ms = this.matches();
    const i = this.current(ms);
    if (i < 0) return this.step(true);
    const m = ms[i];
    const v = ed.vim;
    const rep = expandReplacement(replacement, m.m, this.lastRep);
    this.lastRep = rep;
    v.startChange();
    v.replace(rep, { line: m.line, ch: m.ch }, { line: m.line, ch: m.ch + m.len });
    v.endChange();
    // the next match after the replaced text
    const after = { line: m.line, ch: m.ch + rep.length };
    const rest = this.matches();
    const nx = rest.find((x) => x.line > after.line || (x.line === after.line && x.ch >= after.ch)) ?? rest[0];
    let status: FindStatus;
    if (nx) {
      v.cursor = { line: nx.line, ch: nx.ch };
      status = this.say(`${rest.indexOf(nx) + 1} of ${rest.length}`);
    } else {
      v.cursor = v.doc.clip(after);
      status = this.say("No results");
    }
    this.origin = { ...v.cursor };
    ed.render("center");
    return status;
  }

  /** Replaces every match, as one change that u undoes. */
  replaceAll(replacement: string): FindStatus {
    const ed = this.editor;
    if (!ed) return this.status;
    const ms = this.matches();
    if (!ms.length) return this.status;
    const v = ed.vim;
    v.startChange();
    // right to left so earlier positions stay valid
    for (let i = ms.length - 1; i >= 0; i--) {
      const m = ms[i];
      v.replace(expandReplacement(replacement, m.m, this.lastRep), { line: m.line, ch: m.ch }, { line: m.line, ch: m.ch + m.len });
    }
    v.endChange();
    v.cursor = v.doc.clip({ line: ms[0].line, ch: ms[0].ch });
    this.origin = { ...v.cursor };
    const lines = new Set(ms.map((m) => m.line)).size;
    this.message(`Replaced ${ms.length} match${ms.length === 1 ? "" : "es"} on ${lines} line${lines === 1 ? "" : "s"} (u undoes all of them)`);
    ed.render();
    return this.say("No results");
  }

  /** Up or down through the search history, like the vim command line: the query it lands on, or null with no history. */
  history(up: boolean): string | null {
    const hist = this.editor?.vim.searchHistory ?? [];
    if (!hist.length) return null;
    this.histIdx = this.histIdx < 0 ? (up ? hist.length - 1 : -1) : this.histIdx + (up ? -1 : 1);
    if (this.histIdx < 0 || this.histIdx >= hist.length) {
      this.histIdx = -1;
      this.query = "";
    } else this.query = hist[this.histIdx].replace(/^\\[cC]/, "");
    this.update();
    return this.query;
  }
}

/** The Electron app's form for a FindSession. */
export class SearchTab {
  readonly el: HTMLDivElement;
  private card: HTMLDivElement;
  private find: HTMLInputElement;
  private repl: HTMLInputElement;
  private count: HTMLSpanElement;
  private caseBtn: HTMLButtonElement;
  private regexBtn: HTMLButtonElement;
  private session: FindSession;
  get open() {
    return this.session.open;
  }
  constructor(
    private parent: HTMLElement,
    private place: () => { left: number; top: number },
    private onClose: () => void,
    message: (t: string, kind?: "info" | "error") => void,
  ) {
    this.session = new FindSession(message);
    this.find = h("input", { class: "st-input", placeholder: "Search  (vim regex)", spellcheck: "false", "aria-label": "Search" }) as HTMLInputElement;
    this.repl = h("input", { class: "st-input", placeholder: "Replace  (\\1, & and \\u work)", spellcheck: "false", "aria-label": "Replace" }) as HTMLInputElement;
    this.count = h("span", { class: "st-count mono" }) as HTMLSpanElement;
    this.caseBtn = h("button", { class: "st-opt", title: "Match case", text: "Aa", onclick: () => this.toggle("case") }) as HTMLButtonElement;
    this.regexBtn = h("button", { class: "st-opt on", title: "Vim regex (off: plain text)", text: ".*", onclick: () => this.toggle("regex") }) as HTMLButtonElement;
    const icon = (d: string) => {
      const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      s.setAttribute("viewBox", "0 0 14 14");
      s.setAttribute("width", "14");
      s.setAttribute("height", "14");
      s.setAttribute("aria-hidden", "true");
      const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
      p.setAttribute("d", d);
      p.setAttribute("fill", "none");
      p.setAttribute("stroke", "currentColor");
      p.setAttribute("stroke-width", "1.5");
      s.appendChild(p);
      return s;
    };
    this.card = h(
      "div",
      { class: "st-card", role: "search" },
      h(
        "div",
        { class: "st-row" },
        this.find,
        this.caseBtn,
        this.regexBtn,
        this.count,
        h("button", { class: "st-icon", title: "Previous match (N)", "aria-label": "Previous match", onclick: () => this.paint(this.session.step(false)) }, icon("M3 9l4-4 4 4")),
        h("button", { class: "st-icon", title: "Next match (n)", "aria-label": "Next match", onclick: () => this.paint(this.session.step(true)) }, icon("M3 5l4 4 4-4")),
        h("button", { class: "st-icon", title: "Close (Esc)", "aria-label": "Close", onclick: () => this.close(false) }, icon("M3.5 3.5l7 7M10.5 3.5l-7 7")),
      ),
      h(
        "div",
        { class: "st-row" },
        this.repl,
        h("button", { class: "st-btn", title: "Replace this match and go to the next (Enter in the field)", text: "Replace", onclick: () => this.replaceOne() }),
        h("button", { class: "st-btn", title: "Replace every match (⌘Enter)", text: "All", onclick: () => this.replaceAll() }),
      ),
      h("div", { class: "st-hint mono", text: "⏎ search · ⇥ replace · ⎋ cancel · n/N after" }),
    ) as HTMLDivElement;
    this.el = h("div", { class: "search-tab", hidden: true }, this.card) as HTMLDivElement;
    parent.appendChild(this.el);

    this.find.addEventListener("input", () => this.paint(this.session.setQuery(this.find.value)));
    this.find.addEventListener("keydown", (e) => this.onKey(e, "find"));
    this.repl.addEventListener("keydown", (e) => this.onKey(e, "repl"));
  }

  show(editor: Searchable, forward: boolean, initial = "") {
    this.find.value = initial;
    this.find.placeholder = forward ? "Search  (vim regex)" : "Search backward  (vim regex)";
    const at = this.place();
    this.el.style.left = `${at.left}px`;
    this.el.style.top = `${at.top}px`;
    this.el.hidden = false;
    requestAnimationFrame(() => this.el.classList.add("out"));
    this.find.focus();
    this.find.select();
    this.paint(this.session.begin(editor, forward, initial));
  }

  /** Commit (like /pat<CR>) or cancel (like <Esc>). */
  close(commit: boolean) {
    if (!this.session.open) return;
    this.el.classList.remove("out");
    setTimeout(() => {
      if (!this.session.open) this.el.hidden = true;
    }, 180);
    this.session.end(commit);
    this.onClose();
  }

  reposition() {
    if (!this.session.open) return;
    const at = this.place();
    this.el.style.left = `${at.left}px`;
    this.el.style.top = `${at.top}px`;
  }

  private paint(s: FindStatus) {
    this.count.textContent = s.count;
    this.find.classList.toggle("bad", s.bad);
  }

  private replaceOne() {
    this.paint(this.session.replaceOne(this.repl.value));
  }

  private replaceAll() {
    this.paint(this.session.replaceAll(this.repl.value));
  }

  private toggle(which: "case" | "regex") {
    const s = this.session;
    this.paint(which === "case" ? s.setOptions({ matchCase: !s.matchCase }) : s.setOptions({ useRegex: !s.useRegex }));
    this.caseBtn.classList.toggle("on", s.matchCase);
    this.regexBtn.classList.toggle("on", s.useRegex);
    this.find.focus();
  }

  private onKey(e: KeyboardEvent, field: "find" | "repl") {
    const k = e.key;
    const stop = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    if (k === "Escape" || (e.ctrlKey && (k === "c" || k === "["))) {
      stop();
      this.close(false);
    } else if (k === "Tab") {
      stop();
      (field === "find" ? this.repl : this.find).focus();
      (field === "find" ? this.repl : this.find).select();
    } else if (k === "Enter" && (e.metaKey || e.ctrlKey)) {
      stop();
      this.replaceAll();
    } else if (k === "Enter" && field === "find") {
      stop();
      if (e.shiftKey) this.paint(this.session.step(false));
      else this.close(true);
    } else if (k === "Enter" && field === "repl") {
      stop();
      this.replaceOne();
    } else if (field === "find" && (k === "ArrowUp" || k === "ArrowDown" || (e.ctrlKey && (k === "p" || k === "n")))) {
      // search history, like the vim command line
      const q = this.session.history(k === "ArrowUp" || k === "p");
      if (q === null) return;
      stop();
      this.find.value = q;
      this.paint(this.session.status);
    } else if (e.ctrlKey && k === "w" && field === "find") {
      stop();
      this.find.value = this.find.value.replace(/\s*\S+\s*$/, "");
      this.paint(this.session.setQuery(this.find.value));
    }
  }
}
