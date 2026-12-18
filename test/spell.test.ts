import { describe, expect, it } from "vitest";
import { bibWords, matchCase, sentenceAround, Spell, texWords, type Mark, type SpellEditor, type SpellHost, type SpellView } from "../src/renderer/spell";

const words = (t: string, comments = false) => texWords(t, { comments }).map((w) => w.word);

describe("spell: the words a reader sees", () => {
  it("skips commands, keys, math, options and code", () => {
    const t = String.raw`\section{Teh results} See \cref{fig:seperate} and \cite{knuth}. $x_{alpha}$ and \(beta\).
\begin{equation} gamma \end{equation}
\href{https://ex.ample/wrod}{a linkk} \verb|codde| \includegraphics[width=3cm]{plotz}
\begin{itemize}[leftmargin=2em] \item Itemm \end{itemize}`;
    expect(words(t)).toEqual(["Teh", "results", "See", "and", "and", "linkk", "Itemm"]);
  });

  it("reads only the body when there is one, and comments only when asked", () => {
    const t = "\\documentclass{article}\n\\title{Preambel}\n\\begin{document}\nBody text % a commment\n\\end{document}";
    expect(words(t)).toEqual(["Body", "text"]);
    expect(words(t, true)).toEqual(["Body", "text", "commment"]);
  });

  it("keeps word shapes: apostrophes, hyphenation points; drops acronyms and one letter", () => {
    const t = "don't 'quoted' sep\\-arate NASA LuaLaTeX a I";
    const w = texWords(t);
    expect(w.map((x) => x.word)).toEqual(["don't", "quoted", "separate"]);
    const sep = w[2];
    expect(t.slice(sep.from, sep.to)).toBe("sep\\-arate");
    expect(t.slice(w[1].from, w[1].to)).toBe("quoted");
  });

  it("reads BibTeX titles and abstracts, not keys or authors", () => {
    const t = '@article{key2020,\n  author = {Smiht, Jon},\n  title = {A {GPU} studdy of things},\n  journal = "Jornal"\n}';
    expect(bibWords(t).map((w) => w.word)).toEqual(["studdy", "of", "things"]);
  });

  it("matches case and finds the sentence", () => {
    expect(matchCase("the", "Teh")).toBe("The");
    expect(matchCase("separate", "seperate")).toBe("separate");
    const t = "First one. The seperate parts go here. Last.";
    const at = t.indexOf("seperate");
    expect(sentenceAround(t, at, at + 8)).toBe("The seperate parts go here.");
  });
});

class FakeEditor implements SpellEditor {
  cursor = 0;
  mode = "normal";
  marks: Mark[] = [];
  current: Mark | null = null;
  filter: ((k: string) => boolean) | null = null;
  fed: string[] = [];
  history: string[] = [];
  constructor(public text: string) {}
  cursorOffset() {
    return this.cursor;
  }
  typing() {
    return this.mode === "insert";
  }
  setSpellMarks(marks: Mark[], current: Mark | null) {
    this.marks = marks;
    this.current = current;
  }
  replaceText(from: number, to: number, text: string) {
    this.history.push(this.text);
    this.text = this.text.slice(0, from) + text + this.text.slice(to);
    this.cursor = from;
  }
  gotoOffset(o: number) {
    this.cursor = o;
  }
  setKeyFilter(f: ((k: string) => boolean) | null) {
    this.filter = f;
  }
  feed(keys: string) {
    this.fed.push(keys);
    if (keys === "u") this.text = this.history.pop() ?? this.text;
  }
  key(k: string) {
    return this.filter?.(k) ?? false;
  }
}

const SUGGEST: Record<string, string[]> = { seperate: ["separate", "desperate"], teh: ["the", "tech"], colour: ["color"] };

function setup(text: string) {
  const views: (SpellView | null)[] = [];
  const messages: string[] = [];
  const added: string[] = [];
  const host: SpellHost = {
    check: async (ws) => ({ available: true, unknown: ws.filter((w) => w.toLowerCase() in SUGGEST && !added.includes(w)).map((w) => ({ word: w, ...(w === "colour" ? { british: "color" } : {}) })) }),
    suggest: async (w) => ({ suggestions: SUGGEST[w.toLowerCase()] ?? [] }),
    ask: async () => ({ word: "separate" }),
    addWord: async (w, _scope, remove) => {
      if (remove) added.splice(added.indexOf(w), 1);
      else added.push(w);
    },
    menu: async () => null,
    message: (t) => messages.push(t),
    overlay: (v) => views.push(v),
    comments: () => false,
    canAsk: () => true,
  };
  const spell = new Spell(host);
  const ed = new FakeEditor(text);
  spell.attach(ed, "main.tex");
  return { spell, ed, views, messages, added, last: () => views[views.length - 1] };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("spell mode", () => {
  it("marks misspellings and British spellings", async () => {
    const { spell, ed } = setup("Teh colour is seperate.");
    await spell.refresh(ed);
    expect(ed.marks.map((m) => [m.word, m.british])).toEqual([["Teh", undefined], ["colour", "color"], ["seperate", undefined]]);
  });

  it("steps with n and N, fixes with a number, in the word's case", async () => {
    const { spell, ed, last } = setup("Teh colour is seperate.");
    await spell.enter(ed);
    await tick();
    expect(last()?.word).toBe("Teh");
    expect(last()?.suggestions).toEqual(["The", "Tech"]);
    expect(last()?.index).toBe(1);
    ed.key("n");
    await tick();
    await tick();
    expect(last()?.word).toBe("colour");
    expect(last()?.kind).toBe("british");
    ed.key("N");
    await tick();
    await tick();
    expect(last()?.word).toBe("Teh");
    ed.key("1");
    await tick();
    await tick();
    expect(ed.text).toBe("The colour is seperate.");
    expect(last()?.word).toBe("colour");
  });

  it("asks Claude with c and uses its word with 0", async () => {
    const { spell, ed, last } = setup("It is seperate.");
    await spell.enter(ed);
    ed.key("c");
    expect(last()?.claude).toEqual({ state: "asking" });
    await tick();
    expect(last()?.claude).toEqual({ state: "done", word: "separate" });
    ed.key("0");
    expect(ed.text).toBe("It is separate.");
  });

  it("adds a word with a, and u takes it back", async () => {
    const { spell, ed, added, last } = setup("A lennylab seperate.");
    SUGGEST.lennylab = [];
    await spell.enter(ed);
    await tick();
    expect(last()?.word).toBe("lennylab");
    ed.key("a");
    await tick();
    await tick();
    await tick();
    expect(added).toEqual(["lennylab"]);
    expect(last()?.word).toBe("seperate");
    ed.key("u");
    await tick();
    await tick();
    await tick();
    expect(added).toEqual([]);
    delete SUGGEST.lennylab;
  });

  it("e hands the keys to vim until Esc; esc leaves; stray keys are kept from vim", async () => {
    const { spell, ed, last } = setup("Teh end.");
    await spell.enter(ed);
    expect(ed.key("x")).toBe(true);
    expect(ed.text).toBe("Teh end.");
    ed.key("e");
    expect(ed.fed).toContain("ciw");
    expect(last()).toBeNull();
    ed.mode = "insert";
    expect(ed.key("T")).toBe(false);
    ed.key("q");
    expect(spell.active).toBe(true);
    ed.key("<Esc>");
    expect(ed.key("<Esc>")).toBe(false);
    ed.mode = "normal";
    ed.key("q");
    expect(spell.active).toBe(true);
    await tick();
    ed.key("<Esc>");
    expect(spell.active).toBe(false);
    expect(ed.filter).toBeNull();
  });

  it("says so when the file is clean", async () => {
    const { spell, ed, messages } = setup("All good here.");
    await spell.enter(ed);
    expect(spell.active).toBe(false);
    expect(messages).toContain("No misspellings in this file");
  });
});

describe("spell suggestions", () => {
  it("are in the word's capitals, each once, without single letters", async () => {
    const { tidySuggestions } = await import("../src/renderer/spell");
    expect(tidySuggestions(["the", "Te", "T", "tech", "The", "Tech"], "Teh", 9)).toEqual(["The", "Te", "Tech"]);
    expect(tidySuggestions(["separate", "Sprite", "sprite", "sprat"], "seperate", 3)).toEqual(["separate", "Sprite", "sprat"]);
  });
});
