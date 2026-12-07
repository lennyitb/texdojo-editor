// The outline sidebar from the editor mockup: sections, figures, tables, equations and
// labels across \input files with their PDF pages, a filter, and the document's files below.

import type { Volume } from "../shared/types.js";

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

export class OutlinePanel {
  readonly el: HTMLDivElement;
  private list: HTMLDivElement;
  private filesEl: HTMLDivElement;
  private filter: HTMLInputElement;
  private entries: OutlineEntry[] = [];
  private shown: OutlineEntry[] = [];
  private sel = 0;
  open = false;
  private pendingG = false;

  constructor(
    parent: HTMLElement,
    private host: OutlineHost,
  ) {
    this.filter = h("input", { class: "ol-filter", placeholder: "/ filter sections, figures, labels", spellcheck: "false", "aria-label": "Filter the outline" }) as HTMLInputElement;
    this.list = h("div", { class: "ol-list", tabindex: "0" }) as HTMLDivElement;
    this.filesEl = h("div", { class: "ol-files" }) as HTMLDivElement;
    this.el = h(
      "div",
      { class: "outline", hidden: true },
      h("div", { class: "ol-head" }, h("span", { class: "ol-title", text: "Outline" }), h("span", { class: "mono muted small", text: "j/k move · ⏎ jump · ⎋ close" })),
      h("div", { class: "ol-filter-wrap" }, this.filter),
      this.list,
      this.filesEl,
    ) as HTMLDivElement;
    parent.appendChild(this.el);
    this.filter.addEventListener("input", () => {
      this.sel = 0;
      this.renderList();
    });
    this.filter.addEventListener("keydown", (e) => {
      if (e.key === "Escape" || e.key === "Enter" || e.key === "ArrowDown" || (e.ctrlKey && e.key === "n")) {
        e.preventDefault();
        if (e.key === "Escape" && !this.filter.value) return this.host.close();
        if (e.key === "Enter") return this.pick();
        this.list.focus();
        if (e.key !== "Escape") this.move(1);
      }
    });
    this.list.addEventListener("keydown", (e) => this.onKey(e));
  }

  show() {
    this.open = true;
    this.el.hidden = false;
    this.refresh();
    // start on the section that holds the cursor
    const file = this.host.currentFile();
    const line = this.host.cursorLine();
    let best = 0;
    this.shown.forEach((e, i) => {
      if (e.kind === "sec" && e.file === file && e.line <= line) best = i;
    });
    this.sel = best;
    this.renderList();
    this.list.focus();
  }

  hide() {
    this.open = false;
    this.el.hidden = true;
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
    // a flat list shown as a tree: folders once, with a triangle that folds them, files under them
    const rows: HTMLElement[] = [];
    const dirs = new Set<string>();
    const hidden = (parts: string[], upTo: number) => {
      for (let i = 1; i <= upTo; i++) if (this.collapsed.has(parts.slice(0, i).join("/"))) return true;
      return false;
    };
    const pad = (depth: number) => `padding-left:${8 + depth * 14}px`;
    for (const f of all) {
      const parts = f.p.split("/");
      for (let i = 1; i < parts.length; i++) {
        const d = parts.slice(0, i).join("/");
        if (dirs.has(d)) continue;
        dirs.add(d);
        if (hidden(parts, i - 1)) continue;
        const open = !this.collapsed.has(d);
        rows.push(
          h(
            "button",
            {
              class: "ol-file dir" + (open ? " open" : ""),
              style: pad(i - 1),
              tabindex: "-1",
              "aria-expanded": String(open),
              title: open ? "Collapse" : "Expand",
              onclick: () => {
                if (open) this.collapsed.add(d);
                else this.collapsed.delete(d);
                this.renderFiles();
              },
            },
            h("span", { class: "twisty", "aria-hidden": "true" }),
            parts[i - 1],
          ),
        );
      }
      if (hidden(parts, parts.length - 1)) continue;
      const name = parts[parts.length - 1];
      rows.push(
        f.text
          ? h("button", { class: "ol-file" + (f.p === cur ? " cur" : ""), style: pad(parts.length - 1 + 1), onclick: () => this.host.openFile(f.p), tabindex: "-1", draggable: "true", title: "Drag out to save a copy", ondragstart: (e: DragEvent) => this.drag(e, f.p) }, name, this.host.isDirty(f.p) ? h("span", { class: "mod", text: " ●" }) : null)
          : h("div", { class: "ol-file bin", style: pad(parts.length - 1 + 1), text: name, draggable: "true", title: "Drag out to save a copy", ondragstart: (e: DragEvent) => this.drag(e, f.p) }),
      );
    }
    rows.push(...this.volumeRows(pad));
    this.filesEl.replaceChildren(
      h(
        "div",
        { class: "ol-files-head" },
        h("span", { text: "Files" }),
        h("span", { class: "muted small" }, "drop files to add · ", h("button", { class: "link small", onclick: () => this.host.attachVolume(), title: "Attach a local folder read-only, at /volumes/<name>", text: "attach folder" })),
      ),
      h("div", { class: "ol-files-list" }, ...rows),
    );
  }

  /** Attached folders: a drive icon, an eject button, and every item read-only in gray italics. */
  private volumeRows(pad: (d: number) => string): HTMLElement[] {
    const rows: HTMLElement[] = [];
    for (const v of this.host.volumes()) {
      const key = `/volumes/${v.name}`;
      const open = this.openVolumes.has(key);
      rows.push(
        h(
          "div",
          { class: "ol-file dir vol" + (open ? " open" : ""), style: pad(0), title: `Read-only at /volumes/${v.name} · ${v.files} files · not committed` },
          h(
            "button",
            {
              class: "vol-toggle",
              tabindex: "-1",
              "aria-expanded": String(open),
              onclick: () => {
                if (open) this.openVolumes.delete(key);
                else this.openVolumes.add(key);
                this.renderFiles();
              },
            },
            h("span", { class: "twisty", "aria-hidden": "true" }),
            h("span", { class: "drive", "aria-hidden": "true", text: "⛁" }),
            v.name,
          ),
          h("button", { class: "eject", title: "Eject", "aria-label": `Eject ${v.name}`, onclick: () => this.host.ejectVolume(v.name), text: "⏏" }),
        ),
      );
      if (!open) continue;
      if (!v.paths) {
        rows.push(h("div", { class: "ol-file ro", style: pad(1), text: `${v.files} files (attached elsewhere)` }));
        continue;
      }
      const seen = new Set<string>();
      for (const p of v.paths) {
        const parts = p.split("/");
        for (let i = 1; i < parts.length; i++) {
          const d = parts.slice(0, i).join("/");
          if (seen.has(d)) continue;
          seen.add(d);
          rows.push(h("div", { class: "ol-file ro", style: pad(i), text: parts[i - 1] + "/" }));
        }
        rows.push(h("div", { class: "ol-file ro", style: pad(parts.length), text: parts[parts.length - 1] }));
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

  /** Folders folded shut in the file list; kept while the app runs. */
  private collapsed = new Set<string>();

  private move(d: number) {
    this.sel = Math.max(0, Math.min(this.shown.length - 1, this.sel + d));
    this.renderList();
  }

  private pick() {
    const e = this.shown[this.sel];
    if (!e) return;
    this.host.jump(e.file, e.line);
  }

  private onKey(e: KeyboardEvent) {
    const k = e.key;
    let handled = true;
    if (this.pendingG && k === "g") this.move(-1e6);
    else if (k === "j" || k === "ArrowDown" || (e.ctrlKey && k === "n")) this.move(1);
    else if (k === "k" || k === "ArrowUp" || (e.ctrlKey && k === "p")) this.move(-1);
    else if (k === "G") this.move(1e6);
    else if (k === "g") {
      this.pendingG = true;
      e.preventDefault();
      return;
    } else if (e.ctrlKey && k === "d") this.move(10);
    else if (e.ctrlKey && k === "u") this.move(-10);
    else if (k === "Enter" || k === "l") this.pick();
    else if (k === "Escape" || k === "q") this.host.close();
    else if (k === "/") this.filter.focus();
    else handled = false;
    this.pendingG = false;
    if (handled) e.preventDefault();
  }
}
