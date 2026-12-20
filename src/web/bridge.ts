// window.texdojo inside the native macOS app. Calls keep the names and shapes of the Electron
// preload (src/main/preload.ts); behind them is a WKScriptMessageHandlerWithReply instead of
// ipcRenderer. Swift answers with JSON text, and its errors reject the promise. The other way,
// Swift calls texdojo._emit(channel, payload).

import type { BoardView, SnippetAction, SourceSelection } from "../renderer/pdf.js";
import type { Thread } from "../renderer/comments.js";
import type { Diagnostic } from "../renderer/log.js";
import type { OutlineEntry } from "../renderer/outline.js";
import type { LiveFigure } from "../renderer/snippets.js";
import type { Bridge, SnippetBuild, SnippetInfo } from "../shared/types.js";
import type { VimEngine } from "../vim/engine.js";
import type { Registers } from "./registers.js";
import type { SpellView } from "../renderer/spell.js";

/**
 * The bridge methods the native app answers so far. mac/Sources/Bridge.swift has the same list
 * (test/native-bridge.test.ts holds them together).
 */
export const NATIVE_METHODS = ["connection", "listDocuments", "open", "pull", "save", "boards", "newBoard", "deleteBoard", "promote", "unwrap", "appendToDocument", "exportSnippet", "fileOps", "fileChanges", "spellCheck", "spellSuggest", "spellAsk", "spellWord", "spellMenu"] as const;
export type NativeBridge = Pick<Bridge, (typeof NATIVE_METHODS)[number]>;

/** What native sends the page. */
export interface NativeEvents {
  /**
   * A command id from commands.ts, from a menu, the toolbar, the palette or a tab. `pdfPage` is
   * the page in view when the PDF has the keys: snippet commands then work on that page's snippet.
   */
  command: { id: string; args?: string; bang?: boolean; pdfPage?: number };
  prefs: PagePrefs;
  /** Save what is unsaved now, if autosave is on: the keys or the window went elsewhere. */
  flush: null;
  /** What the build in the PDF pane made of each snippet, or null for any other PDF. */
  snippets: { build: SnippetBuild | null };
  /** A button over a board page or on its bar. */
  "snippet-action": { action: SnippetAction; snippet: SnippetInfo | null; arg?: string };
  /** Opens vim's command line with text in it; `replace` takes the place of what is typed there. */
  ex: { text: string; replace?: boolean };
  comment: CommentAction;
  /** Whether the comments pane is open: commented lines get a tint then. */
  "comments-shown": { on: boolean };
  /** Adds a specimen to the class's list in texdojo.toml. */
  "add-specimen": { name: string; have: string[] };
  /** Open this document in the window. */
  "open-document": { id: string };
  /** Show this file of the open document. */
  "open-file": { path: string };
  "close-file": { path: string };
  /** The web view is first responder: put the caret in the editor too. */
  focus: null;
  /** The system clipboard's text, sent whenever it may have changed (vim reads it synchronously). */
  clipboard: { text: string };
  /** Main moved on the server (another Claude, an MCP edit, the CLI). */
  "remote-head": { commit: string; who: string | null };
  /** The latest build's TeX log: its problems go back to native and onto the lines. */
  "build-log": { log: string };
  /** Put the cursor there (1-based line, 0-based column or null), opening the file. */
  goto: { file: string; line: number; col: number | null };
  /** Select this range in visual mode (the editor takes focus: native gives it). */
  "select-source": SourceSelection;
  /** A selection just made in the PDF: show it in visual mode, keys staying in the PDF. */
  "mirror-source": SourceSelection;
  /** The PDF's selection sent with mirror-source is gone: drop it here too, if untouched. */
  "selection-cleared": null;
  /** The PDF was scrolled while latched: show this line, if the file is on screen. */
  "latch-scroll": { file: string; line: number };
  /** Registers written in the chat box. */
  registers: { registers: Registers };
  /** The native find and replace panel (after a "find" message): what was typed or pressed there. */
  find: FindOp;
}

/** What the native find panel does to the search that "/" began. */
export type FindOp =
  | { op: "query"; query: string; matchCase: boolean; regex: boolean }
  | { op: "step"; next: boolean }
  | { op: "replace"; with: string }
  | { op: "replace-all"; with: string }
  /** Up or down through the search history: the page answers with the query it lands on. */
  | { op: "history"; up: boolean }
  /** Enter (commit, like /pat<CR>) or Esc (cancel: the cursor goes back). */
  | { op: "close"; commit: boolean };

/** The settings the editor page follows. */
export interface PagePrefs {
  vimrc: string;
  labelKeys: string;
  displayJk: boolean;
  /** Screen lines kept between the cursor and the edges of the view (vim's scrolloff). */
  scrolloff: number;
  autosave: boolean;
  /** Spell checking reads % comments too. */
  spellComments: boolean;
}

/** Where a comment goes: 1-based lines, both included, and what they say. */
export interface CommentAnchor {
  file: string;
  from: number;
  to: number;
  quote: string;
}

/** What was done in the native comments pane. */
export type CommentAction =
  | { action: "add"; at: CommentAnchor; text: string }
  | { action: "reply"; id: string; text: string }
  | { action: "resolve" | "reopen" | "delete" | "show"; id: string };

/** What native sends the chat box (chat-entry.ts). */
export interface ChatEvents {
  focus: null;
  clipboard: { text: string };
  registers: { registers: Registers };
  prefs: PagePrefs;
  /** Sends what is in the box (the Send button). */
  submit: null;
  "normal-mode": null;
  "chat-box": { disabled: boolean; placeholder: string; live: boolean };
  /** Puts text in the box, with the caret at its end in insert mode. */
  "set-text": { text: string };
}

/** What the chat box tells native. */
export type ChatMessage =
  | { type: "ready" }
  | { type: "chat-state"; state: ChatState }
  | { type: "send"; text: string }
  | { type: "interrupt" }
  | { type: "message"; text: string; kind: "info" | "error" }
  | { type: "clipboard"; text: string }
  | { type: "registers"; registers: Registers }
  | { type: "command"; id: string; args: string };

export interface ChatState {
  mode: string;
  showcmd: string;
  cmdline: string;
  leader: string | null;
  empty: boolean;
  /** The text's height in points, which the native frame follows. */
  height: number;
}

/** What native sends the PDF page (pdf-entry.ts). */
export interface PdfEvents {
  /** Show the build at texdojo://app/<base>/: pdf, synctex, sources and snippets. */
  "show-build": {
    base: string;
    synctex: boolean;
    snippets: boolean;
    /** The file its snippets are in. */
    main: string;
    /** Set for a snippet board's build. */
    board?: BoardView;
    /** "doc", a board or a figure: each view keeps its own reading position. */
    view: string;
  };
  "show-page": { page: number };
  clear: null;
  /** The source file on screen, which scroll latching follows. */
  "latch-file": { path: string | null };
  /** A file's text as it is in the editor now. */
  source: { path: string; text: string };
  /** Forward search: highlight the word at this place in the source. */
  "forward-sync": { file: string; line: number; col: number; quiet?: boolean };
  /** The source was scrolled: show the same place (a fractional line). */
  follow: { file: string; line: number };
  /** A command id from commands.ts, or a pane action from layout.ts (zoom-in, zoom-fit…). */
  command: { id: string };
  latch: { on: boolean };
  /** Claude started a build: following picks up again after your own scrolling. */
  "claude-build": null;
  /** The page Claude looked at; `go` scrolls there too. */
  "claude-page": { page: number; label: string; go: boolean };
  focus: null;
}

/** What the PDF page tells native. */
export type PdfMessage =
  | { type: "ready" }
  | { type: "pdf-state"; state: PdfState }
  | { type: "message"; text: string; kind: "info" | "error" }
  | { type: "clipboard"; text: string }
  | { type: "command"; id: string; args: string }
  | { type: "goto"; file: string; line: number; col: number | null; approximate: boolean }
  /** focus false: just selected, the keys stay in the PDF; true: clicked, the editor takes them. */
  | { type: "select-source"; selection: SourceSelection; focus: boolean }
  | { type: "selection-cleared" }
  | { type: "latch-scroll"; file: string; line: number }
  | { type: "menu"; text: string }
  /** Ask Claude About This: the selection quoted, with its place in the source. */
  | { type: "ask"; text: string }
  | { type: "snippet-action"; action: SnippetAction; snippet: SnippetInfo | null; arg?: string };

export interface PdfState {
  page: number;
  pages: number;
  scale: number;
  fit: boolean;
  /** ␣ is pending: the native overlay may show. */
  leader: boolean;
}

/** What the page tells native, one way, for the chrome around the web view. */
export type PageMessage =
  | { type: "ready" }
  | { type: "state"; state: PageState }
  | { type: "message"; text: string; kind: "info" | "error" }
  | { type: "clipboard"; text: string }
  /** A command the page does not run itself (documents, home, theme…). */
  | { type: "command"; id: string; args: string }
  /** The files now match the server's newest commit: its build may be newer too. */
  | { type: "pulled" }
  /** The open file's text, after a pause in typing (the PDF page matches words against it). */
  | { type: "source"; path: string; text: string }
  /** ␣j: show this place in the PDF. */
  /** quiet: a search step; only when the PDF is already showing, and no message when it has no PDF */
  | { type: "forward-sync"; file: string; line: number; col: number; quiet?: boolean }
  | { type: "source-scroll"; file: string; line: number }
  | { type: "problems"; problems: Diagnostic[] }
  | { type: "registers"; registers: Registers }
  /** A prompt the page wrote for Claude (:Resolve), sent as it is. */
  | { type: "prompt"; text: string }
  /** A save made this commit. */
  | { type: "saved"; commit: string }
  | { type: "outline"; entries: OutlineEntry[]; binary: string[] }
  | { type: "comments"; threads: Thread[]; active: string | null }
  /** ␣m with no text: the native pane writes the comment. */
  | { type: "compose"; at: CommentAnchor }
  /** The snippet board on screen, or null in any other file. */
  | { type: "board"; board: BoardView | null }
  /** Edit in place began on a figure (null: it ended). */
  | { type: "live"; live: LiveFigure | null }
  | { type: "show-page"; page: number }
  /** Puts this page of the PDF on the clipboard as an image. */
  | { type: "copy-page"; page: number }
  /** "/", "?" or ⌘F: show the find and replace panel; its options start as the search has them. */
  | { type: "find"; forward: boolean; matchCase: boolean; regex: boolean }
  /** Where the search is: "3 of 12", "No results" or "", red when nothing matches; `query` replaces what is typed. */
  | { type: "find-state"; count: string; bad: boolean; query?: string };

/** vim's : line with what can follow, which the native palette shows. */
export interface ExLine {
  text: string;
  items: { text: string; detail: string; recent: boolean }[];
  /** The completion Tab has reached, or -1. */
  selected: number;
}

/** Everything the native tab bar, status bar and title show. */
export interface PageState {
  doc: { id: string; slug: string; title: string; main: string; kind: string } | null;
  commit: string;
  tabs: { path: string; dirty: boolean }[];
  current: string | null;
  /** The document's text files, for the native file list. */
  files: string[];
  mode: string;
  line: number;
  col: number;
  showcmd: string;
  cmdline: string;
  ex: ExLine | null;
  /** What was typed after a pending ␣ ("" right after it), or null: the native overlay shows it. */
  leader: string | null;
  visual: boolean;
  /** The lines selected in visual mode, which the next message to Claude takes along. */
  selection: { file: string; from: number; to: number; approximate?: boolean } | null;
  saving: boolean;
  /** Why edits are still here, when that is news: no autosave, a failed save, conflict markers. */
  unsaved: string;
  /** Something is not on the server yet, the comments included. */
  dirty: boolean;
  /** Spell mode's panel over the preview; null when spell mode is off. */
  spell: SpellView | null;
  /** When the owner last changed text here (ms since 1970, 0 never): Claude's draft shows after that. */
  editedAt: number;
}

/** A vim mode as the status line names it. */
export function modeName(v: VimEngine): string {
  if (v.mode === "visual-line") return "V-LINE";
  if (v.mode === "visual-block") return "V-BLOCK";
  return v.mode === "operator-pending" ? "NORMAL" : v.mode.toUpperCase();
}

interface Handler {
  postMessage(m: unknown): Promise<unknown>;
}
interface NativeWindow {
  webkit?: { messageHandlers?: Record<string, Handler | undefined> };
}

/** Calls native by method name; `post` is the message handler, injectable for tests. */
export function makeBridge(post: (m: { method: string; args: unknown[] }) => Promise<unknown>): NativeBridge {
  const call =
    (method: string) =>
    async (...args: unknown[]) => {
      const r = await post({ method, args });
      return typeof r === "string" ? JSON.parse(r) : undefined;
    };
  return Object.fromEntries(NATIVE_METHODS.map((m) => [m, call(m)])) as unknown as NativeBridge;
}

type Listener = (payload: never) => void;
const listeners = new Map<string, Set<Listener>>();

export const on = <K extends keyof NativeEvents>(channel: K, fn: (payload: NativeEvents[K]) => void) => listen(channel, fn as Listener);
export const onPdf = <K extends keyof PdfEvents>(channel: K, fn: (payload: PdfEvents[K]) => void) => listen(channel, fn as Listener);

export const onChat = <K extends keyof ChatEvents>(channel: K, fn: (payload: ChatEvents[K]) => void) => listen(channel, fn as Listener);

function listen(channel: string, fn: Listener) {
  (listeners.get(channel) ?? listeners.set(channel, new Set()).get(channel)!).add(fn);
}

function emit(channel: string, payload: unknown) {
  for (const fn of listeners.get(channel) ?? []) fn(payload as never);
}

/** Puts window.texdojo in place and returns the calls and the one-way channel to native. */
export function installBridge(): { td: NativeBridge; tell: (m: PageMessage) => void } {
  const handlers = (window as NativeWindow).webkit?.messageHandlers;
  const calls = handlers?.texdojo;
  const page = handlers?.texdojoPage;
  if (!calls || !page) throw new Error("This page runs inside the native TeX dojo app");
  const td = makeBridge((m) => calls.postMessage(m));
  (window as unknown as { texdojo: unknown }).texdojo = { ...td, _emit: emit };
  return { td, tell: (m) => void page.postMessage(m) };
}

/** The PDF page and the chat box only listen and tell; they have no calls. */
export const installPdfBridge = installPage<PdfMessage>;
export const installChatBridge = installPage<ChatMessage>;

function installPage<M>(): (m: M) => void {
  const page = (window as NativeWindow).webkit?.messageHandlers?.texdojoPage;
  if (!page) throw new Error("This page runs inside the native TeX dojo app");
  (window as unknown as { texdojo: unknown }).texdojo = { _emit: emit };
  return (m) => void page.postMessage(m);
}

/** The app's appearance, which native sets, decides between the two themes. */
export function followSystemTheme() {
  const dark = window.matchMedia("(prefers-color-scheme: dark)");
  const apply = () => (document.body.dataset.theme = dark.matches ? "terminal" : "paper");
  dark.addEventListener("change", apply);
  apply();
}
