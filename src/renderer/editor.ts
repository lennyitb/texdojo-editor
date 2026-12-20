// The source pane: CodeMirror 6 as the text surface, our VimEngine for every key.
//
// CodeMirror draws text, syntax colours and scrolling. The engine owns the cursor, modes,
// registers and undo: undo groups are built from CodeMirror ChangeSets between the engine's
// checkpoints, so CodeMirror's own history is not used.

import { ChangeSet, EditorSelection, EditorState, StateEffect, StateField, Text, type Extension } from "@codemirror/state";
import { Decoration, EditorView, GutterMarker, WidgetType, drawSelection, gutter, type DecorationSet, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { StreamLanguage, syntaxHighlighting, HighlightStyle, bracketMatching } from "@codemirror/language";
import { stex } from "@codemirror/legacy-modes/mode/stex";
import { tags as t } from "@lezer/highlight";
import { diffLines, mapLine } from "../shared/merge.js";
import { VimEngine } from "../vim/engine.js";
import { keyFromEvent } from "../vim/keys.js";
import { installPlugins } from "../vim/plugins/index.js";
import { cmpPos, type Pos, type VimHost } from "../vim/types.js";
import type { Mark, SpellEditor } from "./spell.js";

export interface EditorCallbacks {
  /** :w and friends. Return true when handled. */
  exCommand(cmd: string, args: string, bang: boolean): boolean;
  message(text: string, kind: "info" | "error"): void;
  onState(): void;
  onChange(): void;
  /** Cursor moved (for forward sync and latching). */
  onCursor(): void;
  /** Every text change, with the document before it, for moving comment anchors. */
  onEdit?(changes: ChangeSet, before: Text): void;
  /** n, N, * or the search form moved the cursor to a match: highlight it in the PDF. */
  onSearchJump?(): void;
  /** "/" and "?" in normal and visual mode: the app's search form. Return true when shown. */
  openSearch?(forward: boolean): boolean;
  clipboardRead(): string;
  clipboardWrite(text: string): void;
  /** `:set` options the app owns. True when handled. */
  option?(name: string, on: boolean): boolean;
  /** A right click at an offset: true when the app shows its own menu there (a misspelling). */
  contextMenu?(offset: number): boolean;
}

const setDecos = StateEffect.define<DecorationSet>();
const decoField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(d, tr) {
    for (const e of tr.effects) if (e.is(setDecos)) return e.value;
    return d.map(tr.changes);
  },
  provide: (f) => EditorView.decorations.from(f),
});

// spell marks live in their own field, so they move with edits between checks
const setSpell = StateEffect.define<DecorationSet>();
const spellField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(d, tr) {
    for (const e of tr.effects) if (e.is(setSpell)) return e.value;
    return d.map(tr.changes);
  },
  provide: (f) => EditorView.decorations.from(f),
});

class LabelWidget extends WidgetType {
  constructor(readonly label: string) {
    super();
  }
  override eq(o: LabelWidget) {
    return o.label === this.label;
  }
  // a zero-width anchor with the label floating over the top of the target, so the text neither
  // reflows nor hides the characters being jumped to
  toDOM() {
    const a = document.createElement("span");
    a.className = "cm-vim-label-at";
    const s = document.createElement("span");
    s.className = "cm-vim-label";
    s.textContent = this.label;
    a.append(s);
    return a;
  }
}

class EolCursorWidget extends WidgetType {
  toDOM() {
    const s = document.createElement("span");
    s.className = "cm-vim-cursor cm-vim-eol";
    s.textContent = " ";
    return s;
  }
}

const highlight = HighlightStyle.define([
  { tag: t.keyword, color: "var(--cmd)" },
  { tag: t.tagName, color: "var(--cmd)" },
  { tag: t.atom, color: "var(--cmd)" },
  { tag: t.comment, color: "var(--com)", fontStyle: "italic" },
  { tag: t.keyword, color: "var(--cmd)" },
  { tag: t.string, color: "var(--math)" },
  { tag: t.number, color: "var(--math)" },
  { tag: t.bracket, color: "var(--brace)" },
  { tag: t.variableName, color: "var(--math)" },
  { tag: t.special(t.string), color: "var(--math)" },
  { tag: t.meta, color: "var(--com)" },
  { tag: t.invalid, color: "var(--warn)" },
]);

const cursorLine = StateEffect.define<number>();

class NumMarker extends GutterMarker {
  constructor(
    readonly text: string,
    readonly cur: boolean,
  ) {
    super();
  }
  override eq(o: NumMarker) {
    return o.text === this.text && o.cur === this.cur;
  }
  override toDOM() {
    const s = document.createElement("span");
    s.textContent = this.text;
    if (this.cur) s.className = "cm-curnum";
    return s;
  }
}

/** Line numbers relative to the cursor, like 'relativenumber' with 'number'. */
function relativeNumbers(getCursorLine: () => number): Extension {
  return gutter({
    class: "cm-lineNumbers",
    lineMarker(view, line) {
      const n = view.state.doc.lineAt(line.from).number;
      const cur = getCursorLine() + 1;
      return new NumMarker(n === cur ? String(n) : String(Math.abs(n - cur)), n === cur);
    },
    lineMarkerChange: (u) => u.transactions.some((tr) => tr.effects.some((e) => e.is(cursorLine))),
    initialSpacer: () => new NumMarker("9999", false),
  });
}

export class SourceEditor implements VimHost, SpellEditor {
  readonly view: EditorView;
  readonly vim: VimEngine;
  private group: { changes: ChangeSet; before: Text; meta: number } | null = null;
  private undoStack: { changes: ChangeSet; before: Text }[] = [];
  private redoStack: { changes: ChangeSet; before: Text }[] = [];
  private labels: { pos: Pos; label: string }[] = [];
  private dim: { from: number; to: number } | null = null;
  private applying = false;
  private lastCursor: Pos = { line: 0, ch: 0 };
  /** vim's scrolloff: screen lines kept between the cursor and the top or bottom of the view. */
  scrolloff = 7;
  private numberedLine = -1;
  /** Error and warning lines from the last build, 0-based, for the gutter marks. */
  diagnostics: { line: number; kind: "error" | "warning"; text: string }[] = [];
  flash: { line: number; until: number } | null = null;
  /** Commented line ranges, 0-based inclusive, for the margin marks. */
  comments: { from: number; to: number; active: boolean }[] = [];
  showCommentBg = false;
  /** When the owner last changed the text here (typing, paste, undo), not a pull or a merge; ms. */
  editedAt = 0;
  private fromOutside = false;

  constructor(
    parent: HTMLElement,
    private cb: EditorCallbacks,
    vimrc = "",
  ) {
    const self = this;
    this.view = new EditorView({
      parent,
      state: EditorState.create({
        doc: "",
        extensions: [
          relativeNumbers(() => self.vim?.cursor.line ?? 0),
          drawSelection({ cursorBlinkRate: 0 }),
          StreamLanguage.define(stex),
          syntaxHighlighting(highlight),
          bracketMatching(),
          EditorView.lineWrapping,
          decoField,
          spellField,
          EditorState.tabSize.of(8),
          EditorView.editable.of(true),
          EditorView.contentAttributes.of({ spellcheck: "false", autocorrect: "off", autocapitalize: "off" }),
          EditorView.domEventHandlers({
            keydown: (e) => self.onKey(e),
            paste: (e) => self.onPaste(e),
            mousedown: (e, view) => self.onMouseDown(e, view),
            contextmenu: (e, view) => {
              const at = view.posAtCoords({ x: e.clientX, y: e.clientY });
              if (at == null || !self.cb.contextMenu?.(at)) return false;
              e.preventDefault();
              return true;
            },
            beforeinput: (e) => self.onInput(e),
            compositionstart: () => {
              self.composition = { base: self.view.state.doc, changes: null };
              return false;
            },
            compositionend: (e) => {
              const c = self.composition;
              // CodeMirror reads the last of the text from the page just after this event
              if (c) setTimeout(() => self.endComposition(c, e.data));
              return false;
            },
          }),
          ViewPlugin.fromClass(
            class {
              update(u: ViewUpdate) {
                const c = self.composition;
                if (c && u.docChanged && !self.applying) c.changes = c.changes ? c.changes.compose(u.changes) : u.changes;
                if (u.viewportChanged && !self.applying) queueMicrotask(() => self.decorate());
              }
            },
          ),
        ],
      }),
    });
    const sd = this.view.scrollDOM;
    const scrolled = () => (this.inputAt = this.scrollInputAt = performance.now());
    sd.addEventListener("wheel", scrolled, { passive: true });
    sd.addEventListener("pointerdown", scrolled);
    // only a scroll the user made with the wheel or the scroll bar pulls the cursor along: the
    // scrolls that follow a jump (n, a search, a goto) can land frames later, while CodeMirror
    // measures wrapped lines, and pulling the cursor then left it a line short of the jump
    sd.addEventListener("scroll", () => {
      const now = performance.now();
      if (now - this.scrollInputAt < 400 && this.scrollInputAt > this.jumpAt && !this.keyDriven) this.keepCursorVisible();
      // the PDF's latch scrolling here carries the cursor along too (CodeMirror may still shift
      // the text as it measures wrapped lines, so this runs on each scroll, not once per frame)
      else if (now - this.glideAt < 400 && this.glideAt > this.jumpAt) this.keepCursorVisible();
    });
    this.vim = new VimEngine(this, { leader: " ", shiftwidth: 2, expandtab: true, tabstop: 8 });
    installPlugins(this.vim);
    // "/" and "?" open the search tab when the app has one (d/pat and friends stay vim's)
    for (const [k, fwd] of [["/", true], ["?", false]] as const) this.vim.defineAction(k, () => void this.cb.openSearch?.(fwd));
    this.vim.events.onChange = () => this.render();
    this.vim.events.onSearchJump = () => this.jumpedToMatch();
    this.applyVimrc(vimrc);
  }

  // ------------------------------------------------------------------ VimHost

  lineCount() {
    return this.view.state.doc.lines;
  }
  getLine(n: number) {
    const d = this.view.state.doc;
    return n >= 0 && n < d.lines ? d.line(n + 1).text : "";
  }
  replaceRange(text: string, from: Pos, to: Pos = from) {
    if (!this.fromOutside) this.editedAt = Date.now();
    const a = this.toOffset(from);
    const b = this.toOffset(to);
    const before = this.view.state.doc;
    const changes = ChangeSet.of({ from: a, to: b, insert: text }, before.length);
    if (!this.group) this.group = { changes: ChangeSet.empty(before.length), before, meta: 0 };
    this.group.changes = this.group.changes.compose(changes);
    this.redoStack = [];
    this.applying = true;
    this.view.dispatch({ changes });
    this.applying = false;
    this.cb.onEdit?.(changes, before);
    this.cb.onChange();
  }
  checkpoint() {
    this.closeGroup();
  }
  private closeGroup() {
    if (this.group && !this.group.changes.empty) this.undoStack.push({ changes: this.group.changes, before: this.group.before });
    this.group = null;
  }
  undo(): number | null {
    this.editedAt = Date.now();
    this.closeGroup();
    const g = this.undoStack.pop();
    if (!g) return null;
    const inv = g.changes.invert(g.before);
    const line = this.firstChangedLine(inv);
    const before = this.view.state.doc;
    this.applying = true;
    this.view.dispatch({ changes: inv });
    this.applying = false;
    this.cb.onEdit?.(inv, before);
    this.redoStack.push(g);
    this.cb.onChange();
    return line;
  }
  redo(): number | null {
    this.editedAt = Date.now();
    this.closeGroup();
    const g = this.redoStack.pop();
    if (!g) return null;
    const line = this.firstChangedLine(g.changes);
    const before = this.view.state.doc;
    this.applying = true;
    this.view.dispatch({ changes: g.changes });
    this.applying = false;
    this.cb.onEdit?.(g.changes, before);
    this.undoStack.push(g);
    this.cb.onChange();
    return line;
  }
  private firstChangedLine(cs: ChangeSet): number {
    let first = -1;
    cs.iterChangedRanges((fromA) => {
      if (first < 0) first = fromA;
    });
    if (first < 0) return 0;
    return this.view.state.doc.lineAt(Math.min(first, this.view.state.doc.length)).number - 1;
  }
  clipboardRead() {
    return this.cb.clipboardRead();
  }
  clipboardWrite(t: string) {
    this.cb.clipboardWrite(t);
  }
  visibleLines() {
    const v = this.view;
    const y0 = v.scrollDOM.getBoundingClientRect().top - v.documentTop;
    const d = v.state.doc;
    const topB = v.lineBlockAtHeight(Math.max(0, y0 + 1));
    const botB = v.lineBlockAtHeight(Math.max(0, y0 + v.scrollDOM.clientHeight - 2));
    let top = d.lineAt(topB.from).number - 1;
    let bottom = d.lineAt(botB.from).number - 1;
    // only lines that are fully shown
    if (topB.top < y0 - 1 && top < bottom) top++;
    if (botB.bottom > y0 + v.scrollDOM.clientHeight + 1 && bottom > top) bottom--;
    return { top, bottom };
  }
  moveDisplayLine(p: Pos, dir: 1 | -1): Pos | null {
    const v = this.view;
    const off = this.toOffset(p);
    const goal = this.displayGoal && this.displayGoal.at === off ? this.displayGoal.x : undefined;
    let range = EditorSelection.cursor(off, 1, undefined, goal);
    if (goal === undefined) {
      const c = v.coordsAtPos(off, 1);
      if (c) range = EditorSelection.cursor(off, 1, undefined, c.left - v.contentDOM.getBoundingClientRect().left);
    }
    const next = v.moveVertically(range, dir > 0);
    if (next.head === off) return null;
    this.displayGoal = { at: next.head, x: next.goalColumn ?? range.goalColumn ?? 0 };
    return this.toPos(next.head);
  }
  private displayGoal: { at: number; x: number } | null = null;
  displayLineEdge(p: Pos, end: boolean): Pos {
    const off = this.toOffset(p);
    const r = this.view.moveToLineBoundary(EditorSelection.cursor(off, 1), end, true);
    let head = r.head;
    // the end of a wrapped screen line is the start of the next one: step back onto it
    if (end && head > off && head < this.view.state.doc.lineAt(off).to) head--;
    return this.toPos(head);
  }
  scrollTo(line: number, where: "top" | "center" | "bottom") {
    const pos = this.view.state.doc.line(Math.min(this.lineCount(), line + 1)).from;
    this.view.dispatch({ effects: EditorView.scrollIntoView(pos, { y: where === "top" ? "start" : where === "bottom" ? "end" : "center" }) });
  }
  exCommand(cmd: string, args: string, bang: boolean) {
    return this.cb.exCommand(cmd, args, bang);
  }
  option(name: string, on: boolean) {
    return this.cb.option?.(name, on) ?? false;
  }
  message(text: string, kind: "info" | "error" = "info") {
    this.cb.message(text, kind);
  }
  showLabels(labels: { pos: Pos; label: string }[], dim: { from: number; to: number } | null) {
    this.labels = labels;
    this.dim = dim;
    this.decorate();
  }
  clearLabels() {
    this.labels = [];
    this.dim = null;
    this.decorate();
  }

  // ------------------------------------------------------------------ document

  /** Replaces the whole text (opening a file). Clears undo. */
  setText(text: string, cursor?: Pos) {
    this.group = null;
    this.undoStack = [];
    this.redoStack = [];
    this.applying = true;
    const st = this.view.state;
    this.view.dispatch({ changes: { from: 0, to: st.doc.length, insert: text } });
    this.applying = false;
    if (this.vim.mode !== "normal") this.vim.feed("<Esc>");
    this.vim.cursor = this.vim.doc.clip(cursor ?? { line: 0, ch: 0 });
    this.render("center");
  }

  /** Replaces the text from outside (pull, agent merge) keeping undo possible. */
  replaceAll(text: string) {
    const cur = this.view.state.doc.toString();
    if (cur === text) return;
    // only the changed lines, last first, so the cursor and view stay where they were
    const a = cur.split("\n");
    const b = text.split("\n");
    const hunks = diffLines(a, b);
    const cursor = { ...this.vim.cursor };
    const line = mapLine(hunks, cursor.line);
    this.vim.startChange();
    this.fromOutside = true;
    for (const h of [...hunks].reverse()) {
      const ins = b.slice(h.b0, h.b1);
      if (h.a0 === h.a1) {
        // pure insert before line a0 (or after the last line)
        if (h.a0 < a.length) this.replaceRange(ins.join("\n") + "\n", { line: h.a0, ch: 0 });
        else this.replaceRange("\n" + ins.join("\n"), { line: a.length - 1, ch: a[a.length - 1].length });
      } else if (h.b0 === h.b1) {
        // pure delete of lines a0..a1
        if (h.a1 < a.length) this.replaceRange("", { line: h.a0, ch: 0 }, { line: h.a1, ch: 0 });
        else if (h.a0 > 0) this.replaceRange("", { line: h.a0 - 1, ch: a[h.a0 - 1].length }, { line: h.a1 - 1, ch: a[h.a1 - 1].length });
        else this.replaceRange("", { line: 0, ch: 0 }, { line: h.a1 - 1, ch: a[h.a1 - 1].length });
      } else this.replaceRange(ins.join("\n"), { line: h.a0, ch: 0 }, { line: h.a1 - 1, ch: a[h.a1 - 1].length });
    }
    this.fromOutside = false;
    this.vim.endChange();
    this.vim.cursor = this.vim.doc.clip({ line, ch: cursor.ch });
    this.render();
  }

  get text() {
    return this.view.state.doc.toString();
  }

  focus() {
    this.view.focus();
  }

  /** Moves the cursor (reverse sync, outline, errors) and scrolls it into view. */
  goto(line: number, ch = 0, flash = false) {
    if (this.vim.mode !== "normal") this.vim.feed("<Esc>");
    this.vim.jumps.push({ ...this.vim.cursor });
    this.vim.cursor = this.vim.doc.clip({ line, ch });
    this.vim.curswant = this.vim.cursor.ch;
    if (flash) this.flash = { line, until: Date.now() + 900 };
    this.glide = null; // a latched glide still under way would pull the view back off the line
    this.gotoAt = performance.now();
    this.render("center");
    if (flash) setTimeout(() => this.decorate(), 950);
  }

  /** Selects a range in visual mode (from a selection in the PDF) and scrolls it into view. */
  selectVisual(from: Pos, to: Pos, mode: "visual" | "visual-line") {
    if (this.vim.mode !== "normal") this.vim.feed("<Esc>");
    this.vim.jumps.push({ ...this.vim.cursor });
    this.vim.selectVisual(from, to, mode);
    this.render("center");
  }

  // ------------------------------------------------------------------ spell checking

  private keyFilter: ((key: string) => boolean) | null = null;

  cursorOffset() {
    return this.toOffset(this.vim.cursor);
  }
  typing() {
    return this.vim.mode === "insert" || this.vim.mode === "replace";
  }
  get mode() {
    return this.vim.mode;
  }
  setSpellMarks(marks: Mark[], current: Mark | null) {
    const len = this.view.state.doc.length;
    const set = Decoration.set(
      marks
        .filter((m) => m.to <= len && m.to > m.from)
        .map((m) => {
          const cur = current && current.from === m.from && current.word === m.word;
          const title = m.british ? `British spelling: American “${m.british}”` : undefined;
          return Decoration.mark({ class: cur ? "cm-spell cm-spell-current" : "cm-spell", attributes: title ? { title } : undefined }).range(m.from, m.to);
        }),
      true,
    );
    this.view.dispatch({ effects: setSpell.of(set) });
  }
  replaceText(from: number, to: number, text: string) {
    if (this.vim.mode !== "normal") this.vim.feed("<Esc>");
    this.vim.startChange();
    this.replaceRange(text, this.toPos(from), this.toPos(to));
    this.vim.endChange();
    this.vim.cursor = this.vim.doc.clip(this.toPos(from));
    this.vim.curswant = this.vim.cursor.ch;
    this.render();
  }
  gotoOffset(offset: number) {
    const p = this.toPos(Math.min(offset, this.view.state.doc.length));
    this.goto(p.line, p.ch);
  }
  setKeyFilter(f: ((key: string) => boolean) | null) {
    this.keyFilter = f;
  }
  feed(keys: string) {
    this.vim.feed(keys);
    this.render();
  }

  // ------------------------------------------------------------------ input

  private mapTimer: ReturnType<typeof setTimeout> | null = null;
  /** Last wheel, pointer or key input: scrolls soon after it are the user's. */
  inputAt = 0;
  private keyDriven = false;
  /** Last wheel or scroll bar input, and the last scroll the editor asked for itself. */
  private scrollInputAt = 0;
  private jumpAt = 0;
  userDriven() {
    return performance.now() - this.inputAt < 400;
  }

  /** The scrollTop that puts a (fractional, 1-based) line `frac` of the way down the view. */
  private scrollTopFor(line: number, frac: number) {
    const v = this.view;
    const d = v.state.doc;
    const n = Math.max(1, Math.min(d.lines, Math.floor(line)));
    const b = v.lineBlockAt(d.line(n).from);
    const sd = v.scrollDOM;
    const docOff = v.documentTop - sd.getBoundingClientRect().top + sd.scrollTop;
    const y = b.top + (line - n) * b.height + docOff;
    return Math.max(0, Math.min(sd.scrollHeight - sd.clientHeight, y - sd.clientHeight * frac));
  }

  /** Scrolls so that a (fractional, 1-based) line sits `frac` of the way down the view. */
  scrollLineTo(line: number, frac = 0.3) {
    this.glide = null;
    this.view.scrollDOM.scrollTop = this.scrollTopFor(line, frac);
  }

  /**
   * Follows a target line smoothly (the PDF's latch). The PDF sends a new target on every
   * scroll event, and its line mapping moves in uneven steps (a figure is tall on the page
   * but short in the source), so the editor eases toward the target each frame instead of
   * jumping. The target is recomputed every frame, which absorbs CodeMirror re-measuring
   * line heights as they scroll into view.
   */
  glideToLine(line: number, frac = 0.3) {
    // the PDF's latch still sending after a reverse sync (a trackpad's momentum) must not pull
    // the view, and then the cursor, away from the line that was asked for
    if (performance.now() - this.gotoAt < 800) return;
    const first = !this.glide;
    this.glide = { line, frac };
    if (!first) return;
    const sd = this.view.scrollDOM;
    if (Math.abs(this.scrollTopFor(line, frac) - sd.scrollTop) > sd.clientHeight * 2) {
      this.glideAt = performance.now();
      this.scrollLineTo(line, frac);
      return;
    }
    const step = () => {
      const g = this.glide;
      if (!g || this.userDriven()) {
        this.glide = null;
        return;
      }
      const target = this.scrollTopFor(g.line, g.frac);
      const cur = sd.scrollTop;
      const diff = target - cur;
      if (Math.abs(diff) < 0.5) {
        this.glideAt = performance.now();
        sd.scrollTop = target;
        this.glide = null;
        return;
      }
      this.glideAt = performance.now();
      sd.scrollTop = cur + diff * 0.3;
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }
  private glide: { line: number; frac: number } | null = null;
  /** The last scroll the latch made, which pulls the cursor along like a wheel scroll. */
  private glideAt = 0;
  private gotoAt = 0;

  /**
   * Text an input method is composing (Japanese, or é typed with ⌥E). The browser shows it in
   * the text while it is composed; at its end that is taken out again and the finished text goes
   * through vim like typed keys, so u, . and macros have it.
   */
  private composition: { base: Text; changes: ChangeSet | null } | null = null;

  private endComposition(c: NonNullable<SourceEditor["composition"]>, text: string) {
    if (this.composition !== c) return;
    this.composition = null;
    if (c.changes) {
      this.applying = true;
      this.view.dispatch({ changes: c.changes.invert(c.base) });
      this.applying = false;
    }
    this.typeText(text);
    this.render();
  }

  /** Text that came without key presses: an input method's, the emoji picker's, dictation's. */
  private typeText(text: string) {
    const v = this.vim;
    // as a command the keys mean nothing, unless vim waits for a character (f, r)
    if (v.mode !== "insert" && v.mode !== "replace" && !v.cmdline && !v.showcmd) return;
    for (const c of text) v.handleKey(c === "\n" ? "<CR>" : c);
  }

  /** The browser never edits the text itself, but for showing what is being composed. */
  private onInput(e: InputEvent): boolean {
    if (this.composition) return false;
    e.preventDefault();
    if (e.inputType === "insertText" && e.data) this.typeText(e.data);
    return true;
  }

  private onKey(e: KeyboardEvent): boolean {
    // 229: the input method took the key (WebKit says so before the composition starts and after it ends)
    if (this.composition || e.isComposing || e.keyCode === 229) return false;
    if (e.metaKey && !/^(Arrow|Backspace$|Delete$)/.test(e.key)) return false; // app shortcuts
    const k = keyFromEvent(e);
    if (!k) return false;
    e.preventDefault();
    e.stopPropagation();
    // spell mode takes its keys before vim (only in normal mode, so e can edit by hand)
    if (this.keyFilter && this.vim.mode === "normal" && !this.vim.cmdline && this.keyFilter(k)) return true;
    if (this.keyFilter && this.vim.mode !== "normal") this.keyFilter(k);
    if (this.mapTimer) clearTimeout(this.mapTimer);
    this.inputAt = performance.now();
    this.keyDriven = true;
    this.vim.handleKey(k);
    requestAnimationFrame(() => (this.keyDriven = false));
    if (this.vim.hasPendingMapping) this.mapTimer = setTimeout(() => this.vim.flushMapping(), 1000);
    return true;
  }

  private onMouseDown(e: MouseEvent, view: EditorView): boolean {
    if (e.button !== 0) return false;
    const at = view.posAtCoords({ x: e.clientX, y: e.clientY });
    if (at == null) return false;
    e.preventDefault();
    view.focus();
    const v = this.vim;
    const p = this.toPos(at);
    if (v.mode === "insert" || v.mode === "replace") v.feed("<Esc>");
    if (e.shiftKey && !v.mode.startsWith("visual")) {
      v.anchor = { ...v.cursor };
      v.mode = "visual";
    } else if (e.detail === 2 || e.detail >= 3) {
      if (v.mode.startsWith("visual")) v.feed("<Esc>");
      v.cursor = v.doc.clip(p);
      v.feed(e.detail === 2 ? "viw" : "V");
      this.render();
      this.dragBy(view, e.detail === 2 ? "word" : "line");
      return true;
    } else if (v.mode.startsWith("visual")) v.feed("<Esc>");
    const start = v.doc.clip(p);
    if (!e.shiftKey) v.cursor = start;
    v.curswant = v.cursor.ch;
    this.render();
    // drag: visual mode from the press to the pointer
    const move = (ev: MouseEvent) => {
      const q = view.posAtCoords({ x: ev.clientX, y: ev.clientY });
      if (q == null) return;
      const pos = this.toPos(q);
      if (!v.mode.startsWith("visual")) {
        if (pos.line === start.line && pos.ch === start.ch) return;
        v.anchor = { ...start };
        v.mode = "visual";
      }
      // the character under the pointer is included, like vim's mouse selection
      const back = pos.line === v.anchor.line ? pos.ch > v.anchor.ch : pos.line > v.anchor.line;
      v.cursor = v.doc.clip({ line: pos.line, ch: back && pos.ch > 0 ? pos.ch - 1 : pos.ch });
      v.curswant = v.cursor.ch;
      this.render();
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
    return true;
  }

  /**
   * A drag after a double or triple click grows the selection by whole words or lines, from the
   * word or line that was clicked, the way text views do.
   */
  private dragBy(view: EditorView, unit: "word" | "line") {
    const v = this.vim;
    const first = { from: { ...v.anchor }, to: { ...v.cursor } };
    const before = (a: Pos, b: Pos) => a.line < b.line || (a.line === b.line && a.ch < b.ch);
    const move = (ev: MouseEvent) => {
      const q = view.posAtCoords({ x: ev.clientX, y: ev.clientY });
      if (q == null || !v.mode.startsWith("visual")) return;
      const pos = v.doc.clip(this.toPos(q));
      if (unit === "line") {
        v.anchor = { line: pos.line < first.from.line ? first.to.line : first.from.line, ch: 0 };
        v.cursor = { line: pos.line, ch: Math.min(v.curswant, v.doc.maxCol(pos.line)) };
      } else {
        const w = wordAt(v.doc.line(pos.line), pos.ch, (c) => v.doc.cls(c));
        if (before(pos, first.from)) {
          v.anchor = { ...first.to };
          v.cursor = { line: pos.line, ch: w.from };
        } else {
          v.anchor = { ...first.from };
          v.cursor = before(first.to, pos) ? { line: pos.line, ch: w.to } : { ...first.to };
        }
        v.curswant = v.cursor.ch;
      }
      this.render();
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  }

  /** The cursor is on a search match now (n, N, *, or the search form). */
  jumpedToMatch() {
    this.cb.onSearchJump?.();
  }

  /** The scrolloff margin in pixels, never more than leaves one screen line between the margins. */
  private scrolloffPx() {
    const lh = this.view.defaultLineHeight;
    const room = Math.max(0, (this.view.scrollDOM.clientHeight - lh) / 2);
    return Math.min(Math.max(0, this.scrolloff) * lh, room);
  }

  /**
   * After the view scrolls (the wheel, the scroll bar, or the PDF's latch), keeps the cursor on
   * screen and `scrolloff` screen lines from the edges, as vim does. It moves by screen lines,
   * so a long wrapped paragraph keeps the cursor near the margin, not at the paragraph's start.
   */
  keepCursorVisible() {
    const v = this.vim;
    if (v.mode === "insert" || v.mode === "replace" || v.cmdline) return;
    const view = this.view;
    const sd = view.scrollDOM;
    const rect = sd.getBoundingClientRect();
    const lh = view.defaultLineHeight;
    const margin = this.scrolloffPx();
    // at the very top or bottom of the file there is nothing left to scroll: no margin there
    const minY = rect.top + (sd.scrollTop > 1 ? margin : 0);
    const maxY = rect.bottom - (sd.scrollTop < sd.scrollHeight - sd.clientHeight - 1 ? margin : 0);
    const head = this.toOffset(v.cursor);
    const at = view.coordsAtPos(head);
    let y: number;
    if (!at) y = head < view.viewport.from ? minY + lh / 2 : maxY - lh / 2;
    else if (at.top < minY - 1) y = minY + lh / 2;
    else if (at.bottom > maxY + 1) y = maxY - lh / 2;
    else return;
    const content = view.contentDOM.getBoundingClientRect();
    const x = at ? at.left : content.left + view.defaultCharacterWidth * v.curswant;
    const off = view.posAtCoords({ x: Math.max(content.left + 1, x), y }, false);
    const p = v.doc.clip(this.toPos(off));
    if (cmpPos(p, v.cursor) === 0) return;
    v.cursor = p;
    this.render("none");
  }

  private onPaste(e: ClipboardEvent): boolean {
    e.preventDefault();
    const text = e.clipboardData?.getData("text/plain") ?? "";
    if (!text) return true;
    if (this.vim.mode === "insert" || this.vim.mode === "replace") {
      const cur = this.vim.cursor;
      this.vim.replace(text, cur);
      const parts = text.split("\n");
      this.vim.cursor = parts.length === 1 ? { line: cur.line, ch: cur.ch + text.length } : { line: cur.line + parts.length - 1, ch: parts[parts.length - 1].length };
      this.render();
    } else {
      this.vim.feed('"+p');
    }
    return true;
  }

  private applyVimrc(src: string) {
    for (const raw of src.split("\n")) {
      const line = raw.trim();
      if (!line || line.startsWith('"')) continue;
      try {
        this.vim.ex(line);
      } catch {
        /* a bad line in the vimrc should not stop the editor */
      }
    }
  }

  // ------------------------------------------------------------------ drawing

  private toOffset(p: Pos): number {
    const d = this.view.state.doc;
    const line = d.line(Math.max(1, Math.min(d.lines, p.line + 1)));
    return line.from + Math.max(0, Math.min(line.length, p.ch));
  }
  toPos(off: number): Pos {
    const l = this.view.state.doc.lineAt(off);
    return { line: l.number - 1, ch: off - l.from };
  }

  private lastHead = -1;
  private lastDocLen = -1;
  render(scroll: "nearest" | "center" | "none" = "nearest") {
    if (this.composition) return; // drawing would end it; its end draws
    const v = this.vim;
    const head = this.toOffset(v.cursor);
    this.applying = true;
    const effects: StateEffect<unknown>[] = [];
    // scroll only when the cursor or the text moved; otherwise a wheel scroll would snap back
    const moved = head !== this.lastHead || this.view.state.doc.length !== this.lastDocLen;
    if (scroll === "center" || (scroll === "nearest" && moved)) {
      effects.push(EditorView.scrollIntoView(head, { y: scroll, yMargin: scroll === "center" ? 40 : this.scrolloffPx() }));
      this.jumpAt = performance.now();
    }
    this.lastHead = head;
    this.lastDocLen = this.view.state.doc.length;
    if (v.cursor.line !== this.numberedLine) {
      this.numberedLine = v.cursor.line;
      effects.push(cursorLine.of(v.cursor.line));
    }
    this.view.dispatch({ selection: { anchor: head }, effects });
    this.applying = false;
    this.decorate();
    this.cb.onState();
    if (cmpPos(v.cursor, this.lastCursor) !== 0) {
      this.lastCursor = { ...v.cursor };
      this.cb.onCursor();
    }
  }

  decorate() {
    if (this.composition) return;
    const v = this.vim;
    const d = this.view.state.doc;
    const ranges: { from: number; to: number; deco: Decoration }[] = [];
    const add = (from: number, to: number, deco: Decoration) => ranges.push({ from, to, deco });

    // line classes: cursor line, diagnostics, flash
    const curLine = d.line(v.cursor.line + 1);
    add(curLine.from, curLine.from, Decoration.line({ class: "cm-vim-curline" }));
    for (const g of this.diagnostics) {
      if (g.line < 0 || g.line >= d.lines) continue;
      const l = d.line(g.line + 1);
      add(l.from, l.from, Decoration.line({ class: g.kind === "error" ? "cm-diag-error" : "cm-diag-warning", attributes: { title: g.text } }));
    }
    for (const c of this.comments) {
      for (let n = c.from; n <= c.to && n < d.lines; n++) {
        if (n < 0) continue;
        const l = d.line(n + 1);
        add(l.from, l.from, Decoration.line({ class: "cm-comment" + (c.active ? " active" : "") + (this.showCommentBg ? " bg" : "") }));
      }
    }
    if (this.flash && this.flash.until > Date.now() && this.flash.line < d.lines) {
      const l = d.line(this.flash.line + 1);
      add(l.from, l.from, Decoration.line({ class: "cm-sync-flash" }));
    }

    // visual selection
    if (v.mode.startsWith("visual")) {
      const r = v.visualRange();
      if (v.mode === "visual-block" && r.block) {
        for (let n = r.from.line; n <= r.to.line; n++) {
          const l = d.line(n + 1);
          const a = Math.min(l.length, r.block.left);
          const b = Math.min(l.length, r.block.right);
          if (b > a) add(l.from + a, l.from + b, Decoration.mark({ class: "cm-vim-visual" }));
        }
      } else if (r.linewise) {
        for (let n = r.from.line; n <= r.to.line; n++) {
          const l = d.line(n + 1);
          add(l.from, l.from, Decoration.line({ class: "cm-vim-visual-line" }));
        }
      } else {
        const a = this.toOffset(r.from);
        const b = Math.min(d.length, this.toOffset(r.to));
        if (b > a) add(a, b, Decoration.mark({ class: "cm-vim-visual" }));
      }
    }

    // search highlight in the viewport
    if (v.hlsearch && v.lastSearch && v.lastSearch.pattern) {
      const re = v.regex(v.lastSearch.pattern);
      if (re) {
        for (const { from, to } of this.view.visibleRanges) {
          const a = d.lineAt(from).number;
          const b = d.lineAt(to).number;
          for (let n = a; n <= b; n++) {
            const l = d.line(n);
            re.lastIndex = 0;
            let m: RegExpExecArray | null;
            let guard = 0;
            while ((m = re.exec(l.text)) && guard++ < 500) {
              if (m[0].length) add(l.from + m.index, l.from + m.index + m[0].length, Decoration.mark({ class: "cm-vim-search" }));
              else re.lastIndex++;
            }
          }
        }
      }
    }

    // labels (easymotion) and dimming
    if (this.labels.length) {
      if (this.dim) {
        for (let n = this.dim.from; n <= this.dim.to && n < d.lines; n++) {
          const l = d.line(n + 1);
          add(l.from, l.from, Decoration.line({ class: "cm-vim-dim" }));
        }
      }
      for (const lb of this.labels) {
        const l = d.line(Math.min(d.lines, lb.pos.line + 1));
        const at = l.from + Math.min(l.length, lb.pos.ch);
        add(at, at, Decoration.widget({ widget: new LabelWidget(lb.label), side: -1 }));
        // the character jumped to stands out under its label
        if (at < l.to) add(at, at + 1, Decoration.mark({ class: "cm-vim-label-target" }));
      }
    }

    // the cursor
    const insertish = v.mode === "insert" || v.mode === "replace" || !!v.cmdline;
    const cl = d.line(v.cursor.line + 1);
    const at = cl.from + Math.min(cl.length, v.cursor.ch);
    if (!this.labels.length) {
      const cls = v.cmdline ? "cm-vim-cursor-hidden" : v.mode === "insert" ? "cm-vim-cursor cm-vim-bar" : v.mode === "replace" ? "cm-vim-cursor cm-vim-under" : v.mode === "operator-pending" || v.showcmd ? "cm-vim-cursor cm-vim-half" : "cm-vim-cursor";
      if (at < cl.to) add(at, at + 1, Decoration.mark({ class: cls }));
      else if (!insertish || v.mode === "insert") add(at, at, Decoration.widget({ widget: new EolCursorWidget(), side: 1 }));
    }

    const set = Decoration.set(
      ranges.map((r) => (r.to > r.from ? r.deco.range(r.from, r.to) : r.deco.range(r.from))),
      true,
    );
    this.applying = true;
    this.view.dispatch({ effects: setDecos.of(set) });
    this.applying = false;
  }
}

/** The run of characters of one class around column `ch` (inclusive bounds), as vim's iw sees it. */
export function wordAt(line: string, ch: number, cls: (c: string) => number): { from: number; to: number } {
  if (!line.length) return { from: 0, to: 0 };
  const at = Math.min(ch, line.length - 1);
  const k = cls(line[at]);
  let from = at, to = at;
  while (from > 0 && cls(line[from - 1]) === k) from--;
  while (to < line.length - 1 && cls(line[to + 1]) === k) to++;
  return { from, to };
}
