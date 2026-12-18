// The panel summoned over the editor's left edge (␣o), with two tabs: Outline (sections,
// figures, tables, equations and labels across \input files, with their PDF pages) and Files
// (the document's files as a tree, with attached read-only folders at the bottom). Tab or
// gt / gT switch tabs; Esc closes it.

import type { Volume } from "../shared/types.js";
import { LAYOUT, type BarItem } from "../shared/layout.js";
import { barElement } from "./chrome.js";

export interface OutlineEntry {
  kind: "sec" | "fig" | "tab" | "eq" | "label";
  num: string;
  label: string;
  depth: number;
  file: string;
  /** 0-based. */
  line: number;
}

export interface OutlineHost {
  textOf(path: string): string | undefined;
  main(): string | null;
  files(): { text: string[]; binary: string[] };
  currentFile(): string | null;
  cursorLine(): number;
  isDirty(path: string): boolean;
  pageOf(file: string, line: number): number | null;
  /** Drags a document file out of the window, to Finder or another app. */
  dragOut(path: string): void;
  jump(file: string, line: number): void;
  openFile(path: string): void;
  close(): void;
  /** Read-only folders attached to the document (mounted at /volumes/<name>). */
  volumes(): Volume[];
  attachVolume(): void;
  ejectVolume(name: string): void;
  /** Adds files from disk (the open dialog). */
  addFiles(): void;
  /** File mode's keys on a row (a file, or a folder ending in /; null for none): r, dd, n, N. */
  fileKey(key: "rename" | "delete" | "new-file" | "new-folder", path: string | null): void;
}

const h = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...kids: (Node | string | null | false | undefined)[]) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    else if (k === "class") el.className = String(v);
    else if (k === "text") el.textContent = String(v);
    else el.setAttribute(k, String(v));
  }
  for (const c of kids) if (c !== null && c !== false && c !== undefined) el.append(c);
  return el;
};

const SEC_DEPTH: Record<string, number> = { part: -1, chapter: 0, section: 0, subsection: 1, subsubsection: 2, paragraph: 3 };

/** Walks the main file and its \input/\include files in reading order. */
export function buildOutline(main: string, textOf: (p: string) => string | undefined): OutlineEntry[] {
  const out: OutlineEntry[] = [];
  const counters = [0, 0, 0, 0];
  let figs = 0;
  let tabs = 0;
  let eqs = 0;
  let env: { kind: "fig" | "tab" | "eq"; entry: OutlineEntry | null } | null = null;
  const seen = new Set<string>();
  const resolve = (p: string) => {
    let s = p.trim().replace(/^\.\//, "");
    if (textOf(s) !== undefined) return s;
    if (textOf(s + ".tex") !== undefined) return s + ".tex";
    return null;
  };
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    const text = textOf(file);
    if (text === undefined) return;
    const lines = text.split("\n");
    // the preamble (and the files it inputs) holds definitions, not the document's structure
    let start = 0;
    if (file === main) {
      const b = lines.findIndex((l) => /\\begin\{document\}/.test(stripComment(l)));
      if (b >= 0) start = b + 1;
    }
    for (let i = start; i < lines.length; i++) {
      const code = stripComment(lines[i]);
      if (!code.trim()) continue;
      // macro bodies: \begin{figure}[#1] inside a \RenewDocumentEnvironment is not a figure
      if (/#\d/.test(code)) continue;
      const re = /\\(part|chapter|section|subsection|subsubsection|paragraph)(\*?)\s*(?:\[[^\]]*\])?\s*\{((?:[^{}]|\{[^{}]*\})*)\}|\\begin\{(figure\*?|marginfigure|wrapfigure|table\*?|margintable|equation\*?|align\*?|gather\*?|multline\*?)\}|\\end\{(figure\*?|marginfigure|wrapfigure|table\*?|margintable|equation\*?|align\*?|gather\*?|multline\*?)\}|\\caption\s*(?:\[[^\]]*\])?\s*\{((?:[^{}]|\{[^{}]*\})*)|\\label\{([^}]*)\}|\\(?:input|include|subfile)\{([^}]*)\}/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(code))) {
        if (m[1]) {
          const depth = SEC_DEPTH[m[1]] ?? 0;
          let num = "";
          if (!m[2] && depth >= 0) {
            counters[depth]++;
            for (let k = depth + 1; k < counters.length; k++) counters[k] = 0;
            num = counters.slice(0, depth + 1).join(".");
          }
          out.push({ kind: "sec", num, label: clean(m[3]), depth: Math.max(0, depth), file, line: i });
        } else if (m[4]) {
          const k = /^(figure|marginfigure|wrapfigure)/.test(m[4]) ? "fig" : /^(table|margintable)/.test(m[4]) ? "tab" : "eq";
          let entry: OutlineEntry | null = null;
          if (k === "fig") entry = { kind: "fig", num: `Fig ${++figs}`, label: "", depth: 1, file, line: i };
          else if (k === "tab") entry = { kind: "tab", num: `Tab ${++tabs}`, label: "", depth: 1, file, line: i };
          else if (!m[4].endsWith("*")) entry = { kind: "eq", num: `Eq ${++eqs}`, label: "", depth: 1, file, line: i };
          if (entry) out.push(entry);
          env = { kind: k, entry };
        } else if (m[5]) {
          env = null;
        } else if (m[6] !== undefined) {
          if (env?.entry && !env.entry.label) env.entry.label = clean(m[6]).slice(0, 80);
        } else if (m[7]) {
          if (env?.entry) {
            if (!env.entry.label) env.entry.label = m[7];
          } else out.push({ kind: "label", num: "", label: m[7], depth: 1, file, line: i });
        } else if (m[8]) {
          for (const part of m[8].split(",")) {
            const r = resolve(part);
            if (r) visit(r);
          }
        }
      }
    }
  };
  visit(main);
  for (const e of out) if (!e.label) e.label = e.kind === "eq" ? "(no label)" : "(no caption)";
  return out;
}

function stripComment(s: string) {
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "\\") i++;
    else if (s[i] === "%") return s.slice(0, i);
  }
  return s;
}

function clean(s: string) {
  return s
    .replace(/\\(?:emph|textbf|textit|textsf|texttt|mathrm|text)\{([^{}]*)\}/g, "$1")
    .replace(/\$([^$]*)\$/g, "$1")
    .replace(/\\[a-zA-Z]+\*?/g, "")
    .replace(/[{}~]/g, (c) => (c === "~" ? " " : ""))
    .replace(/\s+/g, " ")
    .trim();
}

export type PanelTab = "outline" | "files";

/** The keys of file mode (␣x), as the hint under the files list shows them. */
export const FILE_KEYS: [string, string][] = [
  ["r", "rename"],
  ["dd", "delete"],
  ["n", "new file"],
  ["N", "new folder"],
  ["a", "add files"],
];

interface FileRow {
  el: HTMLElement;
  /** Enter / l: open the file, or open or close the folder. */
  act?: () => void;
  /** h on an open folder closes it; elsewhere h goes to the row's folder. */
  dir?: string;
  open?: boolean;
  parent?: string;
  /** The document file or folder (ending in /) the row stands for. */
  path?: string;
}

export class OutlinePanel {
  readonly el: HTMLDivElement;
  private list: HTMLDivElement;
  private filesEl: HTMLDivElement;
  private filter: HTMLInputElement;
  private fileFilter: HTMLInputElement;
  private outlineBody: HTMLDivElement;
  private filesBody: HTMLDivElement;
  private tabBtns: Record<PanelTab, HTMLButtonElement>;
  private entries: OutlineEntry[] = [];
  private shown: OutlineEntry[] = [];
  private sel = 0;
  private fileRows: FileRow[] = [];
  private fileSel = -1;
  open = false;
  tab: PanelTab = "outline";
  private pendingG = false;
  private pendingD = false;

  constructor(
    parent: HTMLElement,
    private host: OutlineHost,
  ) {
    this.filter = h("input", { class: "ol-filter", placeholder: "/ filter sections, figures, labels", spellcheck: "false", "aria-label": "Filter the outline" }) as HTMLInputElement;
    this.fileFilter = h("input", { class: "ol-filter", placeholder: "/ filter files", spellcheck: "false", "aria-label": "Filter the files" }) as HTMLInputElement;
    this.list = h("div", { class: "ol-list", tabindex: "0" }) as HTMLDivElement;
    this.filesEl = h("div", { class: "ol-list ol-files-list", tabindex: "0" }) as HTMLDivElement;
    // the tabs and the buttons under the files come from LAYOUT.sidebar (src/shared/layout.ts)
    const [outlineTab, filesTab] = LAYOUT.sidebar.tabs;
    const [addItem, attachItem] = LAYOUT.sidebar.filesFooter;
    const tab = (t: PanelTab, item: BarItem) => {
      const b = barElement(item) as HTMLButtonElement;
      b.setAttribute("role", "tab");
      b.onclick = () => this.switchTo(t);
      return b;
    };
    const button = (item: BarItem, run: () => void) => {
      const b = barElement(item) as HTMLButtonElement;
      b.onclick = run;
      return b;
    };
    this.tabBtns = { outline: tab("outline", outlineTab), files: tab("files", filesTab) };
    this.outlineBody = h("div", { class: "ol-body" }, h("div", { class: "ol-filter-wrap" }, this.filter), this.list) as HTMLDivElement;
    this.filesBody = h(
      "div",
      { class: "ol-body", hidden: true },
      h("div", { class: "ol-filter-wrap" }, this.fileFilter),
      this.filesEl,
      // file mode's keys (␣x), always at hand under the list
      h("div", { class: "ol-keys muted small", "aria-label": "File keys" }, ...FILE_KEYS.flatMap(([k, what]) => [h("kbd", { text: k }), ` ${what}  `])),
      h(
        "div",
        { class: "ol-files-foot" },
        button(addItem, () => this.host.addFiles()),
        button(attachItem, () => this.host.attachVolume()),
      ),
    ) as HTMLDivElement;
    this.el = h(
      "div",
      { class: "outline", hidden: true },
      h("div", { class: "ol-head", role: "tablist" }, this.tabBtns.outline, this.tabBtns.files, h("span", { class: "grow" }), h("button", { class: "ol-close", title: "Close (Esc)", "aria-label": "Close", onclick: () => this.host.close(), text: "×" })),
      this.outlineBody,
      this.filesBody,
    ) as HTMLDivElement;
    parent.appendChild(this.el);
    this.filter.addEventListener("input", () => {
      this.sel = 0;
      this.renderList();
    });
    this.fileFilter.addEventListener("input", () => {
      this.fileSel = 0;
      this.renderFiles();
    });
    for (const [input, listEl] of [
      [this.filter, this.list],
      [this.fileFilter, this.filesEl],
    ] as const)
      input.addEventListener("keydown", (e) => {
        if (e.key === "Escape" || e.key === "Enter" || e.key === "ArrowDown" || (e.ctrlKey && e.key === "n")) {
          e.preventDefault();
          if (e.key === "Escape" && !input.value) return this.host.close();
          if (e.key === "Enter") return this.tab === "files" ? this.actFile() : this.pick();
          listEl.focus();
          if (e.key !== "Escape") this.move(1);
        }
      });
    this.list.addEventListener("keydown", (e) => this.onKey(e));
    this.filesEl.addEventListener("keydown", (e) => this.onKey(e));
    this.renderTabs();
  }

  /** Opens the panel on a tab (the last one when left out). */
  show(tab: PanelTab = this.tab) {
    this.open = true;
    this.el.hidden = false;
    this.tab = tab;
    this.refresh();
    // start on the section that holds the cursor, or on the open file
    const file = this.host.currentFile();
    const line = this.host.cursorLine();
    let best = 0;
    this.shown.forEach((e, i) => {
      if (e.kind === "sec" && e.file === file && e.line <= line) best = i;
    });
    this.sel = best;
    this.fileSel = -1;
    this.renderList();
    this.renderFiles();
    this.renderTabs();
    this.focusList();
  }

  hide() {
    this.open = false;
    this.el.hidden = true;
  }

  switchTo(tab: PanelTab) {
    this.tab = tab;
    this.renderTabs();
    this.focusList();
  }

  private renderTabs() {
    for (const t of ["outline", "files"] as PanelTab[]) {
      this.tabBtns[t].classList.toggle("on", this.tab === t);
      this.tabBtns[t].setAttribute("aria-selected", String(this.tab === t));
    }
    this.outlineBody.hidden = this.tab !== "outline";
    this.filesBody.hidden = this.tab !== "files";
  }

  private focusList() {
    (this.tab === "files" ? this.filesEl : this.list).focus();
  }

  private drag(e: DragEvent, path: string) {
    e.preventDefault();
    this.host.dragOut(path);
  }

  refresh() {
    const main = this.host.main();
    this.entries = main ? buildOutline(main, (p) => this.host.textOf(p)) : [];
    this.renderList();
    this.renderFiles();
  }

  private renderList() {
    const q = this.filter.value.trim().toLowerCase();
    this.shown = q ? this.entries.filter((e) => `${e.num} ${e.label}`.toLowerCase().includes(q)) : this.entries;
    this.sel = Math.max(0, Math.min(this.sel, this.shown.length - 1));
    const file = this.host.currentFile();
    const line = this.host.cursorLine();
    let here = -1;
    this.shown.forEach((e, i) => {
      if (e.kind === "sec" && e.file === file && e.line <= line) here = i;
    });
    this.list.replaceChildren(
      ...this.shown.map((e, i) => {
        const page = this.host.pageOf(e.file, e.line + 1);
        return h(
          "button",
          {
            class: `ol-item ${e.kind}` + (i === this.sel ? " sel" : "") + (i === here ? " here" : ""),
            style: `padding-left:${8 + e.depth * 16}px`,
            onclick: () => {
              this.sel = i;
              this.pick();
            },
            tabindex: "-1",
          },
          h("span", { class: "ol-num mono", text: e.num || (e.kind === "label" ? "label" : "") }),
          h("span", { class: "ol-label", text: e.label }),
          page ? h("span", { class: "ol-page muted", text: `p.${page}` }) : null,
        );
      }),
    );
    if (!this.shown.length) this.list.append(h("div", { class: "muted ol-empty", text: this.entries.length ? "Nothing matches." : "No sections yet." }));
    (this.list.children[this.sel] as HTMLElement | undefined)?.scrollIntoView({ block: "nearest" });
  }

  private renderFiles() {
    const { text, binary } = this.host.files();
    const cur = this.host.currentFile();
    const all = [...text.map((p) => ({ p, text: true })), ...binary.map((p) => ({ p, text: false }))].filter((f) => !f.p.startsWith(".texdojo/")).sort((a, b) => a.p.localeCompare(b.p));
    const main = this.host.main();
    // the main file first, then the tree
    const mi = all.findIndex((f) => f.p === main);
    if (mi > 0) all.unshift(...all.splice(mi, 1));
    const rows: FileRow[] = [];
    const pad = (depth: number) => `padding-left:${8 + depth * 14}px`;
    const fileRow = (f: { p: string; text: boolean }, depth: number, name: string, parent?: string): FileRow => {
      const dirty = this.host.isDirty(f.p);
      const el = f.text
        ? h("button", { class: "ol-file" + (f.p === cur ? " cur" : ""), style: pad(depth), onclick: () => this.host.openFile(f.p), tabindex: "-1", draggable: "true", title: f.p === main ? "The main file. Drag out to save a copy" : "Drag out to save a copy", ondragstart: (e: DragEvent) => this.drag(e, f.p) }, name, f.p === main ? h("span", { class: "muted small", text: "  main" }) : null, dirty ? h("span", { class: "mod", text: " ●" }) : null)
        : h("div", { class: "ol-file bin", style: pad(depth), text: name, draggable: "true", title: "Drag out to save a copy", ondragstart: (e: DragEvent) => this.drag(e, f.p) });
      return { el, act: f.text ? () => this.host.openFile(f.p) : undefined, parent, path: f.p };
    };
    const q = this.fileFilter.value.trim().toLowerCase();
    if (q) {
      for (const f of all) if (f.p.toLowerCase().includes(q)) rows.push(fileRow(f, 0, f.p));
    } else {
      // a flat list shown as a tree: folders once, with a triangle that folds them (shut by default)
      const dirs = new Set<string>();
      const hidden = (parts: string[], upTo: number) => {
        for (let i = 1; i <= upTo; i++) if (!this.opened.has(parts.slice(0, i).join("/"))) return true;
        return false;
      };
      for (const f of all) {
        const parts = f.p === main ? [f.p] : f.p.split("/");
        for (let i = 1; i < parts.length; i++) {
          const d = parts.slice(0, i).join("/");
          if (dirs.has(d)) continue;
          dirs.add(d);
          if (hidden(parts, i - 1)) continue;
          const open = this.opened.has(d);
          const toggle = () => {
            if (open) this.opened.delete(d);
            else this.opened.add(d);
            this.renderFiles();
          };
          rows.push({
            el: h("button", { class: "ol-file dir" + (open ? " open" : ""), style: pad(i - 1), tabindex: "-1", "aria-expanded": String(open), title: open ? "Collapse (h)" : "Expand (l)", onclick: toggle }, h("span", { class: "twisty", "aria-hidden": "true" }), parts[i - 1]),
            act: toggle,
            dir: d,
            path: `${d}/`,
            open,
            parent: i > 1 ? parts.slice(0, i - 1).join("/") : undefined,
          });
        }
        if (hidden(parts, parts.length - 1)) continue;
        rows.push(fileRow(f, parts.length, parts[parts.length - 1], parts.length > 1 ? parts.slice(0, -1).join("/") : undefined));
      }
      rows.push(...this.volumeRows(pad));
    }
    this.fileRows = rows;
    if (this.fileSel < 0) this.fileSel = Math.max(0, rows.findIndex((r) => r.el.classList.contains("cur")));
    this.fileSel = Math.max(0, Math.min(this.fileSel, rows.length - 1));
    rows.forEach((r, i) => r.el.classList.toggle("sel", i === this.fileSel));
    this.filesEl.replaceChildren(...rows.map((r) => r.el));
    if (!rows.length) this.filesEl.append(h("div", { class: "muted ol-empty", text: q ? "Nothing matches." : "No files yet: drop some here or Add files…" }));
    rows[this.fileSel]?.el.scrollIntoView({ block: "nearest" });
  }

  /** Attached folders: a drive icon, an eject button, and every item read-only in gray italics. */
  private volumeRows(pad: (d: number) => string): FileRow[] {
    const rows: FileRow[] = [];
    for (const v of this.host.volumes()) {
      const key = `/volumes/${v.name}`;
      const open = this.openVolumes.has(key);
      const toggle = () => {
        if (open) this.openVolumes.delete(key);
        else this.openVolumes.add(key);
        this.renderFiles();
      };
      rows.push({
        el: h(
          "div",
          { class: "ol-file dir vol" + (open ? " open" : ""), style: pad(0), title: `Read-only at /volumes/${v.name} · ${v.files} files · not committed` },
          h("button", { class: "vol-toggle", tabindex: "-1", "aria-expanded": String(open), onclick: toggle }, h("span", { class: "twisty", "aria-hidden": "true" }), h("span", { class: "drive", "aria-hidden": "true", text: "⛁" }), v.name),
          h("button", { class: "eject", title: "Eject", "aria-label": `Eject ${v.name}`, onclick: () => this.host.ejectVolume(v.name), text: "⏏" }),
        ),
        act: toggle,
        dir: key,
        open,
      });
      if (!open) continue;
      if (!v.paths) {
        rows.push({ el: h("div", { class: "ol-file ro", style: pad(1), text: `${v.files} files (attached elsewhere)` }), parent: key });
        continue;
      }
      const seen = new Set<string>();
      for (const p of v.paths) {
        const parts = p.split("/");
        for (let i = 1; i < parts.length; i++) {
          const d = parts.slice(0, i).join("/");
          if (seen.has(d)) continue;
          seen.add(d);
          rows.push({ el: h("div", { class: "ol-file ro", style: pad(i), text: parts[i - 1] + "/" }), parent: key });
        }
        rows.push({ el: h("div", { class: "ol-file ro", style: pad(parts.length), text: parts[parts.length - 1] }), parent: key });
      }
    }
    return rows;
  }

  /** Volumes unfolded in the file list. */
  private openVolumes = new Set<string>();

  /** Re-draws the file list (volumes changed). */
  refreshFiles() {
    this.renderFiles();
  }

  /** Folders opened in the file list (they start shut); kept while the app runs. */
  private opened = new Set<string>();

  private move(d: number) {
    if (this.tab === "files") {
      this.fileSel = Math.max(0, Math.min(this.fileRows.length - 1, this.fileSel + d));
      this.fileRows.forEach((r, i) => r.el.classList.toggle("sel", i === this.fileSel));
      this.fileRows[this.fileSel]?.el.scrollIntoView({ block: "nearest" });
      return;
    }
    this.sel = Math.max(0, Math.min(this.shown.length - 1, this.sel + d));
    this.renderList();
  }

  private pick() {
    const e = this.shown[this.sel];
    if (!e) return;
    this.host.jump(e.file, e.line);
  }

  /** The file or folder under the cursor in the files list. */
  private filePath(): string | null {
    return this.fileRows[this.fileSel]?.path ?? null;
  }

  private actFile() {
    this.fileRows[this.fileSel]?.act?.();
  }

  /** h: closes the folder under the cursor, or moves up to the folder the row is in. */
  private collapse() {
    const r = this.fileRows[this.fileSel];
    if (!r) return;
    if (r.dir && r.open) return r.act?.();
    if (!r.parent) return;
    const at = this.fileRows.findIndex((x) => x.dir === r.parent);
    if (at >= 0) this.move(at - this.fileSel);
  }

  private onKey(e: KeyboardEvent) {
    const k = e.key;
    const files = this.tab === "files";
    let handled = true;
    if (this.pendingG && k === "g") this.move(-1e6);
    else if (this.pendingG && (k === "t" || k === "T")) this.switchTo(files ? "outline" : "files");
    else if (k === "Tab" && !e.metaKey && !e.ctrlKey) this.switchTo(files ? "outline" : "files");
    else if (k === "j" || k === "ArrowDown" || (e.ctrlKey && k === "n")) this.move(1);
    else if (k === "k" || k === "ArrowUp" || (e.ctrlKey && k === "p")) this.move(-1);
    else if (k === "G") this.move(1e6);
    else if (k === "g") {
      this.pendingG = true;
      e.preventDefault();
      return;
    } else if (e.ctrlKey && k === "d") this.move(10);
    else if (e.ctrlKey && k === "u") this.move(-10);
    else if (k === "Enter" || k === "l" || k === "ArrowRight") files ? this.actFile() : this.pick();
    else if (files && (k === "h" || k === "ArrowLeft")) this.collapse();
    else if (files && k === "a") this.host.addFiles();
    else if (files && k === "r") this.host.fileKey("rename", this.filePath());
    else if (files && k === "d" && this.pendingD) this.host.fileKey("delete", this.filePath());
    else if (files && k === "d") {
      this.pendingD = true;
      e.preventDefault();
      return;
    } else if (files && k === "n") this.host.fileKey("new-file", this.filePath());
    else if (files && k === "N") this.host.fileKey("new-folder", this.filePath());
    else if (files && k === "v") this.host.attachVolume();
    else if (k === "Escape" || k === "q") this.host.close();
    else if (k === "/") (files ? this.fileFilter : this.filter).focus();
    else handled = false;
    this.pendingG = false;
    this.pendingD = false;
    if (handled) e.preventDefault();
  }
}
