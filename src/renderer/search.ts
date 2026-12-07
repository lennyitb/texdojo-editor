// "/" and "?": a small find-and-replace form that slides out of the source pane's right edge
// like a folder tab, over the PDF. It is vim search underneath: the pattern is a vim regex
// (or literal text with the .* toggle off), Enter commits like /pattern<CR> so n and N carry
// on, and Esc puts the cursor back. Tab goes to the replace field.

import type { SourceEditor } from "./editor.js";
import { expandReplacement } from "../vim/regex.js";
import type { Pos } from "../vim/types.js";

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

export class SearchTab {
  readonly el: HTMLDivElement;
  private card: HTMLDivElement;
  private find: HTMLInputElement;
  private repl: HTMLInputElement;
  private count: HTMLSpanElement;
  private caseBtn: HTMLButtonElement;
  private regexBtn: HTMLButtonElement;
  private editor: SourceEditor | null = null;
  private origin: Pos | null = null;
  private prevSearch: { pattern: string; forward: boolean } | null = null;
  private forward = true;
  private matchCase = false;
  private useRegex = true;
  private lastRep = "";
  private histIdx = -1;
  open = false;

  constructor(
    private parent: HTMLElement,
    private place: () => { left: number; top: number },
    private onClose: () => void,
    private message: (t: string, kind?: "info" | "error") => void,
  ) {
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
        h("button", { class: "st-icon", title: "Previous match (N)", "aria-label": "Previous match", onclick: () => this.step(false) }, icon("M3 9l4-4 4 4")),
        h("button", { class: "st-icon", title: "Next match (n)", "aria-label": "Next match", onclick: () => this.step(true) }, icon("M3 5l4 4 4-4")),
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

    this.find.addEventListener("input", () => this.update());
    this.find.addEventListener("keydown", (e) => this.onKey(e, "find"));
    this.repl.addEventListener("keydown", (e) => this.onKey(e, "repl"));
  }

  show(editor: SourceEditor, forward: boolean, initial = "") {
    const v = editor.vim;
    if (v.mode !== "normal") v.feed("<Esc>");
    this.editor = editor;
    this.forward = forward;
    this.origin = { ...v.cursor };
    this.prevSearch = v.lastSearch ? { ...v.lastSearch } : null;
    this.histIdx = -1;
    this.find.value = initial;
    this.find.placeholder = forward ? "Search  (vim regex)" : "Search backward  (vim regex)";
    const at = this.place();
    this.el.style.left = `${at.left}px`;
    this.el.style.top = `${at.top}px`;
    this.el.hidden = false;
    this.open = true;
    requestAnimationFrame(() => this.el.classList.add("out"));
    this.find.focus();
    this.find.select();
    this.update();
  }

  /** Commit (like /pat<CR>) or cancel (like <Esc>). */
  close(commit: boolean) {
    if (!this.open) return;
    const ed = this.editor;
    this.open = false;
    this.el.classList.remove("out");
    setTimeout(() => {
      if (!this.open) this.el.hidden = true;
    }, 180);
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
    }
    this.onClose();
  }

  reposition() {
    if (!this.open) return;
    const at = this.place();
    this.el.style.left = `${at.left}px`;
    this.el.style.top = `${at.top}px`;
  }

  // ------------------------------------------------------------------ matching

  /** The vim pattern for what is typed, with the toggles applied. */
  private pattern(): string {
    let p = this.find.value;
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

  /** Incremental search: highlight and move to the next match from where the search began. */
  private update() {
    const ed = this.editor;
    if (!ed || !this.origin) return;
    const v = ed.vim;
    const pat = this.pattern();
    if (!pat) {
      v.cursor = v.doc.clip(this.origin);
      v.lastSearch = this.prevSearch;
      this.count.textContent = "";
      this.find.classList.remove("bad");
      ed.render();
      return;
    }
    const ms = this.matches();
    v.lastSearch = { pattern: pat, forward: this.forward };
    v.hlsearch = true;
    if (!ms.length) {
      v.cursor = v.doc.clip(this.origin);
      this.count.textContent = "No results";
      this.find.classList.add("bad");
      ed.render();
      return;
    }
    this.find.classList.remove("bad");
    const o = this.origin;
    const after = (m: Match) => m.line > o.line || (m.line === o.line && m.ch > o.ch);
    const before = (m: Match) => m.line < o.line || (m.line === o.line && m.ch < o.ch);
    const pick = this.forward ? (ms.find(after) ?? ms[0]) : ([...ms].reverse().find(before) ?? ms[ms.length - 1]);
    v.cursor = { line: pick.line, ch: pick.ch };
    v.curswant = pick.ch;
    ed.render("center");
    this.count.textContent = `${ms.indexOf(pick) + 1} of ${ms.length}`;
  }

  private step(next: boolean) {
    const ed = this.editor;
    if (!ed) return;
    const ms = this.matches();
    if (!ms.length) return;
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
    this.count.textContent = `${j + 1} of ${ms.length}`;
  }

  // ------------------------------------------------------------------ replacing

  private replaceOne() {
    const ed = this.editor;
    if (!ed) return;
    const ms = this.matches();
    let i = this.current(ms);
    if (i < 0) {
      this.step(true);
      return;
    }
    const m = ms[i];
    const v = ed.vim;
    const rep = expandReplacement(this.repl.value, m.m, this.lastRep);
    this.lastRep = rep;
    v.startChange();
    v.replace(rep, { line: m.line, ch: m.ch }, { line: m.line, ch: m.ch + m.len });
    v.endChange();
    // the next match after the replaced text
    const after = { line: m.line, ch: m.ch + rep.length };
    const rest = this.matches();
    const nx = rest.find((x) => x.line > after.line || (x.line === after.line && x.ch >= after.ch)) ?? rest[0];
    if (nx) {
      v.cursor = { line: nx.line, ch: nx.ch };
      i = rest.indexOf(nx);
      this.count.textContent = `${i + 1} of ${rest.length}`;
    } else {
      v.cursor = v.doc.clip(after);
      this.count.textContent = "No results";
    }
    this.origin = { ...v.cursor };
    ed.render("center");
  }

  private replaceAll() {
    const ed = this.editor;
    if (!ed) return;
    const ms = this.matches();
    if (!ms.length) return;
    const v = ed.vim;
    v.startChange();
    // right to left so earlier positions stay valid
    for (let i = ms.length - 1; i >= 0; i--) {
      const m = ms[i];
      v.replace(expandReplacement(this.repl.value, m.m, this.lastRep), { line: m.line, ch: m.ch }, { line: m.line, ch: m.ch + m.len });
    }
    v.endChange();
    v.cursor = v.doc.clip({ line: ms[0].line, ch: ms[0].ch });
    this.origin = { ...v.cursor };
    const lines = new Set(ms.map((m) => m.line)).size;
    this.message(`Replaced ${ms.length} match${ms.length === 1 ? "" : "es"} on ${lines} line${lines === 1 ? "" : "s"} (u undoes all of them)`);
    this.count.textContent = "No results";
    ed.render();
  }

  // ------------------------------------------------------------------ keys

  private toggle(which: "case" | "regex") {
    if (which === "case") this.matchCase = !this.matchCase;
    else this.useRegex = !this.useRegex;
    this.caseBtn.classList.toggle("on", this.matchCase);
    this.regexBtn.classList.toggle("on", this.useRegex);
    this.update();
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
      if (e.shiftKey) this.step(false);
      else this.close(true);
    } else if (k === "Enter" && field === "repl") {
      stop();
      this.replaceOne();
    } else if (field === "find" && (k === "ArrowUp" || k === "ArrowDown" || (e.ctrlKey && (k === "p" || k === "n")))) {
      // search history, like the vim command line
      const hist = this.editor?.vim.searchHistory ?? [];
      if (!hist.length) return;
      stop();
      const up = k === "ArrowUp" || k === "p";
      this.histIdx = this.histIdx < 0 ? (up ? hist.length - 1 : -1) : this.histIdx + (up ? -1 : 1);
      if (this.histIdx < 0 || this.histIdx >= hist.length) {
        this.histIdx = -1;
        this.find.value = "";
      } else this.find.value = hist[this.histIdx].replace(/^\\[cC]/, "");
      this.update();
    } else if (e.ctrlKey && k === "w" && field === "find") {
      stop();
      const v = this.find.value.replace(/\s*\S+\s*$/, "");
      this.find.value = v;
      this.update();
    }
  }
}
