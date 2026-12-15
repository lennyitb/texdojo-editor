// window.texdojo inside the native macOS app. Calls keep the names and shapes of the Electron
// preload (src/main/preload.ts); behind them is a WKScriptMessageHandlerWithReply instead of
// ipcRenderer. Swift answers with JSON text, and its errors reject the promise. The other way,
// Swift calls texdojo._emit(channel, payload).

import type { Bridge } from "../shared/types.js";

/**
 * The bridge methods the native app answers so far. mac/Sources/Bridge.swift has the same list
 * (test/native-bridge.test.ts holds them together).
 */
export const NATIVE_METHODS = ["connection", "listDocuments", "open", "pull", "save"] as const;
export type NativeBridge = Pick<Bridge, (typeof NATIVE_METHODS)[number]>;

/** What native sends the page. */
export interface NativeEvents {
  /** A command id from commands.ts, from a menu, the toolbar or a tab. */
  command: { id: string; args?: string };
  /** Open this document in the window. */
  "open-document": { id: string };
  /** Show this file of the open document. */
  "open-file": { path: string };
  "close-file": { path: string };
  /** The web view is first responder: put the caret in the editor too. */
  focus: null;
  /** The system clipboard's text, sent whenever it may have changed (vim reads it synchronously). */
  clipboard: { text: string };
}

/** What the page tells native, one way, for the chrome around the web view. */
export type PageMessage =
  | { type: "ready" }
  | { type: "state"; state: PageState }
  | { type: "message"; text: string; kind: "info" | "error" }
  | { type: "clipboard"; text: string }
  /** A command the page does not run itself (documents, home, theme…). */
  | { type: "command"; id: string; args: string };

/** Everything the native tab bar, status bar and title show. */
export interface PageState {
  doc: { id: string; slug: string; title: string } | null;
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
  saving: boolean;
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

export function on<K extends keyof NativeEvents>(channel: K, fn: (payload: NativeEvents[K]) => void) {
  (listeners.get(channel) ?? listeners.set(channel, new Set()).get(channel)!).add(fn as Listener);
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
