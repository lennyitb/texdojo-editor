// The native macOS app's editor page: the source editor and its vim engine, nothing else.
// Tabs, the status line, the document list and menus are native (mac/Sources); this page
// keeps the open files, saves them over the bridge and reports what the chrome shows.
// The Electron app does not load this file; opening, saving and reloading follow app.ts.

import { SourceEditor } from "../renderer/editor.js";
import { relPath } from "../renderer/log.js";
import { byEx, byId, COMMANDS } from "../shared/commands.js";
import { firstConflict, merge3 } from "../shared/merge.js";
import type { DocumentInfo, OpenedDocument } from "../shared/types.js";
import type { VimEngine } from "../vim/engine.js";
import { installBridge, on, type PageState } from "./bridge.js";

const { td, tell } = installBridge();

interface OpenFile {
  path: string;
  /** The text the server has. */
  saved: string;
  editor: SourceEditor;
  el: HTMLDivElement;
  dirty: boolean;
}

const host = document.getElementById("editors")!;
const files = new Map<string, OpenFile>();
/** One set of registers for every file, so a yank pastes across tabs. */
const registers: VimEngine["registers"] = new Map();
let doc: DocumentInfo | null = null;
let commit = "";
let texts: Record<string, string> = {};
let current: OpenFile | null = null;
let clipboard = "";
let savesRunning = 0;
/** Saves and reloads run one at a time. */
let queue: Promise<unknown> = Promise.resolve();

const message = (text: string, kind: "info" | "error" = "info") => tell({ type: "message", text, kind });
const errorText = (e: unknown) => String((e as Error)?.message ?? e);
const isDirty = (f: OpenFile) => f.editor.text !== f.saved;

// ------------------------------------------------------------------ what native shows

let stateQueued = false;
/** Reports the state once per frame at most: a key can change it several times. */
function report() {
  if (stateQueued) return;
  stateQueued = true;
  // not requestAnimationFrame: it stops while the window is covered
  setTimeout(() => {
    stateQueued = false;
    tell({ type: "state", state: pageState() });
  }, 0);
}

function modeName(v: VimEngine): string {
  if (v.mode === "visual-line") return "V-LINE";
  if (v.mode === "visual-block") return "V-BLOCK";
  return v.mode === "operator-pending" ? "NORMAL" : v.mode.toUpperCase();
}

function pageState(): PageState {
  const v = current?.editor.vim;
  return {
    doc: doc && { id: doc.id, slug: doc.slug, title: doc.title },
    commit,
    tabs: [...files.values()].map((f) => ({ path: f.path, dirty: f.dirty })),
    current: current?.path ?? null,
    files: Object.keys(texts).filter((p) => !p.startsWith(".texdojo/")).sort(),
    mode: v ? modeName(v) : "",
    line: v ? v.cursor.line + 1 : 0,
    col: v ? v.cursor.ch + 1 : 0,
    showcmd: v?.showcmd ?? "",
    cmdline: v?.cmdline ? v.cmdline.prefix + v.cmdline.text : "",
    saving: savesRunning > 0,
  };
}

// ------------------------------------------------------------------ documents and files

async function openDocument(id: string) {
  message("Opening…");
  let o: OpenedDocument;
  try {
    o = await td.open(id);
  } catch (e) {
    return message(`Could not open it: ${errorText(e)}`, "error");
  }
  for (const f of files.values()) drop(f);
  files.clear();
  current = null;
  take(o);
  const main = texts[o.doc.main] !== undefined ? o.doc.main : (Object.keys(texts).find((p) => p.endsWith(".tex")) ?? Object.keys(texts).find((p) => !p.startsWith(".texdojo/")));
  if (main) openFile(main);
  message(`${o.doc.title} at ${commit.slice(0, 7)}`);
  report();
}

function take(o: OpenedDocument) {
  doc = o.doc;
  commit = o.commit;
  texts = o.text;
}

function drop(f: OpenFile) {
  f.editor.view.destroy();
  f.el.remove();
}

function openFile(name: string) {
  const path = relPath(name);
  let f = files.get(path);
  if (!f) {
    const text = texts[path];
    if (text === undefined) return message(`${path} is not a text file of this document`, "error");
    f = makeFile(path, text);
    files.set(path, f);
  }
  if (current && current !== f) current.el.hidden = true;
  f.el.hidden = false;
  current = f;
  f.editor.focus();
  f.editor.render("center");
  report();
}

function makeFile(path: string, text: string): OpenFile {
  const el = document.createElement("div");
  el.className = "ed";
  host.append(el);
  let f: OpenFile | null = null;
  const editor = new SourceEditor(el, {
    exCommand,
    message,
    onState: report,
    onCursor: report,
    onChange: () => {
      if (f) f.dirty = isDirty(f);
      report();
    },
    openSearch: (forward) => (current ? search(current.editor.vim, forward) : false),
    clipboardRead: () => clipboard,
    clipboardWrite: (t) => {
      clipboard = t;
      tell({ type: "clipboard", text: t });
    },
  });
  editor.vim.registers = registers;
  installKeys(editor.vim);
  editor.setText(text);
  // ⌘C and ⌘X with a vim selection: the page has no DOM selection of its own to copy
  for (const kind of ["copy", "cut"] as const)
    editor.view.contentDOM.addEventListener(kind, (e) => {
      if (!editor.vim.mode.startsWith("visual")) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      editor.vim.feed(kind === "copy" ? '"+y' : '"+d');
    }, true);
  f = { path, saved: text, editor, el, dirty: false };
  return f;
}

/** "/" and "?" on the status line; the search form comes with the native search panel. */
function search(v: VimEngine, forward: boolean): boolean {
  v.openCmdline(forward ? "/" : "?", (text) => {
    if (text) {
      v.lastSearch = { pattern: text, forward };
      v.searchHistory.push(text);
    } else if (v.lastSearch) v.lastSearch = { ...v.lastSearch, forward };
    else return;
    v.hlsearch = true;
    v.feed("n");
  });
  return true;
}

function closeFile(path: string, force = false) {
  const f = files.get(path);
  if (!f) return message("No file to close");
  if (!force && isDirty(f)) return message(`${path} has unsaved edits: :w saves them, :q! drops them`, "error");
  const list = [...files.keys()];
  const at = list.indexOf(path);
  drop(f);
  files.delete(path);
  if (current === f) {
    current = null;
    const next = list[at + 1] ?? list[at - 1];
    if (next) openFile(next);
  }
  report();
}

function stepTab(by: number, to?: number) {
  const list = [...files.keys()];
  if (!current || !list.length) return;
  const i = to !== undefined ? to - 1 : (((list.indexOf(current.path) + by) % list.length) + list.length) % list.length;
  if (list[i]) openFile(list[i]);
}

// ------------------------------------------------------------------ saving and reloading

function enqueue<T>(fn: () => Promise<T>): Promise<T> {
  const p = queue.then(fn, fn);
  queue = p.catch(() => {});
  return p;
}

/** Saves every changed file as one commit. False when something is still unsaved. */
const save = () => enqueue(saveNow);
const pull = (quiet = false) => enqueue(() => pullNow(quiet));

async function saveNow(): Promise<boolean> {
  if (!doc) return true;
  const id = doc.id;
  const dirty = [...files.values()].filter(isDirty);
  if (!dirty.length) {
    message("Nothing to save");
    return true;
  }
  const marked = dirty.find((f) => firstConflict(f.editor.text) >= 0);
  if (marked) {
    openFile(marked.path);
    marked.editor.goto(firstConflict(marked.editor.text), 0, true);
    message(`${marked.path} still has conflict markers from a reload: keep the lines you want, delete the markers, then save`, "error");
    return false;
  }
  const sent = Object.fromEntries(dirty.map((f) => [f.path, f.editor.text]));
  savesRunning++;
  message("Saving…");
  report();
  try {
    const r = await td.save(id, sent, [], `Edit ${Object.keys(sent).join(", ")}`);
    if (doc?.id !== id) return true;
    for (const f of dirty) {
      f.saved = texts[f.path] = sent[f.path];
      f.dirty = isDirty(f); // typed on while the save ran
    }
    commit = r.commit;
    message(r.committed ? `Saved ${dirty.length} file${dirty.length > 1 ? "s" : ""} as ${commit.slice(0, 7)}` : "Nothing to save");
    // the server merged this save with newer changes: bring them in
    if (r.merged) await pullNow(true);
    return ![...files.values()].some(isDirty);
  } catch (e) {
    const msg = errorText(e);
    if (/409|head|base|pull|clash/i.test(msg)) {
      await pullNow(true);
      message("The server has newer changes that clash with your edits: they are merged in; check them, then save again", "error");
    } else message(`Save failed: ${msg}`, "error");
    return false;
  } finally {
    savesRunning--;
    report();
  }
}

async function pullNow(quiet: boolean): Promise<void> {
  if (!doc) return;
  const id = doc.id;
  const was = commit;
  let o: OpenedDocument;
  try {
    o = await td.pull(id);
  } catch (e) {
    return message(`Reload failed: ${errorText(e)}`, "error");
  }
  if (doc?.id !== id) return;
  take(o);
  const conflicted: OpenFile[] = [];
  for (const f of files.values()) {
    const theirs = texts[f.path];
    if (theirs === undefined || theirs === f.saved) continue;
    const m = merge3(f.saved, f.editor.text, theirs);
    f.editor.replaceAll(m.text);
    f.saved = theirs; // unsaved edits now diff against the server's text
    f.dirty = isDirty(f);
    if (m.conflicts) conflicted.push(f);
  }
  report();
  if (conflicted.length) {
    openFile(conflicted[0].path);
    conflicted[0].editor.goto(firstConflict(conflicted[0].editor.text), 0, true);
    message(`Both sides changed the same lines in ${conflicted.map((f) => f.path).join(", ")}: both versions are kept between <<<<<<< and >>>>>>> markers`, "error");
  } else if (!quiet) message(commit === was ? `Up to date at ${commit.slice(0, 7)}` : `Reloaded ${commit.slice(0, 7)}`);
}

// ------------------------------------------------------------------ commands

/** The commands this page runs. Every other one goes to native, which says so if it has none. */
const RUN: Record<string, (args: string, bang: boolean) => void> = {
  "save-build": () => void save(),
  pull: () => void pull(),
  edit: (args) => (args ? openFile(args) : void pull()),
  files: (args) => (args ? openFile(args) : tell({ type: "command", id: "files", args })),
  "focus-editor": () => current?.editor.focus(),
  "normal-mode": () => {
    const v = current?.editor.vim;
    if (v && (v.cmdline || v.mode !== "normal")) v.feed("<Esc>");
  },
  find: () => current?.editor.vim.feed("/"),
  "close-tab": (_args, bang) => current && closeFile(current.path, bang),
  close: () => (current ? closeFile(current.path) : tell({ type: "command", id: "close", args: "" })),
  "next-tab": () => stepTab(1),
  "prev-tab": () => stepTab(-1),
};

function runCommand(id: string, args = "", bang = false) {
  const fn = RUN[id];
  if (fn) fn(args, bang);
  else tell({ type: "command", id, args });
}

function exCommand(cmd: string, args: string, bang: boolean): boolean {
  const c = byEx(cmd);
  if (!c) return false;
  // :wq and :x save, then close the tab, as in vim
  if (cmd === "wq" || cmd === "x") void save().then((ok) => ok && current && closeFile(current.path));
  else runCommand(c.id, args, bang);
  return true;
}

/** The command table's ␣ keys and other normal-mode keys. */
function installKeys(v: VimEngine) {
  v.completer = (text) => COMMANDS.flatMap((c) => c.ex ?? []).filter((n) => n.startsWith(text)).sort();
  v.displayJk = true;
  for (const c of COMMANDS) {
    if (c.leader && (!c.panes || c.panes.includes("source")))
      v.defineAction(`<leader>${c.leader}`, (eng) => {
        if (eng.mode.startsWith("visual") && !c.visual) eng.feed("<Esc>");
        runCommand(c.id);
      }, { modes: ["n", "v"] });
    for (const k of c.keys ?? []) v.defineAction(k, () => runCommand(c.id));
  }
  v.defineAction("gt", (_e, c) => stepTab(1, c.hasCount ? c.count : undefined));
  v.defineAction("gT", (_e, c) => stepTab(-(c.hasCount ? c.count : 1)));
}

// ------------------------------------------------------------------ events from native

on("open-document", ({ id }) => void openDocument(id));
on("open-file", ({ path }) => openFile(path));
on("close-file", ({ path }) => closeFile(path));
on("command", ({ id, args }) => {
  if (byId.has(id)) runCommand(id, args);
});
on("focus", () => current?.editor.focus());
on("clipboard", ({ text }) => (clipboard = text));

/** For Swift, which awaits the answer: saves everything and names what could not be saved. */
async function saveAll(): Promise<string[]> {
  if ([...files.values()].some(isDirty)) await save();
  return [...files.values()].filter(isDirty).map((f) => f.path);
}
/** `_text` is for mac/Sources/Gate.swift, which checks what typing did. */
Object.assign((window as unknown as { texdojo: object }).texdojo, { _saveAll: saveAll, _text: () => current?.editor.text ?? "" });

const dark = window.matchMedia("(prefers-color-scheme: dark)");
const applyTheme = () => (document.body.dataset.theme = dark.matches ? "terminal" : "paper");
dark.addEventListener("change", applyTheme);
applyTheme();

tell({ type: "ready" });
report();
