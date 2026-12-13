/** 0-based line and UTF-16 column. */
export interface Pos {
  line: number;
  ch: number;
}

export type Mode = "normal" | "insert" | "replace" | "visual" | "visual-line" | "visual-block" | "cmdline" | "operator-pending";

/**
 * What the engine needs from whatever holds the text: CodeMirror in the app, an array of
 * lines in tests. Everything beyond the first three methods is optional.
 */
export interface VimHost {
  lineCount(): number;
  getLine(n: number): string;
  /** Replaces [from, to) with text; `to` defaults to `from` (an insert). */
  replaceRange(text: string, from: Pos, to?: Pos): void;

  /** Starts a new undo step. Edits until the next checkpoint undo together. */
  checkpoint?(): void;
  /** Undoes one step; returns the first changed line, or null when there is nothing to undo. */
  undo?(): number | null;
  redo?(): number | null;

  clipboardRead?(): string;
  clipboardWrite?(text: string): void;

  /** First and last visible lines, for H/M/L and scrolling. */
  visibleLines?(): { top: number; bottom: number };
  scrollTo?(line: number, where: "top" | "center" | "bottom"): void;

  /** Ex commands the engine does not handle itself (:w, :q, :e, app commands). */
  exCommand?(cmd: string, args: string, bang: boolean): boolean;
  /** `:set name` / `:set noname` for options the app owns (autosave). True when handled. */
  option?(name: string, on: boolean): boolean;
  /** Messages for the status line. */
  message?(text: string, kind?: "info" | "error"): void;

  /** Moves one screen (wrapped) line for gj/gk, keeping the screen column; null at the edge. */
  moveDisplayLine?(p: Pos, dir: 1 | -1): Pos | null;
  /** Start or end of the screen line that holds p, for g0 and g$. */
  displayLineEdge?(p: Pos, end: boolean): Pos;

  /** Jump-label UI for easymotion and sneak labels. */
  showLabels?(labels: { pos: Pos; label: string }[], dim: { from: number; to: number } | null): void;
  clearLabels?(): void;
}

export interface Register {
  text: string;
  linewise: boolean;
  blockwise?: boolean;
}

export interface Options {
  tabstop: number;
  shiftwidth: number;
  expandtab: boolean;
  autoindent: boolean;
  ignorecase: boolean;
  smartcase: boolean;
  wrapscan: boolean;
  textwidth: number;
  /** Characters of the 'iskeyword' class beyond letters, digits and _ */
  iskeyword: string;
  leader: string;
  /** Use the system clipboard for the unnamed register (clipboard=unnamed). */
  clipboard: boolean;
}

export const DEFAULT_OPTIONS: Options = {
  tabstop: 8,
  shiftwidth: 8,
  expandtab: false,
  autoindent: true,
  ignorecase: false,
  smartcase: false,
  wrapscan: true,
  textwidth: 0,
  iskeyword: "",
  leader: "\\",
  clipboard: false,
};

export const cmpPos = (a: Pos, b: Pos) => (a.line - b.line) || (a.ch - b.ch);
export const minPos = (a: Pos, b: Pos) => (cmpPos(a, b) <= 0 ? a : b);
export const maxPos = (a: Pos, b: Pos) => (cmpPos(a, b) <= 0 ? b : a);
export const pos = (line: number, ch: number): Pos => ({ line, ch });
