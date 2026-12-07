// The source pane: CodeMirror 6 as the text surface, our VimEngine for every key.
//
// CodeMirror draws text, syntax colours and scrolling. The engine owns the cursor, modes,
// registers and undo: undo groups are built from CodeMirror ChangeSets between the engine's
// checkpoints, so CodeMirror's own history is not used.

import { ChangeSet, EditorState, StateEffect, StateField, Text, type Extension } from "@codemirror/state";
import { Decoration, EditorView, GutterMarker, WidgetType, drawSelection, gutter, type DecorationSet, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { StreamLanguage, syntaxHighlighting, HighlightStyle, bracketMatching } from "@codemirror/language";
import { stex } from "@codemirror/legacy-modes/mode/stex";
import { tags as t } from "@lezer/highlight";
import { VimEngine } from "../vim/engine.js";
import { keyFromEvent } from "../vim/keys.js";
import { installPlugins } from "../vim/plugins/index.js";
import { cmpPos, type Pos, type VimHost } from "../vim/types.js";

export interface EditorCallbacks {
  /** :w and friends. Return true when handled. */
  exCommand(cmd: string, args: string, bang: boolean): boolean;
  message(text: string, kind: "info" | "error"): void;
  onState(): void;
  onChange(): void;
  /** Cursor moved (for forward sync and latching). */
  onCursor(): void;
  clipboardRead(): string;
  clipboardWrite(text: string): void;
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

class LabelWidget extends WidgetType {
  constructor(readonly label: string) {
    super();
  }
  override eq(o: LabelWidget) {
    return o.label === this.label;
  }
  toDOM() {
    const s = document.createElement("span");
    s.className = "cm-vim-label";
    s.textContent = this.label;
    return s;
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

export class SourceEditor implements VimHost {
  readonly view: EditorView;
  readonly vim: VimEngine;
  private group: { changes: ChangeSet; before: Text; meta: number } | null = null;
  private undoStack: { changes: ChangeSet; before: Text }[] = [];
  private redoStack: { changes: ChangeSet; before: Text }[] = [];
  private labels: { pos: Pos; label: string }[] = [];
  private dim: { from: number; to: number } | null = null;
  private applying = false;
  private lastCursor: Pos = { line: 0, ch: 0 };
  private numberedLine = -1;
  /** Error and warning lines from the last build, 0-based, for the gutter marks. */
  diagnostics: { line: number; kind: "error" | "warning"; text: string }[] = [];
  flash: { line: number; until: number } | null = null;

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
          EditorState.tabSize.of(8),
          EditorView.editable.of(true),
          EditorView.contentAttributes.of({ spellcheck: "false", autocorrect: "off", autocapitalize: "off" }),
          EditorView.domEventHandlers({
            keydown: (e) => self.onKey(e),
            paste: (e) => self.onPaste(e),
            mousedown: (e, view) => {
              const p = view.posAtCoords({ x: e.clientX, y: e.clientY });
              if (p == null) return false;
              self.vim.cursor = self.toPos(p);
              if (self.vim.mode.startsWith("visual")) self.vim.feed("<Esc>");
              self.vim.curswant = self.vim.cursor.ch;
              self.render();
              view.focus();
              e.preventDefault();
              return true;
            },
            beforeinput: (e) => {
              e.preventDefault();
              return true;
            },
          }),
          ViewPlugin.fromClass(
            class {
              update(u: ViewUpdate) {
                if (u.viewportChanged && !self.applying) queueMicrotask(() => self.decorate());
              }
            },
          ),
        ],
      }),
    });
    this.vim = new VimEngine(this, { leader: " ", shiftwidth: 2, expandtab: true, tabstop: 8 });
    installPlugins(this.vim);
    this.vim.events.onChange = () => this.render();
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
    this.closeGroup();
    const g = this.undoStack.pop();
    if (!g) return null;
    const inv = g.changes.invert(g.before);
    const line = this.firstChangedLine(inv);
    this.applying = true;
    this.view.dispatch({ changes: inv });
    this.applying = false;
    this.redoStack.push(g);
    this.cb.onChange();
    return line;
  }
  redo(): number | null {
    this.closeGroup();
    const g = this.redoStack.pop();
    if (!g) return null;
    const line = this.firstChangedLine(g.changes);
    this.applying = true;
    this.view.dispatch({ changes: g.changes });
    this.applying = false;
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
    const top = v.lineBlockAtHeight(Math.max(0, v.scrollDOM.scrollTop - v.documentTop + v.scrollDOM.getBoundingClientRect().top));
    const bottom = v.lineBlockAtHeight(v.scrollDOM.scrollTop + v.scrollDOM.clientHeight - v.documentPadding.top - 2);
    const d = v.state.doc;
    return { top: d.lineAt(top.from).number - 1, bottom: d.lineAt(bottom.from).number - 1 };
  }
  scrollTo(line: number, where: "top" | "center" | "bottom") {
    const pos = this.view.state.doc.line(Math.min(this.lineCount(), line + 1)).from;
    this.view.dispatch({ effects: EditorView.scrollIntoView(pos, { y: where === "top" ? "start" : where === "bottom" ? "end" : "center" }) });
  }
  exCommand(cmd: string, args: string, bang: boolean) {
    return this.cb.exCommand(cmd, args, bang);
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
    this.vim.startChange();
    this.replaceRange(text, { line: 0, ch: 0 }, { line: this.lineCount() - 1, ch: this.getLine(this.lineCount() - 1).length });
    this.vim.endChange();
    this.vim.cursor = this.vim.doc.clip(this.vim.cursor);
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
    this.render("center");
    if (flash) setTimeout(() => this.decorate(), 950);
  }

  // ------------------------------------------------------------------ input

  private mapTimer: ReturnType<typeof setTimeout> | null = null;

  private onKey(e: KeyboardEvent): boolean {
    if (e.isComposing) return false;
    if (e.metaKey) return false; // app shortcuts
    const k = keyFromEvent(e);
    if (!k) return false;
    e.preventDefault();
    e.stopPropagation();
    if (this.mapTimer) clearTimeout(this.mapTimer);
    this.vim.handleKey(k);
    if (this.vim.hasPendingMapping) this.mapTimer = setTimeout(() => this.vim.flushMapping(), 1000);
    return true;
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

  render(scroll: "nearest" | "center" = "nearest") {
    const v = this.vim;
    const head = this.toOffset(v.cursor);
    this.applying = true;
    const effects: StateEffect<unknown>[] = [EditorView.scrollIntoView(head, { y: scroll, yMargin: 40 })];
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
        const end = Math.min(l.to, at + lb.label.length);
        add(at, end, Decoration.replace({ widget: new LabelWidget(lb.label) }));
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
