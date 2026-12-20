// The native macOS app's editor page: the source editor and its vim engine, nothing else.
// Tabs, the status line, the document list and menus are native (mac/Sources); this page
// keeps the open files, saves them over the bridge and reports what the chrome shows.
// The Electron app does not load this file; opening, saving and reloading follow app.ts.

import { Autosave } from "../renderer/autosave.js";
import { Comments, COMMENTS_PATH, type Thread } from "../renderer/comments.js";
import { SourceEditor } from "../renderer/editor.js";
import { parseLog, relPath, type Diagnostic } from "../renderer/log.js";
import { buildOutline } from "../renderer/outline.js";
import { canMirror, chatSelection, markOf, stillMirrored, type MirrorMark } from "../renderer/mirror.js";
import type { SourceSelection } from "../renderer/pdf.js";
import { FindSession, type FindStatus } from "../renderer/search.js";
import { Snippets } from "../renderer/snippets.js";
import { Spell, type SpellView } from "../renderer/spell.js";
import { isBoardPath } from "../shared/boards.js";
import { byEx, byId, COMMANDS, WITH_SELECTION } from "../shared/commands.js";
import { completeEx, exDescription } from "../shared/excomplete.js";
import { conflictAt, firstConflict, MARK_OURS, MARK_SEP, MARK_THEIRS, merge3, pickSide } from "../shared/merge.js";
import { withSpecimens } from "../shared/specimens.js";
import type { DocumentInfo, FileOp, FileOpsResult, OpenedDocument, SnippetBuild } from "../shared/types.js";
import { cleanPath, describe as describeFileOps, folderOf, moveArgs, renameKeys, renameTarget, splitArgs, undoOps } from "../renderer/fileops.js";
import type { VimEngine } from "../vim/engine.js";
import { followSystemTheme, installBridge, modeName, on, type CommentAction, type ExLine, type PagePrefs, type PageState } from "./bridge.js";
import { SharedRegisters } from "./registers.js";

const { td, tell } = installBridge();

interface OpenFile {
  path: string;
  /** The text the server has. */
  saved: string;
  editor: SourceEditor;
  el: HTMLDivElement;
  dirty: boolean;
  mode?: string;
}

const host = document.getElementById("editors")!;
const files = new Map<string, OpenFile>();
/** One set of registers for every file and the chat box, so a yank pastes across them. */
const registers = new SharedRegisters((r) => tell({ type: "registers", registers: r }));
let doc: DocumentInfo | null = null;
let commit = "";
let texts: Record<string, string> = {};
let binary: string[] = [];
let current: OpenFile | null = null;
let clipboard = "";
let savesRunning = 0;
let saveFailed = false;
let prefs: PagePrefs = { vimrc: "", labelKeys: "", displayJk: true, scrolloff: 7, autosave: true, spellComments: false };
/** Spell mode's panel, drawn by native over the preview. */
let spellView: SpellView | null = null;
/** Documents with `:set noautosave`. */
const autosaveOff = new Set<string>();
/** Open files someone deleted on the server while they had unsaved edits: autosave leaves them, :w brings them back. */
const goneOnServer = new Set<string>();
const comments = new Comments();
let me = "You";
void td.connection().then((c) => (me = c.name ?? me), () => {});
/** Saves and reloads run one at a time. */
let queue: Promise<unknown> = Promise.resolve();

let problems: Diagnostic[] = [];
let remoteHead: string | null = null;

const message = (text: string, kind: "info" | "error" = "info") => tell({ type: "message", text, kind });
const errorText = (e: unknown) => String((e as Error)?.message ?? e);
const isDirty = (f: OpenFile) => f.editor.text !== f.saved;
const dirtyFiles = () => [...files.values()].filter(isDirty);
const hasUnsaved = () => comments.dirty || dirtyFiles().length > 0;
/** A file's text as it is in the editor. */
const textOf = (path: string): string | undefined => files.get(path)?.editor.text ?? texts[path];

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

function pageState(): PageState {
  const v = current?.editor.vim;
  return {
    doc: doc && { id: doc.id, slug: doc.slug, title: doc.title, main: doc.main, kind: doc.kind ?? "document" },
    commit,
    tabs: [...files.values()].map((f) => ({ path: f.path, dirty: f.dirty })),
    current: current?.path ?? null,
    files: Object.keys(texts).filter((p) => !p.startsWith(".texdojo/")).sort(),
    mode: v ? modeName(v) : "",
    line: v ? v.cursor.line + 1 : 0,
    col: v ? v.cursor.ch + 1 : 0,
    showcmd: v?.showcmd ?? "",
    cmdline: v?.cmdline ? v.cmdline.prefix + v.cmdline.text : "",
    ex: v ? exLine(v) : null,
    leader: v && !v.cmdline && v.showcmd.startsWith(" ") ? v.showcmd.slice(1) : null,
    visual: !!v?.mode.startsWith("visual"),
    selection: selection(),
    saving: savesRunning > 0,
    unsaved: unsaved(),
    dirty: hasUnsaved(),
    spell: spellView,
    editedAt: Math.max(0, ...[...files.values()].map((f) => f.editor.editedAt)),
  };
}

function unsaved(): string {
  const dirty = dirtyFiles();
  if (!doc || (!dirty.length && !comments.dirty)) return "";
  const edited = dirty.length ? `${dirty.length} edited` : "comments edited";
  if (!autosaveOn()) return `${edited} · :w saves and builds`;
  if (saveFailed) return `${edited} · not saved yet, retrying`;
  // other edits are a second from saving: only files held back by markers are news
  const marked = dirty.filter((f) => firstConflict(f.editor.text) >= 0).length;
  return marked ? `${marked} not saved: conflict markers` : "";
}

/** vim's : line and what can follow it; with nothing typed, the latest commands first. */
function exLine(v: VimEngine): ExLine | null {
  const c = v.cmdline?.prefix === ":" ? v.cmdline : null;
  if (!c) return null;
  // a bare range (":12", ":'<,'>") lists nothing until a command name starts; Tab still completes
  const list = c.comp ? c.comp.list : /^\s*[%.$\d,'<>+\-]+\s*$/.test(c.text) ? [] : completeEx(c.text, Object.keys(texts));
  const recent = c.text ? [] : [...new Set([...v.cmdHistory].reverse())].slice(0, 6);
  return {
    text: c.text,
    items: [...recent.map((text) => ({ text, detail: "", recent: true })), ...list.slice(0, 80).map((text) => ({ text, detail: exDescription(text), recent: false }))],
    selected: c.comp ? c.comp.i + recent.length : -1,
  };
}

let outlineTimer: ReturnType<typeof setTimeout> | undefined;
function tellOutline(wait = 400) {
  clearTimeout(outlineTimer);
  outlineTimer = setTimeout(() => tell({ type: "outline", entries: doc ? buildOutline(doc.main, textOf) : [], binary }), wait);
}

/** The board on screen, for the bar over its pages in the PDF pane. */
function tellBoard() {
  const path = current?.path;
  if (!path || !isBoardPath(path)) return tell({ type: "board", board: null });
  snippets.shown();
  const name = path.replace(/^.*\/|\.tex$/g, "");
  const link = snippets.link(path);
  const board = () => ({ name, linkText: link && `${link.label ?? `the figure at line ${link.line}`} in ${link.file}`, promoted: link?.promoted ?? null, boards: snippets.list.map((b) => b.name) });
  tell({ type: "board", board: board() });
  if (!snippets.list.some((b) => b.name === name)) void snippets.load().then(() => current?.path === path && tell({ type: "board", board: board() }));
}

function selection(): PageState["selection"] {
  const v = current?.editor.vim;
  if (!current || !v?.mode.startsWith("visual")) {
    const t = pdfPending;
    return t && { file: t.file, from: t.from.line, to: t.to.line, approximate: t.approximate || undefined };
  }
  const rough = stillMirrored(mirror, current.path, v) && mirror.sel.approximate;
  return { file: current.path, from: Math.min(v.anchor.line, v.cursor.line) + 1, to: Math.max(v.anchor.line, v.cursor.line) + 1, approximate: rough || undefined };
}

// ------------------------------------------------------------------ documents and files

async function openDocument(id: string) {
  if (hasUnsaved()) await autosave.flush();
  message("Opening…");
  let o: OpenedDocument;
  try {
    o = await td.open(id);
  } catch (e) {
    return message(`Could not open it: ${errorText(e)}`, "error");
  }
  for (const f of files.values()) drop(f);
  files.clear();
  spell.forget();
  current = null;
  problems = [];
  remoteHead = null;
  saveFailed = false;
  snippets.figure = null;
  snippets.list = [];
  take(o);
  comments.load(texts[COMMENTS_PATH]);
  tellComments();
  const main = texts[o.doc.main] !== undefined ? o.doc.main : (Object.keys(texts).find((p) => p.endsWith(".tex")) ?? Object.keys(texts).find((p) => !p.startsWith(".texdojo/")));
  if (main) openFile(main);
  tellOutline(0);
  message(`${o.doc.title} at ${commit.slice(0, 7)}`);
  report();
}

function take(o: OpenedDocument) {
  doc = o.doc;
  commit = o.commit;
  texts = o.text;
  binary = o.binary;
}

function drop(f: OpenFile) {
  spell.detach(f.editor);
  f.editor.view.destroy();
  f.el.remove();
}

/** `focus` false: shown without taking the keys (a selection made in the PDF). */
function openFile(name: string, focus = true) {
  const path = relPath(name);
  if (current && current.path !== path) void autosave.flush();
  let f = files.get(path);
  if (!f) {
    const text = texts[path];
    if (text === undefined) return message(`${path} is not a text file of this document`, "error");
    f = makeFile(path, text);
    files.set(path, f);
  }
  if (current && current !== f) {
    current.el.hidden = true;
    spell.leave();
  }
  f.el.hidden = false;
  current = f;
  if (focus) f.editor.focus();
  f.editor.render("center");
  tellSource(f);
  tellBoard();
  markComments();
  report();
}

let sourceTimer: ReturnType<typeof setTimeout> | undefined;
/** Gives the PDF page the file's text, so word checks and line maps follow unsaved edits. */
function tellSource(f: OpenFile) {
  clearTimeout(sourceTimer);
  tell({ type: "source", path: f.path, text: f.editor.text });
}

/** Scrolls the user made here drive the latched PDF; those the PDF made must not echo back. */
let scrollFrame = 0;
function onScroll(f: OpenFile) {
  if (f !== current || !f.editor.userDriven()) return;
  cancelAnimationFrame(scrollFrame);
  scrollFrame = requestAnimationFrame(() => {
    const v = f.editor.view;
    const top = v.scrollDOM.scrollTop + v.scrollDOM.clientHeight * 0.3 - v.documentPadding.top;
    const block = v.lineBlockAtHeight(top);
    const frac = block.height ? Math.min(0.99, Math.max(0, (top - block.top) / block.height)) : 0;
    tell({ type: "source-scroll", file: f.path, line: v.state.doc.lineAt(block.from).number + frac });
  });
}

function makeFile(path: string, text: string): OpenFile {
  const el = document.createElement("div");
  el.className = "ed";
  host.append(el);
  let f: OpenFile | null = null;
  const editor = new SourceEditor(el, {
    exCommand,
    message,
    option: setOption,
    onState: () => {
      // leaving insert mode shortens the wait to the pause's
      if (f && f === current && f.mode !== f.editor.vim.mode) {
        f.mode = f.editor.vim.mode;
        autosave.schedule();
      }
      report();
    },
    onCursor: () => {
      if (f === current) markComments();
      report();
    },
    onEdit: (changes, before) => {
      if (!f || !comments.in(f.path).length) return;
      comments.edited(f.path, changes, before);
      markComments();
    },
    onChange: () => {
      const changed = f;
      if (changed) {
        changed.dirty = isDirty(changed);
        clearTimeout(sourceTimer);
        sourceTimer = setTimeout(() => changed === current && tellSource(changed), 300);
      }
      tellOutline();
      autosave.schedule();
      report();
      if (changed) spell.changed(changed.editor);
    },
    contextMenu: (offset) => {
      if (!f || !spell.markAt(f.editor, offset)) return false;
      void spell.contextMenu(f.editor, offset);
      return true;
    },
    onSearchJump: () => {
      if (!f || f !== current) return;
      const c = f.editor.vim.cursor;
      tellSource(f);
      tell({ type: "forward-sync", file: f.path, line: c.line + 1, col: c.ch, quiet: true });
    },
    openSearch: (forward) => {
      if (!current) return false;
      startFind(current.editor, forward);
      return true;
    },
    clipboardRead: () => clipboard,
    clipboardWrite: (t) => {
      clipboard = t;
      tell({ type: "clipboard", text: t });
    },
  }, prefs.vimrc);
  editor.vim.registers = registers;
  installKeys(editor.vim);
  editor.scrolloff = prefs.scrolloff ?? 7;
  editor.setText(text);
  if (/\.(tex|ltx|bib)$/.test(path)) spell.attach(editor, path);
  // ⌘C and ⌘X with a vim selection: the page has no DOM selection of its own to copy
  for (const kind of ["copy", "cut"] as const)
    editor.view.contentDOM.addEventListener(kind, (e) => {
      if (!editor.vim.mode.startsWith("visual")) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      editor.vim.feed(kind === "copy" ? '"+y' : '"+d');
    }, true);
  const made: OpenFile = { path, saved: text, editor, el, dirty: false };
  f = made;
  editor.view.scrollDOM.addEventListener("scroll", () => onScroll(made));
  showProblems(made);
  return made;
}

// ------------------------------------------------------------------ spell checking

const spell = new Spell({
  check: (words) => (doc ? td.spellCheck(doc.id, words) : Promise.resolve({ available: true, unknown: [] })),
  suggest: (word) => (doc ? td.spellSuggest(doc.id, word) : Promise.resolve({ suggestions: [] })),
  ask: (word, sentence) => (doc ? td.spellAsk(doc.id, word, sentence) : Promise.resolve({ word: null })),
  addWord: async (word, scope, remove) => {
    if (!doc) throw new Error("No document is open");
    const r = await td.spellWord(doc.id, word, scope, remove);
    // a document word is a commit to texdojo.toml on the server: bring it in
    if (r.commit) await pull(true);
  },
  menu: (m) => td.spellMenu(m),
  message: (t, k) => message(t, k),
  overlay: (v) => {
    spellView = v;
    report();
  },
  comments: () => prefs.spellComments === true,
  canAsk: () => !!doc,
});

/** "/" and "?": the search runs here, and native draws its find and replace panel (mac/Sources/Find.swift). */
const search = new FindSession(message);
const tellFind = (s: FindStatus, query?: string) => tell({ type: "find-state", count: s.count, bad: s.bad, ...(query === undefined ? {} : { query }) });
function startFind(editor: SourceEditor, forward: boolean) {
  search.begin(editor, forward);
  tell({ type: "find", forward, matchCase: search.matchCase, regex: search.useRegex });
  tellFind(search.status);
}

function closeFile(path: string, force = false) {
  const f = files.get(path);
  if (!f) return message("No file to close");
  if (!force && isDirty(f)) {
    if (!autosaveOn()) return message(`${path} has unsaved edits: :w saves them, :q! drops them`, "error");
    return void save(true).then(() => (isDirty(f) ? message(`${path} isn't saved yet: :q! drops its edits`, "error") : closeFile(path)));
  }
  const list = [...files.keys()];
  const at = list.indexOf(path);
  drop(f);
  files.delete(path);
  goneOnServer.delete(path);
  if (current === f) {
    current = null;
    const next = list[at + 1] ?? list[at - 1];
    if (next) openFile(next);
    else tellBoard();
  }
  report();
}

function stepTab(by: number, to?: number) {
  const list = [...files.keys()];
  if (!current || !list.length) return;
  const i = to !== undefined ? to - 1 : (((list.indexOf(current.path) + by) % list.length) + list.length) % list.length;
  if (list[i]) openFile(list[i]);
}

// ------------------------------------------------------------------ problems

function showProblems(f: OpenFile) {
  f.editor.diagnostics = problems.filter((d) => d.file === f.path && d.line).map((d) => ({ line: d.line! - 1, kind: d.kind, text: d.text }));
  f.editor.decorate();
}

function goTo(file: string, line: number, col: number | null) {
  openFile(file);
  const f = current;
  if (f?.path === relPath(file)) f.editor.goto(line - 1, col ?? f.editor.vim.doc.firstNonBlank(line - 1), true);
}

function stepProblem(dir: 1 | -1) {
  const list = problems.filter((d) => d.file && d.line).sort((a, b) => (a.file === b.file ? a.line! - b.line! : a.file! < b.file! ? -1 : 1));
  if (!list.length) return message("No problems with a line");
  const at = current ? current.editor.vim.cursor.line + 1 : 0;
  const here = list.filter((d) => d.file === current?.path);
  const d = (dir > 0 ? here.find((x) => x.line! > at) : here.filter((x) => x.line! < at).at(-1)) ?? list.at(dir > 0 ? 0 : -1)!;
  goTo(d.file!, d.line!, null);
  message(`${d.kind}: ${d.text}`, d.kind === "error" ? "error" : "info");
}

// ------------------------------------------------------------------ saving and reloading

function enqueue<T>(fn: () => Promise<T>): Promise<T> {
  const p = queue.then(fn, fn);
  queue = p.catch(() => {});
  return p;
}

/**
 * Saves every changed file and the comments as one commit. False when something is still unsaved.
 * A manual save refuses while a file has conflict markers; an autosave leaves such files out and
 * saves the rest, quietly, folding into the server's rolling autosave commit.
 */
const save = (auto = false) => enqueue(() => saveNow(auto));
const pull = (quiet = false) => enqueue(() => pullNow(quiet));

async function saveAndBuild() {
  if (await save()) tell({ type: "command", id: "build", args: "" });
}

async function saveNow(auto: boolean): Promise<boolean> {
  if (!doc) return true;
  const id = doc.id;
  const dirty = dirtyFiles().filter((f) => !auto || !goneOnServer.has(f.path));
  const marked = dirty.filter((f) => firstConflict(f.editor.text) >= 0);
  if (marked.length && !auto) {
    const f = marked[0];
    openFile(f.path);
    f.editor.goto(firstConflict(f.editor.text), 0, true);
    message(`${f.path} still has conflict markers from a reload: keep the lines you want, delete the markers, then save`, "error");
    return false;
  }
  const ready = dirty.filter((f) => !marked.includes(f));
  const sent = Object.fromEntries(ready.map((f) => [f.path, f.editor.text]));
  const threads = comments.unsent ? comments.serialize() : null;
  const names = [...Object.keys(sent), ...(threads ? ["comments"] : [])];
  if (!names.length) {
    if (!auto) message("Nothing to save");
    return !marked.length;
  }
  if (threads) sent[COMMENTS_PATH] = threads;
  savesRunning++;
  if (!auto) message("Saving…");
  report();
  try {
    const r = await td.save(id, sent, [], `Edit ${names.join(", ")}`, { autosave: auto });
    if (doc?.id !== id) return true;
    for (const f of ready) {
      f.saved = texts[f.path] = sent[f.path];
      f.dirty = isDirty(f); // typed on while the save ran
      goneOnServer.delete(f.path);
    }
    if (threads) comments.saved = texts[COMMENTS_PATH] = threads;
    commit = r.commit;
    saveFailed = false;
    autosave.saved();
    if (!auto) message(r.committed ? `Saved ${names.length} file${names.length > 1 ? "s" : ""} as ${commit.slice(0, 7)}` : "Nothing to save");
    if (r.committed) tell({ type: "saved", commit });
    // the server merged this save with newer changes: bring them in
    if (r.merged) await pullNow(true);
    return !comments.unsent && !dirtyFiles().length;
  } catch (e) {
    const msg = errorText(e);
    if (threads && comments.refusedBy(msg)) {
      const saved = !ready.length || (await saveNow(auto));
      message(Comments.REFUSED, "error");
      return saved;
    }
    if (/409|head|base|pull|clash/i.test(msg)) {
      await pullNow(true);
      if (!auto) message("The server has newer changes that clash with your edits: they are merged in; check them, then save again", "error");
    } else {
      saveFailed = true;
      if (auto) autosave.retry();
      else message(`Save failed: ${msg}`, "error");
    }
    return false;
  } finally {
    savesRunning--;
    report();
  }
}

const autosaveOn = () => !!doc && prefs.autosave && !autosaveOff.has(doc.id);
const autosave = new Autosave({
  on: autosaveOn,
  unsaved: () => comments.unsent || dirtyFiles().some((f) => !goneOnServer.has(f.path)),
  typing: () => ["insert", "replace"].includes(current?.editor.vim.mode ?? ""),
  save: () => save(true),
  settled: () => queue,
});

/** `:set autosave` and `:set noautosave`, for this document. */
function setOption(name: string, on: boolean): boolean {
  if (name === "spell") {
    if (current) spell.setOn(current.editor, on);
    message(on ? "Spell checking on" : "Spell checking off in this file");
    return true;
  }
  if (name !== "autosave") return false;
  if (!doc) return true;
  if (on) autosaveOff.delete(doc.id);
  else autosaveOff.add(doc.id);
  message(on ? "Autosave on" : `Autosave off for ${doc.title}: :w saves`);
  autosave.schedule();
  report();
  return true;
}

/** `who` is set when the change feed asked for it: that pull names who changed the document. */
async function pullNow(quiet: boolean, who?: string): Promise<void> {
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
  const gone = await followGoneFiles(id, o, was);
  if (doc?.id !== id) return;
  const threadsWere = comments.saved;
  const wordsWere = texts["texdojo.toml"];
  take(o);
  if (texts["texdojo.toml"] !== wordsWere) spell.forget();
  tell({ type: "pulled" });
  tellOutline(0);
  // comments written here and not saved yet stay; the next save sends them
  if (texts[COMMENTS_PATH] !== threadsWere && !comments.dirty) comments.load(texts[COMMENTS_PATH]);
  tellComments();
  markComments();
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
  if (current) tellSource(current);
  if (isBoardPath(current?.path)) tellBoard();
  report();
  if (!current && files.size) openFile([...files.keys()][0]);
  else if (!current && doc && texts[doc.main] !== undefined) openFile(doc.main);
  if (gone && (gone.error || !quiet)) message(gone.text, gone.error ? "error" : "info");
  else if (conflicted.length) {
    openFile(conflicted[0].path);
    conflicted[0].editor.goto(firstConflict(conflicted[0].editor.text), 0, true);
    message(`Both sides changed the same lines in ${conflicted.map((f) => f.path).join(", ")}: both versions are kept between <<<<<<< and >>>>>>> markers`, "error");
  } else if (who) {
    if (commit !== was) message(`${who} changed the document: reloaded ${commit.slice(0, 7)}${[...files.values()].some(isDirty) ? ", your unsaved edits merged in" : ""}`);
  } else if (!quiet) message(commit === was ? `Up to date at ${commit.slice(0, 7)}` : `Reloaded ${commit.slice(0, 7)}`);
}

// ------------------------------------------------------------------ renaming, deleting and making files

/** What the last rename, delete or new file did, for :UndoFile. */
let lastFileOp: { doc: string; r: FileOpsResult } | null = null;

/** Moves open tabs to new paths: the same editor, so undo history, cursor and marks stay. */
function followRenames(renamed: [string, string][]) {
  const moved = renamed.filter(([from, to]) => from !== to && files.has(from) && !files.has(to));
  if (!moved.length) return;
  const to = new Map(moved);
  for (const f of files.values()) f.path = to.get(f.path) ?? f.path;
  const order = [...renameKeys(files, moved)];
  files.clear();
  for (const [k, v] of order) files.set(k, v);
  for (const [a, b] of moved) {
    if (texts[a] !== undefined && texts[b] === undefined) texts[b] = texts[a];
    delete texts[a];
    if (goneOnServer.delete(a)) goneOnServer.add(b);
  }
  for (const t of comments.threads) t.file = to.get(t.file) ?? t.file;
  report();
}

/** Closes a tab without saving (its file is gone). */
function dropTab(path: string) {
  const f = files.get(path);
  if (!f) return;
  drop(f);
  files.delete(path);
  goneOnServer.delete(path);
  if (current === f) current = null;
}

/** Open files a pull no longer finds: renamed (the tab follows) or deleted (it closes, or stays with unsaved edits). */
async function followGoneFiles(id: string, o: OpenedDocument, was: string): Promise<{ text: string; error: boolean } | null> {
  const gone = [...files.keys()].filter((p) => o.text[p] === undefined && !goneOnServer.has(p) && !isBoardPath(p));
  if (!gone.length || !was) return null;
  let renamed: [string, string][] = [];
  try {
    const c = await td.fileChanges(id, was);
    renamed = (c.renamed ?? []).filter(([from, to]) => gone.includes(from) && o.text[to] !== undefined);
  } catch {
    // an old server: the files count as deleted
  }
  followRenames(renamed);
  const kept: string[] = [];
  for (const p of gone) {
    if (renamed.some(([from]) => from === p)) continue;
    const f = files.get(p);
    if (!f) continue;
    if (!isDirty(f)) dropTab(p);
    else {
      goneOnServer.add(p);
      kept.push(p);
    }
  }
  if (kept.length) return { text: `${kept.join(", ")} ${kept.length > 1 ? "were" : "was"} deleted on the server: your unsaved edits stay open (:w brings the file back, :q! drops them)`, error: true };
  if (renamed.length) return { text: `Renamed on the server: ${renamed.map(([a, b]) => `${a} to ${b}`).join(", ")}; the tab followed`, error: false };
  return null;
}

/** Asks the server to rename, delete or make files (one commit), then brings the page up to date. */
async function fileOps(ops: FileOp[], opts: { undo?: boolean; quiet?: boolean } = {}): Promise<FileOpsResult | null> {
  if (!doc) {
    message("Open a document first");
    return null;
  }
  const id = doc.id;
  // the server works on its own copy: give it what is on screen first
  await autosave.flush();
  await queue;
  if (doc?.id !== id) return null;
  let r: FileOpsResult;
  try {
    r = await td.fileOps(id, { ops });
  } catch (e) {
    message(errorText(e), "error");
    return null;
  }
  if (doc?.id !== id) return r;
  followRenames(r.renamed);
  for (const p of r.deleted) dropTab(p);
  if (r.committed) lastFileOp = opts.undo ? null : { doc: id, r };
  await pull(true);
  if (!opts.quiet) message(describeFileOps(r) + (r.committed && !opts.undo ? " (:UndoFile puts it back)" : ""));
  report();
  return r;
}

/** :Move [from] to — a bare name stays in the folder it was in. */
async function moveFile(args: string) {
  const m = moveArgs(args, current?.path ?? null);
  if (typeof m === "string") return message(m, "error");
  const to = splitArgs(args).length === 2 ? m.to : renameTarget(m.from, m.to);
  await fileOps([{ op: "move", from: m.from, to }]);
}

/** :Delete [path] (the current file when left out). */
async function deleteFile(args: string, bang: boolean) {
  const path = cleanPath(splitArgs(args)[0] ?? "") || current?.path;
  if (!doc || !path) return message("No file to delete");
  if (path === doc.main) return message(`${path} is the main file: make another file the main file before deleting it`, "error");
  const inside = path.endsWith("/") ? Object.keys(texts).concat(binary).filter((p) => p.startsWith(path)) : [];
  if (inside.length > 10 && !bang) return message(`${path} holds ${inside.length} files: :Delete! ${path} deletes them all`, "error");
  const open = [path, ...inside].map((p) => files.get(p)).filter((f): f is OpenFile => !!f);
  if (!bang && !autosaveOn() && open.some(isDirty)) return message(`${path} has unsaved edits: :w saves them first, :Delete! drops them`, "error");
  if (bang) for (const f of open) f.editor.setText(f.saved);
  await fileOps([{ op: "delete", path }]);
}

/** :NewFile path — opens it, ready to type. */
async function newFile(args: string) {
  const path = cleanPath(splitArgs(args)[0] ?? "");
  if (!path || path.endsWith("/")) return startEx(`NewFile ${path || folderOf(current?.path ?? null)}`);
  const r = await fileOps([{ op: "create", path }]);
  if (r?.created.includes(path) && texts[path] !== undefined) openFile(path);
}

/** :Mkdir path — git keeps no empty folders, so it asks for the folder's first file. */
function newFolder(args: string) {
  const path = cleanPath(splitArgs(args)[0] ?? "");
  if (!path) return startEx("Mkdir ");
  startEx(`NewFile ${path.replace(/\/?$/, "/")}`);
  message("A folder is kept once a file is in it: name its first file");
}

/** :UndoFile — puts back what the last rename, delete or new file did. */
async function undoFileOp() {
  if (!lastFileOp || lastFileOp.doc !== doc?.id) return message("No rename, delete or new file to undo");
  const r = await fileOps(undoOps(lastFileOp.r), { undo: true, quiet: true });
  if (r) message(`Undone: ${describeFileOps(r)}`);
}

// ------------------------------------------------------------------ conflicts

/** Keeps one side (or both) of the reload conflict under the cursor, or the next one. */
function pickConflict(side: "ours" | "theirs" | "both") {
  const e = current?.editor;
  if (!e) return;
  const b = conflictAt(e.text, e.vim.cursor.line);
  if (!b) return message("No conflict markers here or below");
  e.replaceAll(pickSide(e.text, b, side));
  e.goto(b.start, 0, true);
  const kept = side === "both" ? "both sides" : side === "ours" ? "your edits" : "the server's version";
  message(firstConflict(e.text) >= 0 ? `Kept ${kept}; more conflicts below (:Ours, :Theirs, :Both)` : autosaveOn() ? "Conflict resolved: autosave picks it up" : "Conflict resolved: ⌘S saves it");
}

/** Hands this file's reload conflicts to Claude in the chat on screen, your text winning ties. */
function resolveWithClaude() {
  const f = current;
  if (!f) return;
  if (firstConflict(f.editor.text) < 0) return message(`${f.path} has no conflict markers`);
  const marks = [MARK_OURS, MARK_SEP, MARK_THEIRS].map((m) => `\`${m}\``).join(", ");
  const text = `My copy of ${f.path} has conflict markers from a reload (${marks}): my unsaved edits clashed with newer changes on the server. Here is the file as I have it, markers included:\n\n\`\`\`latex\n${f.editor.text}\n\`\`\`\n\nWrite ${f.path} with every clash resolved: keep both where they fit together, and my edits where they contradict. Change nothing outside the clashes, then build.`;
  // the file on the server is the version without my edits; the chat brings them in
  f.editor.replaceAll(f.saved);
  f.dirty = isDirty(f);
  tell({ type: "prompt", text });
  message(`Sent ${f.path}'s conflicts to Claude: its edit reloads here when the turn ends (u brings your marked copy back)`);
}

// ------------------------------------------------------------------ comments

let commentsShown = false;
let activeThread: string | null = null;

const tellComments = () => tell({ type: "comments", threads: comments.threads, active: activeThread });

/** Marks the commented lines of the file on screen, and names the thread under the cursor. */
function markComments() {
  const f = current;
  if (!f) return;
  const active = comments.at(f.path, f.editor.vim.cursor.line + 1);
  const marks = comments.marks(f.path, active);
  if (JSON.stringify(marks) !== JSON.stringify(f.editor.comments) || f.editor.showCommentBg !== commentsShown) {
    f.editor.comments = marks;
    f.editor.showCommentBg = commentsShown;
    f.editor.decorate();
  }
  if ((active?.id ?? null) !== activeThread) {
    activeThread = active?.id ?? null;
    tellComments();
  }
}

/** After threads changed: they save with the document. */
function commentsChanged(t?: Thread) {
  activeThread = null;
  markComments();
  tellComments();
  autosave.schedule();
  report();
  if (t) message(`Comment on ${t.file}:${t.from}${t.to > t.from ? `–${t.to}` : ""}${autosaveOn() ? "" : " · :w saves it with the document"}`);
}

/** The lines a comment or :Unwrap works on: the visual selection, which it ends, or the cursor's. */
function takeLines(v: VimEngine, visual: boolean): [number, number] {
  if (!visual || !v.mode.startsWith("visual")) return [v.cursor.line, v.cursor.line];
  const lines: [number, number] = [Math.min(v.anchor.line, v.cursor.line), Math.max(v.anchor.line, v.cursor.line)];
  v.feed("<Esc>");
  return lines;
}

function newComment(text: string, visual: boolean) {
  const f = current;
  if (!f) return;
  const [a, b] = takeLines(f.editor.vim, visual);
  const at = { file: f.path, from: a + 1, to: b + 1, quote: f.editor.text.split("\n").slice(a, b + 1).join("\n") };
  if (text) commentsChanged(comments.add(at.file, at.from, at.to, at.quote, me, text));
  else tell({ type: "compose", at });
}

function changeComments(c: CommentAction) {
  if (c.action === "add") return commentsChanged(comments.add(c.at.file, c.at.from, c.at.to, c.at.quote, me, c.text));
  const t = comments.threads.find((x) => x.id === c.id);
  if (!t) return;
  if (c.action === "show") return goTo(t.file, t.from, null);
  if (c.action === "reply") comments.reply(t, me, c.text);
  else if (c.action === "delete") comments.threads = comments.threads.filter((x) => x !== t);
  else t.status = c.action === "resolve" ? "resolved" : "open";
  commentsChanged();
}

function stepComment(dir: 1 | -1) {
  if (!current) return;
  const t = comments.next({ file: current.path, line: current.editor.vim.cursor.line + 1 }, dir, (p) => textOf(p) !== undefined);
  if (t) goTo(t.file, Math.min(t.from, textOf(t.file)!.split("\n").length), null);
  else message("No open comments");
}

// ------------------------------------------------------------------ snippets, unwrapping

let built: SnippetBuild | null = null;
/** The PDF page a command was given on, while it starts. */
let pdfPage: number | null = null;

const snippets = new Snippets({
  api: td,
  doc: () => doc,
  current: () => current,
  text: textOf,
  editor: (path) => files.get(path)?.editor,
  open: openFile,
  drop: (path) => {
    delete texts[path];
    if (files.has(path)) closeFile(path, true);
  },
  save: () => save(),
  pull: () => pull(true),
  saveAndBuild: () => saveAndBuild(),
  build: () => tell({ type: "command", id: "build", args: "" }),
  message,
  edited: report,
  focusSource: () => {
    current?.editor.focus();
    tell({ type: "command", id: "focus-editor", args: "" });
  },
  built: () => built,
  pdfPage: () => pdfPage,
  showPage: (page) => tell({ type: "show-page", page }),
  hasUnsaved,
  copyText: (text) => {
    clipboard = text;
    tell({ type: "clipboard", text });
  },
  copyImage: async (page) => {
    if (built) tell({ type: "copy-page", page });
    return !!built;
  },
  exportPage: (page, name, board) => td.exportSnippet(doc!.id, page, name, board),
  listBoards: () => tell({ type: "command", id: "files", args: ".snippets/" }),
  ask: async (text) => tell({ type: "prompt", text }),
  live: (live) => tell({ type: "live", live }),
});

/** :Unwrap: joins hard-wrapped prose in the file or lines from–to (0-based), as the server does it. */
async function unwrap(range: [number, number] | null) {
  const f = current;
  if (!f || !doc) return message("Open a file first");
  if (!f.path.endsWith(".tex")) return message("Unwrap works on .tex files", "error");
  const sent = f.editor.text;
  try {
    const r = range ? await td.unwrap(doc.id, f.path, sent, range[0] + 1, range[1] + 1) : await td.unwrap(doc.id, f.path, sent);
    if (!r.joined) return message(range ? "Nothing to unwrap in those lines" : "Nothing to unwrap");
    if (current !== f || f.editor.text !== sent) return message("The file changed while unwrapping: run :Unwrap again", "error");
    f.editor.replaceAll(r.text);
    message(`Joined ${r.joined} line break${r.joined === 1 ? "" : "s"} (u undoes)`);
  } catch (e) {
    message(`Unwrap failed: ${errorText(e)}`, "error");
  }
}

// ------------------------------------------------------------------ commands

/** The commands this page runs. Every other one goes to native, which says so if it has none. */
const RUN: Record<string, (args: string, from: { bang: boolean; visual: boolean }) => void> = {
  "save-build": () => void saveAndBuild(),
  "forward-sync": () => {
    if (!current) return;
    const c = current.editor.vim.cursor;
    tellSource(current);
    tell({ type: "forward-sync", file: current.path, line: c.line + 1, col: c.ch });
  },
  spell: () => {
    if (!current) return;
    current.editor.focus();
    void spell.enter(current.editor);
  },
  "next-problem": () => stepProblem(1),
  "prev-problem": () => stepProblem(-1),
  pull: () => void pull(),
  edit: (args) => (args ? openFile(args) : void pull()),
  files: (args) => (args ? openFile(args) : tell({ type: "command", id: "files", args })),
  "focus-editor": () => current?.editor.focus(),
  "normal-mode": () => {
    const v = current?.editor.vim;
    if (v && (v.cmdline || v.mode !== "normal")) v.feed("<Esc>");
  },
  find: () => current && startFind(current.editor, true),
  unwrap: (_a, { visual }) => void unwrap(visual && current ? takeLines(current.editor.vim, true) : null),
  comment: (args, { visual }) => newComment(args.trim(), visual),
  "next-comment": () => stepComment(1),
  "prev-comment": () => stepComment(-1),
  "palette-ex": () => startEx(""),
  "close-tab": (_args, { bang }) => current && closeFile(current.path, bang),
  // the last tab stays: native goes to the welcome screen over it
  close: () => (current && files.size > 1 ? closeFile(current.path) : tell({ type: "command", id: "close", args: "" })),
  "new-snippet": (args) => void (snippets.path() ? snippets.add(args.trim()) : snippets.lastBoard()),
  "copy-snippet": () => snippets.copy(),
  "copy-snippet-image": () => void snippets.copyImage(),
  "export-snippet": () => void snippets.exportPdf(),
  "send-snippet": (args) => void snippets.send(args.trim()),
  "snippet-this": (args, { visual }) => void snippets.forFigure(args, visual),
  boards: () => void snippets.listAll(),
  board: (args) => void (args.trim() ? snippets.openBoard(args.trim()) : snippets.listAll()),
  "board-back": () => void snippets.back(),
  "dup-snippet": (args) => void snippets.duplicate(args.trim()),
  // in a class these two are the workshop's, which is native
  promote: (args, { bang }) => (inClass() ? tell({ type: "command", id: "promote", args }) : void snippets.promote(args.trim(), bang)),
  variants: (args) => (inClass() ? tell({ type: "command", id: "variants", args }) : void snippets.variants(args)),
  "keep-only": (args) => void snippets.keepOnly(args.trim()),
  "delete-snippet": (args) => void snippets.deleteVariant(args.trim()),
  "board-delete": (args) => void snippets.deleteBoard(args.trim()),
  "edit-in-place": () => void snippets.editInPlace(),
  "next-snippet": () => snippets.step(1),
  "prev-snippet": () => snippets.step(-1),
  "conflict-ours": () => pickConflict("ours"),
  "conflict-theirs": () => pickConflict("theirs"),
  "conflict-both": () => pickConflict("both"),
  "resolve-with-claude": resolveWithClaude,
  "next-tab": () => stepTab(1),
  "prev-tab": () => stepTab(-1),
  "new-file": (args) => void newFile(args),
  "new-folder": (args) => newFolder(args),
  "move-file": (args) => void moveFile(args),
  "delete-file": (args, { bang }) => void deleteFile(args, bang),
  "undo-file-op": () => void undoFileOp(),
};

const inClass = () => doc?.kind === "class" && !snippets.onBoard();

function runCommand(id: string, args = "", from: { bang?: boolean; visual?: boolean } = {}) {
  const fn = RUN[id];
  if (fn) fn(args, { bang: !!from.bang, visual: !!from.visual });
  else tell({ type: "command", id, args });
}

/** Opens vim's : line with this typed, or types it over what is there. */
function startEx(text: string, replace = false) {
  const v = current?.editor.vim;
  if (!current || !v) return message("Open a file first: : runs in the editor");
  current.editor.focus();
  if (v.mode === "insert" || v.mode === "replace") v.feed("<Esc>");
  if (!v.cmdline) v.feed(":");
  if (v.cmdline) {
    v.cmdline.text = replace ? text : v.cmdline.text + text;
    v.cmdline.comp = undefined;
  }
  current.editor.render("none");
}

function exCommand(cmd: string, args: string, bang: boolean): boolean {
  const c = byEx(cmd);
  if (!c) return false;
  // :wq and :x save, then close the tab, as in vim
  if (cmd === "wq" || cmd === "x") void save().then((ok) => ok && current && closeFile(current.path));
  else runCommand(c.id, args, { bang });
  return true;
}

function applyPrefs(v: VimEngine) {
  v.displayJk = prefs.displayJk;
  if (prefs.labelKeys) v.labelKeys = prefs.labelKeys;
}

/** The command table's ␣ keys and other normal-mode keys. */
function installKeys(v: VimEngine) {
  v.completer = (text) => completeEx(text, Object.keys(texts));
  v.isAppEx = (name) => !!byEx(name);
  applyPrefs(v);
  // :Unwrap takes a range (:'<,'>Unwrap, :%Unwrap, :10,20Unwrap); the table's entry has none
  v.defineEx("Unwrap", (_e, range) => void unwrap(range));
  for (const c of COMMANDS) {
    if (c.leader && (!c.panes || c.panes.includes("source")))
      v.defineAction(`<leader>${c.leader}`, (eng) => {
        const visual = eng.mode.startsWith("visual");
        // ␣c and ␣n leave the selection in place: the next message takes it along
        if (visual && c.id === "claude") return runCommand("focus-chat");
        if (visual && c.visual) return runCommand(c.id, "", { visual });
        if (visual && !WITH_SELECTION.has(c.id)) eng.feed("<Esc>");
        runCommand(c.id);
      }, { modes: ["n", "v"] });
    for (const k of c.keys ?? []) v.defineAction(k, () => runCommand(c.id));
  }
  v.defineAction("<C-w>l", () => runCommand("focus-pdf"));
  v.defineAction("<C-w>w", () => runCommand("focus-pdf"));
  v.defineAction("gt", (_e, c) => stepTab(1, c.hasCount ? c.count : undefined));
  v.defineAction("gT", (_e, c) => stepTab(-(c.hasCount ? c.count : 1)));
}

// ------------------------------------------------------------------ events from native

on("open-document", ({ id }) => void openDocument(id));
on("open-file", ({ path }) => openFile(path));
on("close-file", ({ path }) => closeFile(path));
on("command", ({ id, args, bang, pdfPage: page }) => {
  if (!byId.has(id)) return;
  pdfPage = page ?? null;
  runCommand(id, args, { bang });
  pdfPage = null;
});
on("prefs", (p) => {
  const commentsWere = prefs.spellComments;
  prefs = p;
  if (!!p.spellComments !== !!commentsWere) spell.forget();
  for (const f of files.values()) {
    applyPrefs(f.editor.vim);
    f.editor.scrolloff = p.scrolloff ?? 7;
  }
  autosave.schedule();
  report();
});
on("flush", () => void autosave.flush());
on("snippets", ({ build }) => (built = build));
on("snippet-action", ({ action, snippet, arg }) => snippets.act(action, snippet, arg));
on("ex", ({ text, replace }) => startEx(text, replace));
on("comment", changeComments);
on("comments-shown", ({ on: shown }) => {
  commentsShown = shown;
  markComments();
});
on("add-specimen", ({ name, have }) => {
  openFile("texdojo.toml");
  if (current?.path !== "texdojo.toml") return;
  current.editor.replaceAll(withSpecimens(current.editor.text, [...have.filter((x) => x !== name), name]));
  message(`Added ${name} to the class's specimens: :w saves`);
});
on("focus", () => current?.editor.focus());
on("clipboard", ({ text }) => (clipboard = text));
on("registers", ({ registers: r }) => registers.take(r));
let pullTimer: ReturnType<typeof setTimeout> | undefined;
on("remote-head", ({ commit: head, who }) => {
  remoteHead = head;
  if (head === commit) return;
  clearTimeout(pullTimer);
  // after a short wait, since edits come in bursts; a save running now may be what moved it
  pullTimer = setTimeout(() => void enqueue(async () => {
    if (remoteHead && remoteHead !== commit) await pullNow(false, who ?? "The server");
  }), 400);
});
on("build-log", ({ log }) => {
  problems = parseLog(log);
  for (const f of files.values()) showProblems(f);
  tell({ type: "problems", problems });
});
on("goto", ({ file, line, col }) => goTo(file, line, col));
on("select-source", (t) => {
  pdfPending = null;
  openFile(t.file);
  if (current?.path !== t.file) return;
  current.editor.selectVisual({ line: t.from.line - 1, ch: t.from.col }, { line: t.to.line - 1, ch: t.to.col }, t.mode);
  mirror = markOf(t.file, current.editor.vim, t);
  if (t.note) message(t.note);
  report();
});

// ------------------------------------------------------------------ a selection made in the PDF

/** The visual selection the PDF put here, to drop it with the PDF's if nobody touched it. */
let mirror: MirrorMark | null = null;
/** A PDF selection the editor couldn't show (insert mode, a : line): the chat still sends it. */
let pdfPending: SourceSelection | null = null;

on("mirror-source", (t) => {
  const v = current?.editor.vim;
  if (v && !canMirror(v)) {
    pdfPending = t;
    mirror = null;
    return report();
  }
  pdfPending = null;
  openFile(t.file, false);
  if (current?.path !== t.file) return report();
  current.editor.selectVisual({ line: t.from.line - 1, ch: t.from.col }, { line: t.to.line - 1, ch: t.to.col }, t.mode);
  mirror = markOf(t.file, current.editor.vim, t);
  report();
});
on("selection-cleared", () => {
  pdfPending = null;
  const v = current?.editor.vim;
  if (stillMirrored(mirror, current?.path, v)) v!.feed("<Esc>");
  mirror = null;
  report();
});
on("find", (op) => {
  if (op.op === "close") return void search.end(op.commit);
  if (!search.open) return;
  switch (op.op) {
    case "query":
      search.setOptions({ matchCase: op.matchCase, useRegex: op.regex });
      return tellFind(search.setQuery(op.query));
    case "step":
      return tellFind(search.step(op.next));
    case "replace":
      return tellFind(search.replaceOne(op.with));
    case "replace-all":
      return tellFind(search.replaceAll(op.with));
    case "history": {
      const q = search.history(op.up);
      if (q !== null) tellFind(search.status, q);
    }
  }
});
on("latch-scroll", ({ file, line }) => {
  if (current?.path === file) current.editor.glideToLine(line, 0.3);
});

/** For the palette: lines with this text in any file, as it is in the editor. Lower case ignores case. */
function searchAll(query: string, limit: number): { file: string; line: number; text: string }[] {
  const out: { file: string; line: number; text: string }[] = [];
  const fold = query === query.toLowerCase();
  for (const file of query ? projectFiles() : []) {
    const lines = textOf(file)!.split("\n");
    for (let i = 0; i < lines.length; i++) {
      if (!(fold ? lines[i].toLowerCase() : lines[i]).includes(query)) continue;
      out.push({ file, line: i + 1, text: lines[i].trim().slice(0, 200) });
      if (out.length >= limit) return out;
    }
  }
  return out;
}
/** The main file first, then the rest by name; not the files TeX dojo keeps for itself. */
const projectFiles = () =>
  Object.keys(texts)
    .filter((p) => !p.startsWith(".texdojo/"))
    .sort((a, b) => Number(b === doc?.main) - Number(a === doc?.main) || a.localeCompare(b));

/** For the palette's detail pane: the lines around one, or a file's first. */
function excerpt(path: string, line: number): { from: number; text: string; lines: number } | null {
  const lines = textOf(path)?.split("\n");
  if (!lines) return null;
  const from = Math.max(1, line - 8);
  return { from, text: lines.slice(from - 1, from + 27).map((l) => l.slice(0, 300)).join("\n"), lines: lines.length };
}

/** For Swift, which awaits the answer: saves everything and names what could not be saved. */
async function saveAll(auto = false): Promise<string[]> {
  if (hasUnsaved()) await (auto ? autosave.flush() : save());
  return [...dirtyFiles().map((f) => f.path), ...(comments.dirty ? ["comments"] : [])];
}
/** The selected text and where it is, for a message to Claude. */
function selected() {
  const v = current?.editor.vim;
  if (!v?.mode.startsWith("visual") && pdfPending) {
    const f = files.get(pdfPending.file);
    return chatSelection(pdfPending, textOf(pdfPending.file) ?? null, !!f && isDirty(f));
  }
  const at = selection();
  if (!at || !v || !current) return null;
  const pdfText = at.approximate && stillMirrored(mirror, current.path, v) ? mirror.sel.pdfText : undefined;
  return { ...at, text: v.rangeText(v.visualRange()).text, unsaved: isDirty(current), pdfText };
}
/** `_text` is for mac/Sources/Gate.swift, which checks what typing did. */
Object.assign((window as unknown as { texdojo: object }).texdojo, { _saveAll: saveAll, _selected: selected, _pull: () => pull(true), _search: searchAll, _excerpt: excerpt, _unsavedTexts: () => Object.fromEntries(dirtyFiles().map((f) => [f.path, f.editor.text])), _text: () => current?.editor.text ?? "" });
window.addEventListener("blur", () => void autosave.flush());

followSystemTheme();

tell({ type: "ready" });
report();
