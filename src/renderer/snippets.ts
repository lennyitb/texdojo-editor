// The commands for snippet documents and snippet boards (variants of one figure, each on its
// own small page), in both apps. The app around it opens files, saves, builds and shows the
// PDF; this decides what each command does with them.

import { boardName, boardPath, deleteSnippet, duplicateSnippet, findSnippet, freeTitle, isBoardPath, keepOnly } from "../shared/boards.js";
import { pdfFileName } from "../shared/names.js";
import { newSnippet, parseSnippets, snippetAtLine, snippetBody } from "../shared/snippets.js";
import type { Board, Bridge, DocumentInfo, NewBoard, SnippetBuild, SnippetInfo } from "../shared/types.js";
import type { SourceEditor } from "./editor.js";
import type { SnippetAction } from "./pdf.js";

export interface SnippetHost {
  api: Pick<Bridge, "boards" | "newBoard" | "deleteBoard" | "promote" | "listDocuments" | "appendToDocument">;
  doc(): DocumentInfo | null;
  current(): { path: string; editor: SourceEditor; saved: string } | null;
  /** The file's text as it is in the editor; undefined when the document has no such text file. */
  text(path: string): string | undefined;
  editor(path: string): SourceEditor | undefined;
  open(path: string): Promise<void> | void;
  /** Closes a deleted board's tab. */
  drop(path: string): void;
  save(): Promise<boolean>;
  pull(): Promise<void>;
  saveAndBuild(): void | Promise<void>;
  /** Builds the board on screen. */
  build(): void | Promise<void>;
  message(text: string, kind?: "info" | "error"): void;
  /** Buffer text changed outside of typing. */
  edited(): void;
  focusSource(): void;
  /** What the build on screen made of each snippet. */
  built(): SnippetBuild | null;
  /** The PDF page in view while the PDF has the keys; null when the editor has them. */
  pdfPage(): number | null;
  showPage(page: number): void;
  hasUnsaved(): boolean;
  copyText(text: string): void;
  /** False when there is no PDF to copy from. */
  copyImage(page: number): Promise<boolean>;
  /** Where it was saved, or null when cancelled. */
  exportPage(page: number, name: string, board?: string): Promise<string | null>;
  listBoards(): void;
  /** Opens Claude's chat and sends this. */
  ask(prompt: string): Promise<unknown>;
  /** The edit-in-place preview began (null: ended) or must be built again. */
  live(live: LiveFigure | null): void | Promise<void>;
}

/** Edit in place: the figure being edited and the board that builds just it. */
export interface LiveFigure {
  file: string;
  board: string;
  what: string;
}

/** The figure a board is for, from its header line. */
export interface HeaderLink {
  file: string;
  label: string | null;
  line: number;
  promoted: string | null;
}

export class Snippets {
  /** The document's boards, as the server last listed them. */
  list: Board[] = [];
  figure: LiveFigure | null = null;
  /** Where ␣S on a board goes back to, and the board ␣s opens, per document. */
  private memos = new Map<string, { lastBoard?: string; back?: { path: string; line: number } }>();

  constructor(private host: SnippetHost) {}

  private get doc() {
    return this.host.doc();
  }
  private get cur() {
    return this.host.current();
  }

  /**
   * The snippets file the snippet commands work on, or null: a snippet document's main file.
   * (One place to widen when other files hold snippets too.)
   */
  path(): string | null {
    if (this.onBoard()) return this.cur!.path;
    return this.doc && this.doc?.kind === "snippets" ? this.doc.main : null;
  }

  /** The snippets file's editor, opened if it isn't. */
  async file() {
    const path = this.path();
    if (!path) return null;
    if (this.cur?.path !== path) await this.host.open(path);
    return this.cur?.path === path ? this.cur : null;
  }

  /**
   * The snippet commands act on: the one whose page is in view when the PDF has focus, else the
   * one the cursor is in. Its source span (from the current text) and its page in the last build.
   */
  currentSpan(fromCursor = false): { line: number; end: number; title: string; page: number | null } | null {
    const path = this.path();
    if (!path) {
      this.host.message("Snippet commands work in snippet documents (:NewSnippets makes one)", "error");
      return null;
    }
    const text = this.host.text(path) ?? "";
    const spans = parseSnippets(text);
    let line: number | null = null;
    const page = fromCursor ? null : this.host.pdfPage();
    const built = this.host.built()?.snippets ?? [];
    if (page !== null) line = built.find((x) => x.page === page)?.line ?? null;
    else if (this.cur?.path === path) line = this.cur.editor.vim.cursor.line + 1;
    const span = line ? snippetAtLine(spans, line) : null;
    if (!span) {
      this.host.message(page !== null ? "No snippet on this page" : "Put the cursor in a snippet (or go to its page in the PDF)", "error");
      return null;
    }
    const made = built.find((x) => x.line === span.line && x.title === span.title) ?? built.find((x) => x.line <= span.line && span.line <= x.end_line);
    return { ...span, page: made?.page ?? null };
  }

  /** ␣s / :Snippet [title]: a new snippet after the current one, cursor in its body, insert mode. */
  async add(title: string) {
    if (!this.path()) return void this.currentSpan();
    const f = await this.file();
    if (!f) return;
    const ed = f.editor;
    const r = newSnippet(ed.text, ed.vim.cursor.line + 1, title);
    ed.replaceRange(r.insert, { line: r.at, ch: 0 });
    this.host.focusSource();
    if (title) {
      ed.goto(r.body, 0);
      ed.vim.enterInsert("o", 1, { line: r.body, ch: 0 });
    } else {
      // cursor between the braces, to type the title
      ed.goto(r.body - 1, "\\snippet{".length);
      ed.vim.enterInsert("i", 1, { line: r.body - 1, ch: "\\snippet{".length });
    }
    ed.decorate();
  }

  copy(fromCursor = false) {
    const sn = this.currentSpan(fromCursor);
    const path = this.path();
    if (!sn || !path) return;
    const text = this.host.text(path) ?? "";
    const body = snippetBody(text, { line: sn.line, end: sn.end, title: sn.title });
    this.host.copyText(body + "\n");
    this.host.message(`Copied the LaTeX of ${sn.title || "the snippet"}`);
  }

  async copyImage() {
    const sn = this.currentSpan();
    if (!sn) return;
    if (!sn.page) return this.host.message("This snippet has no page in the last build: build it first (␣b)", "error");
    if (!(await this.host.copyImage(sn.page))) return this.host.message("There is no PDF to copy from", "error");
    this.host.message(`Copied ${sn.title || "the snippet"} as an image${this.host.hasUnsaved() ? " (the last build: unsaved edits are not in it)" : ""}`);
  }

  async exportPdf() {
    const sn = this.currentSpan();
    if (!sn || !this.doc) return;
    if (!sn.page) return this.host.message("This snippet has no page in the last build: build it first (␣b)", "error");
    try {
      const name = pdfFileName(sn.title || `${this.doc.title} - snippet`, this.doc.slug);
      const path = await this.host.exportPage(sn.page, name, this.onBoard() ? boardName(this.cur!.path) : undefined);
      if (!path) return this.host.message("Export cancelled");
      this.host.message(`Saved ${sn.title || "the snippet"} to ${path.replace(/^\/Users\/[^/]+/, "~")}`);
    } catch (e) {
      this.host.message(`Export failed: ${(e as Error).message}`, "error");
    }
  }

  /** :SendSnippet doc [file]: appends the snippet's LaTeX to another document (its main file by default). */
  async send(args: string) {
    const sn = this.currentSpan();
    if (!sn || !this.doc) return;
    const [key, file] = args.split(/\s+/).filter(Boolean);
    if (!key) return this.host.message("Usage: :SendSnippet <document short name> [file]", "error");
    const docs = await this.host.api.listDocuments();
    const target = docs.find((d) => d.slug === key || d.id === key) ?? docs.find((d) => d.title.toLowerCase() === key.toLowerCase());
    if (!target) return this.host.message(`No document ${key}`, "error");
    if (target.id === this.doc.id) return this.host.message("That is this document", "error");
    const src = this.path()!;
    const text = this.host.text(src) ?? "";
    const body = snippetBody(text, { line: sn.line, end: sn.end, title: sn.title });
    const path = file || target.main;
    try {
      const r = await this.host.api.appendToDocument(target.id, path, body);
      this.host.message(`Added ${sn.title || "the snippet"} to the end of ${path} in ${target.title} (${r.commit.slice(0, 7)})`);
    } catch (e) {
      this.host.message(`Could not add it: ${(e as Error).message}`, "error");
    }
  }

  // ------------------------------------------------------------------ snippet boards

  /** Whether the open file is a snippet board (`.snippets/<name>.tex`): the PDF pane shows its build. */
  onBoard(): boolean {
    return isBoardPath(this.cur?.path);
  }

  private memo() {
    const id = this.doc?.id ?? "";
    let m = this.memos.get(id);
    if (!m) this.memos.set(id, (m = {}));
    return m;
  }

  /** The board on screen, which ␣s comes back to. */
  shown() {
    if (this.onBoard()) this.memo().lastBoard = boardName(this.cur!.path);
  }

  async load(): Promise<Board[]> {
    if (!this.doc) return [];
    try {
      this.list = await this.host.api.boards(this.doc.id);
    } catch {
      this.list = [];
    }
    return this.list;
  }

  /** The figure a board is for, from its header line (as the file is now). */
  link(path: string): HeaderLink | null {
    const text = this.host.text(path) ?? "";
    const head = text.split("\n").find((l) => l.startsWith("% texdojo-board:"));
    const promoted = text.split("\n").find((l) => l.startsWith("% texdojo-promoted:"))?.slice("% texdojo-promoted:".length).trim() || null;
    if (!head) return null;
    const kv = new Map<string, string>();
    for (const m of head.slice("% texdojo-board:".length).matchAll(/(\w+)=("[^"]*"|\S+)/g)) kv.set(m[1], m[2].replace(/^"|"$/g, ""));
    const file = kv.get("file");
    if (!file) return null;
    return { file, label: kv.get("label") ?? null, line: Number(kv.get("line") ?? 1), promoted };
  }

  /** Opens a board and shows its last build (building it when it has none). */
  async openBoard(name: string) {
    if (!this.doc) return;
    const path = boardPath(name);
    if (this.host.text(path) === undefined) {
      await this.host.pull();
      if (this.host.text(path) === undefined) return this.host.message(`There is no board ${name} (:Boards lists them)`, "error");
    }
    if (!this.onBoard() && this.cur) this.memo().back = { path: this.cur.path, line: this.cur.editor.vim.cursor.line };
    await this.host.open(path);
  }

  /** ␣S off a board, :SnippetThis: a board for the figure at the cursor (or the selected lines). */
  async forFigure(args: string, visual: boolean) {
    if (!this.doc) return;
    if (this.onBoard()) return this.back();
    const f = this.cur;
    if (!f || !f.path.endsWith(".tex")) return this.host.message("Put the cursor in a figure (or select the lines to try) in a .tex file", "error");
    if (this.doc?.kind === "snippets") return this.host.message("This is a snippet document already: ␣s adds a snippet", "error");
    const v = f.editor.vim;
    let req: NewBoard = { file: f.path, line: v.cursor.line + 1 };
    if (visual && v.mode.startsWith("visual")) {
      const a = v.anchor.line;
      const b = v.cursor.line;
      req = { file: f.path, line: Math.min(a, b) + 1, end_line: Math.max(a, b) + 1 };
      v.feed("<Esc>");
    }
    const name = args.trim();
    if (name) req.name = name;
    if (!(await this.host.save())) return;
    try {
      // a board already made for this figure opens instead of a second one
      if (!name) {
        const plan = await this.host.api.newBoard(this.doc.id, req, true);
        const l = plan.board.link;
        const have = (await this.load()).find((b) => b.link && l && b.link.file === l.file && (l.label ? b.link.label === l.label : b.link.line === l.line));
        if (have) {
          await this.openBoard(have.name);
          return this.host.message(`Opened board ${have.name}, already made for ${l?.label ?? "this figure"} (:SnippetThis <name> makes another)`);
        }
      }
      const r = await this.host.api.newBoard(this.doc.id, req);
      this.memo().back = { path: f.path, line: v.cursor.line };
      await this.host.pull();
      await this.load();
      await this.host.open(r.board.path);
      this.host.message(`New board ${r.board.name}${r.board.link ? ` for ${r.board.link.label ?? `the ${r.board.link.env} at line ${r.board.link.line}`}` : ""}: add \\snippet{title} variants, save to build; Promote puts one into the figure`);
      void this.host.build();
    } catch (e) {
      this.host.message(`No board: ${(e as Error).message}`, "error");
    }
  }

  /** ␣S on a board, :BoardBack: back to where ␣S was pressed, or the board's figure. */
  async back() {
    const m = this.memo();
    if (this.onBoard()) {
      const link = this.link(this.cur!.path);
      const back = m.back && (!link || m.back.path === link.file) ? m.back : link ? { path: link.file, line: Math.max(0, link.line - 1) } : null;
      if (!back) return this.host.message("This board is not linked to a figure", "error");
      await this.host.open(back.path);
      this.cur?.editor.goto(back.line, 0, true);
      this.host.focusSource();
    } else this.host.message("Not on a board (␣s opens the last one)");
  }

  /** ␣s outside snippet files: the last board of this document, or the first one. */
  async lastBoard() {
    if (!this.doc) return;
    const m = this.memo();
    const list = await this.load();
    const name = (m.lastBoard && list.some((b) => b.name === m.lastBoard) ? m.lastBoard : list[0]?.name) ?? null;
    if (!name) return this.host.message("This document has no snippet boards: ␣S on a figure makes one", "error");
    await this.openBoard(name);
  }

  async listAll() {
    const list = await this.load();
    if (!list.length) return this.host.message("This document has no snippet boards: ␣S on a figure makes one");
    this.host.listBoards();
    this.host.message(list.map((b) => `${b.name}${b.link?.label ? ` (${b.link.label})` : ""}: ${b.snippets.length} variant${b.snippets.length === 1 ? "" : "s"}`).join(" · "));
  }

  /** The variant a board command works on: `title` if given, else the current one. */
  variant(title: string): { line: number; end: number; title: string } | null {
    if (!this.onBoard()) {
      this.host.message("Board commands work on a snippet board (␣s opens one, ␣S makes one)", "error");
      return null;
    }
    if (title) {
      const sn = findSnippet(this.cur!.editor.text, title);
      if (!sn) this.host.message(`No variant ${title} on this board`, "error");
      return sn;
    }
    return this.currentSpan();
  }

  /** Puts new board text in the editor (undo brings the old back), saves and builds. */
  async rewrite(text: string, line: number | null, note: string) {
    const f = this.cur!;
    f.editor.replaceAll(text);
    if (line) f.editor.goto(line - 1, 0, true);
    this.host.edited();
    this.host.message(note);
    await this.host.saveAndBuild();
  }

  async duplicate(title: string) {
    const sn = this.variant("");
    if (!sn) return;
    const text = this.cur!.editor.text;
    const taken = parseSnippets(text).map((x) => x.title);
    const t = freeTitle(taken, title || `${sn.title || "Variant"} copy`);
    const r = duplicateSnippet(text, sn, t);
    await this.rewrite(r.text, r.line + 1, `Duplicated ${sn.title || "the variant"} as ${t}`);
  }

  async deleteVariant(title: string) {
    const sn = this.variant(title);
    if (!sn) return;
    await this.rewrite(deleteSnippet(this.cur!.editor.text, sn), null, `Deleted ${sn.title || "the variant"} (u brings it back)`);
  }

  async keepOnly(title: string) {
    const sn = this.variant(title);
    if (!sn) return;
    await this.rewrite(keepOnly(this.cur!.editor.text, sn), null, `Kept only ${sn.title || "this variant"} (u brings the others back)`);
  }

  /** :Promote[!] [title]: the variant goes into the figure (the server commits it). */
  async promote(title: string, force: boolean) {
    const sn = this.variant(title);
    if (!sn || !this.doc) return;
    if (!(await this.host.save())) return;
    const name = boardName(this.cur!.path);
    try {
      const r = await this.host.api.promote(this.doc.id, name, sn.title || String(parseSnippets(this.cur!.editor.text).findIndex((x) => x.line === sn.line) + 1), force);
      await this.host.pull();
      this.host.message(`${r.message} (${(r.commit ?? "").slice(0, 7)}); build the document to see it there`);
      void this.host.build();
    } catch (e) {
      const m = (e as Error).message;
      this.host.message(/changed since/.test(m) ? `${m.split(". It is now")[0]}. :Promote! replaces it.` : `Promote failed: ${m}`, "error");
    }
  }

  async deleteBoard(name: string) {
    if (!this.doc) return;
    const n = name || (this.onBoard() ? boardName(this.cur!.path) : "");
    if (!n) return this.host.message("Usage: :BoardDelete <name> (or run it on the board)", "error");
    if (this.onBoard() && boardName(this.cur!.path) === n) {
      this.cur!.editor.replaceAll(this.cur!.saved); // its unsaved edits go with it
      await this.back().catch(() => {});
      if (this.onBoard()) await this.host.open(this.doc.main);
    }
    try {
      await this.host.api.deleteBoard(this.doc.id, n);
      this.host.drop(boardPath(n));
      if (this.memo().lastBoard === n) this.memo().lastBoard = undefined;
      await this.host.pull();
      await this.load();
      this.host.message(`Deleted board ${n} (its history keeps it)`);
    } catch (e) {
      this.host.message(`Could not delete board ${n}: ${(e as Error).message}`, "error");
    }
  }

  /** :Variants [n] [what]: asks Claude in the chat for more variants on this board. */
  async variants(args: string, of?: { title: string; current?: boolean }) {
    if (!this.doc) return;
    if (!this.onBoard()) return this.host.message("Open a board first (␣s, or ␣S on a figure)", "error");
    const path = this.cur!.path;
    const name = boardName(path);
    const m = args.trim().match(/^(\d+)?\s*(.*)$/)!;
    const n = Number(m[1] ?? 3);
    const what = m[2]?.trim();
    if (!(await this.host.save())) return;
    const link = this.link(path);
    const base = of && !of.current && of.title ? `, starting from the variant "${of.title}"` : "";
    const fig = link ? `${link.label ?? "the figure"} in ${link.file}` : "this board";
    const prompt = `On snippet board ${name} (${path}: variants of ${fig}), add ${n} new variant${n === 1 ? "" : "s"}${base}${what ? `: ${what}` : ", each trying a different idea"}. Add them as new \\snippet{short title} blocks at the end of the board; don't change the document itself or the existing variants. Then build with \`texdojo board build ${name}\`, look at the pages, and fix any variant with errors.`;
    this.host.message(`Asked Claude for ${n} variant${n === 1 ? "" : "s"} on board ${name}: they show here when its turn builds the board`);
    await this.host.ask(prompt).catch((err) => this.host.message(`Claude: ${err.message}`, "error"));
  }

  /** ]s-style moves between snippets, by ex command and from the PDF. */
  step(dir: 1 | -1) {
    const path = this.path();
    if (!path) return this.host.message("Not in a snippet document or board", "error");
    const ed = this.host.editor(path);
    const spans = parseSnippets(this.host.text(path) ?? "");
    if (!spans.length) return this.host.message("No snippets yet");
    let line: number;
    const page = this.host.pdfPage();
    const built = this.host.built()?.snippets ?? [];
    if (page !== null) line = built.find((x) => x.page === page)?.line ?? 0;
    else line = (ed?.vim.cursor.line ?? 0) + 1;
    const cur = spans.findIndex((s) => s.line <= line && line <= s.end);
    const i = cur < 0 ? (dir > 0 ? spans.findIndex((s) => s.line > line) : spans.length - 1) : cur + dir;
    const to = spans[Math.max(0, Math.min(spans.length - 1, i < 0 ? 0 : i))];
    ed?.goto(to.line - 1, 0, page === null);
    const at = built.find((x) => x.line <= to.line && to.line <= x.end_line)?.page;
    if (at) this.host.showPage(at);
  }

  /** A button over a board page or on its bar. */
  act(action: SnippetAction, sn: SnippetInfo | null, arg?: string) {
    const title = sn?.title ?? "";
    const at = sn && !sn.current ? sn.line : null;
    const run = async () => {
      if (at && this.cur) this.cur.editor.goto(at - 1, 0); // board commands act on the cursor's variant
      switch (action) {
        case "promote":
          return this.promote(title || String(sn ? parseSnippets(this.cur!.editor.text).findIndex((x) => x.line === sn.line) + 1 : ""), false);
        case "duplicate":
          return this.duplicate("");
        case "variants":
          return this.variants("", sn ?? undefined);
        case "copy":
          return this.copy(true);
        case "delete":
          return this.deleteVariant("");
        case "back":
          return this.back();
        case "open-board":
          return arg ? this.openBoard(arg) : undefined;
        case "new-board":
          return this.newBoard();
        case "delete-board":
          return this.deleteBoard("");
      }
    };
    run().catch((e) => this.host.message(String((e as Error).message ?? e), "error"));
  }

  async newBoard() {
    if (!this.doc) return;
    if (!(await this.host.save())) return;
    try {
      const r = await this.host.api.newBoard(this.doc.id, {});
      await this.host.pull();
      await this.load();
      await this.host.open(r.board.path);
      this.host.message(`New empty board ${r.board.name}: add \\snippet{title} blocks, save to build`);
    } catch (e) {
      this.host.message(`No board: ${(e as Error).message}`, "error");
    }
  }

  // ------------------------------------------------------------------ edit in place

  /** :EditInPlace: starts on the figure at the cursor, or stops. */
  async editInPlace() {
    if (this.figure) return this.stopEditInPlace();
    const { doc, cur } = this;
    if (!doc) return;
    if (this.onBoard()) return this.host.message("This is a board: :EditInPlace works on a figure in the document", "error");
    if (!cur || !cur.path.endsWith(".tex")) return this.host.message("Put the cursor in a figure in a .tex file", "error");
    if (doc.kind === "snippets") return this.host.message("Snippet documents preview each snippet already", "error");
    const req: NewBoard = { file: cur.path, line: cur.editor.vim.cursor.line + 1, empty: true };
    if (!(await this.host.save())) return;
    try {
      const l = (await this.host.api.newBoard(doc.id, req, true)).board.link;
      if (!l) return this.host.message("No figure at the cursor", "error");
      const what = l.label ?? `the ${l.env} at line ${l.line}`;
      // a live board made for this figure before is used again
      const have = (await this.load()).find((b) => b.name.endsWith("-live") && !b.snippets.length && b.link?.file === l.file && (l.label ? b.link.label === l.label : b.link.line === l.line));
      let name = have?.name;
      if (!name) {
        name = (await this.host.api.newBoard(doc.id, req)).board.name;
        await this.host.pull();
        await this.load();
      }
      this.figure = { file: cur.path, board: name, what };
      this.host.message(`Editing ${what} in place: each save rebuilds just this figure. :EditInPlace again (or × on the Figure tab) stops`);
      await this.host.live(this.figure);
    } catch (e) {
      this.host.message(`Edit in place: ${(e as Error).message}`, "error");
    }
  }

  stopEditInPlace() {
    if (!this.figure) return;
    const { what } = this.figure;
    this.figure = null;
    void this.host.live(null);
    this.host.message(`Stopped editing ${what} in place`);
  }
}
