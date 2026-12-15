// The app shell: documents from the server, the source and PDF panes, the build drawer,
// the Claude panel, palettes and the status line.

import "./chrome-init.js";
import type { Board, Bridge, BuildBy, NewBoard, SnippetInfo, DocEvent, DocumentInfo, OpenedDocument, Prefs, Session, StreamEvent, ThemePref, UpdateState, Version, Volume } from "../shared/types.js";
import { byEx, byLeader, COMMANDS, keysOf, type Pane } from "../shared/commands.js";
import { SourceEditor } from "./editor.js";
import { conflictAt, firstConflict, MARK_OURS, MARK_SEP, MARK_THEIRS, merge3, pickSide } from "../shared/merge.js";
import type { VimEngine } from "../vim/engine.js";
import { parseLog, relPath, type Diagnostic } from "./log.js";
import { PdfPane, renderForPrint, type PdfContextMenu, type SnippetAction, type SourceSelection } from "./pdf.js";
import { newSnippet, parseSnippets, snippetAtLine, snippetBody } from "../shared/snippets.js";
import { boardName, boardPath, deleteSnippet, duplicateSnippet, findSnippet, freeTitle, isBoardPath, keepOnly } from "../shared/boards.js";
import { pdfFileName } from "../shared/names.js";
import { boardsIn, foldHistory } from "../shared/history.js";
import { Home } from "./home.js";
import { SettingsView, updateLine } from "./settings.js";
import { SearchTab } from "./search.js";
import { buildOutline, OutlinePanel } from "./outline.js";
import { EX_NAMES } from "../vim/ex.js";
import { Comments, COMMENTS_PATH, type Thread } from "./comments.js";
import { ChatPanel, selectionLabel, withSelection, type EditorSelection } from "./chat.js";
import { ChatBox } from "./chatbox.js";
import { LeaderOverlay } from "./leader.js";
import { classApi, cone, Workshop } from "./classes.js";
import type { DocClass } from "../shared/types.js";
import type { ChangeSet, Text } from "@codemirror/state";

declare global {
  interface Window {
    texdojo: Bridge;
    texdojoCommands: { on(cb: (cmd: string) => void): void; onQuit(check: () => string[], save: () => Promise<boolean>): void };
  }
}

const td = window.texdojo;
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const h = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...kids: (Node | string | null | undefined | false)[]) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    else if (k === "class") el.className = String(v);
    else if (k === "text") el.textContent = String(v);
    else el.setAttribute(k, String(v));
  }
  for (const c of kids) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
};

// ------------------------------------------------------------------ state

interface OpenFile {
  path: string;
  saved: string;
  editor: SourceEditor;
  el: HTMLDivElement;
}

const S = {
  prefs: null as unknown as Prefs,
  doc: null as DocumentInfo | null,
  commit: "",
  files: new Map<string, OpenFile>(),
  texts: {} as Record<string, string>,
  binary: [] as string[],
  current: null as OpenFile | null,
  diagnostics: [] as Diagnostic[],
  log: "",
  building: false,
  buildState: "none" as "none" | "running" | "ok" | "failed",
  builtAt: 0,
  focus: "source" as "source" | "pdf" | "agent",
  drawerTab: "problems" as "problems" | "history" | "review",
  /** The preview pane's tab: the PDF (the document's, a board's or a chat turn's) or the build log. */
  previewTab: "pdf" as "pdf" | "log" | "figure" | "specimen",
  /** The classes the open document uses (for the live chips). */
  docClasses: [] as DocClass[],
  /** :set noconstruction: the class-document look off. */
  construction: localStorage.getItem("texdojo.construction") !== "off",
  /** A chat turn's PDF, open as a preview tab until closed; `draft` for Claude's build of a turn still going. */
  turnTab: null as { rev: string; label: string; draft?: boolean } | null,
  /** Claude's builds as the change feed reported them, oldest first (the last few). */
  agentBuilds: [] as AgentBuild[],
  /** The page (or board snippet) Claude last looked at. */
  claudeView: null as ClaudeView | null,
  /** Follow Claude (␣F): show its builds and scroll to the page it looks at. */
  followClaude: true,
  /** When following last (re)started: a scroll or click in the PDF after it pauses following. */
  followFrom: 0,
  /** Edit in place: the figure being edited in the document, previewed alone from its live board. */
  live: null as { file: string; board: string; what: string } | null,
  drawerOpen: false,
  message: "",
  messageKind: "info" as "info" | "error",
  agentOpen: false,
  sideTab: "claude" as "claude" | "comments",
  sessions: [] as Session[],
  session: null as Session | null,
  review: null as { session: Session | null; title: string; diff: string } | null,
  /** A chat turn's PDF shown in the PDF pane instead of the document's last build. */
  turnPdf: null as string | null,
  volumes: [] as Volume[],
  /** main's tip as the change feed last told it, and who moved it. */
  remoteHead: null as string | null,
  remoteEditor: null as string | null,
  /** Open files whose last reload left conflict markers. */
  conflicts: [] as string[],
  /** The pull in flight (pulls run one at a time) and the save in flight. */
  pulling: Promise.resolve() as Promise<void>,
  saving: Promise.resolve() as Promise<unknown>,
  /** What the last save did, for the status line. */
  saveState: "saved" as "saved" | "saving" | "failed",
  /** :set noautosave for one document, by id. */
  autosaveOff: new Set<string>(),
};

/** A build Claude (or TeX dojo, for Claude) started, as the change feed told it. */
interface AgentBuild {
  id: string;
  commit: string;
  by: BuildBy;
  onMain: boolean;
  status: string;
  error?: string;
  started: number;
  ended?: number;
}

interface ClaudeView {
  by: BuildBy;
  commit?: string;
  page?: number;
  board?: string;
  snippet?: string;
  at: number;
}

/** One register set shared by every file's engine. */
const sharedRegisters = new Map();

let pdf: PdfPane;
let chats: ChatPanel;
let chatBox: ChatBox;
let home: Home;
let settings: SettingsView;
let search: SearchTab;
let outline: OutlinePanel;
let leader: LeaderOverlay;
let workshop: Workshop;
const comments = new Comments();
let me = "Lenny";
let update: UpdateState = { phase: "idle", current: "" };
let updateToken = false;

// ------------------------------------------------------------------ boot

async function boot() {
  S.prefs = await td.getPrefs();
  applyTheme();
  leader = new LeaderOverlay(document.getElementById("app")!);
  leader.delay = S.prefs.leaderDelay ?? 1000;
  // Match system: the main process sets themeSource, so this fires when macOS switches
  systemDark.addEventListener("change", () => applyTheme());
  settings = new SettingsView(document.getElementById("app")!, {
    prefs: () => S.prefs,
    set: async (p) => {
      S.prefs = await td.setPrefs(p);
      if (p.theme) applyTheme();
      if (p.leaderDelay !== undefined) leader.delay = p.leaderDelay;
      if (p.labelKeys) for (const v of [chatBox.vim, ...[...S.files.values()].map((f) => f.editor.vim)]) v.labelKeys = p.labelKeys;
      if (p.displayJk !== undefined) for (const v of [chatBox.vim, ...[...S.files.values()].map((f) => f.editor.vim)]) v.displayJk = p.displayJk;
      if (p.latch !== undefined && pdf.latched !== p.latch) {
        pdf.latched = p.latch;
        renderPdfInfo();
      }
    },
    close: () => hideSettings(),
    update: () => update,
    hasUpdateToken: () => updateToken,
    setUpdateToken: async (t) => {
      try {
        update = await td.setUpdateToken(t);
        updateToken = !!t.trim();
        message(t.trim() ? "GitHub token saved; checking for updates" : "GitHub token removed; updates are off");
      } catch (e) {
        message((e as Error).message, "error");
      }
    },
    checkForUpdates: () => checkForUpdates(),
    installUpdate: () => restartToUpdate(),
  });
  [update, updateToken] = await Promise.all([td.updateState(), td.hasUpdateToken()]);
  td.onUpdate(onUpdate);
  renderUpdatePill();
  pdf = new PdfPane($("pdf-host"), {
    sourceOf: (file) => S.files.get(file)?.editor.text ?? S.texts[file] ?? null,
    onReverse: (t) => {
      openFile(t.file).then(() => {
        const f = S.current;
        if (!f) return;
        f.editor.goto(t.line - 1, t.col ?? f.editor.vim.doc.firstNonBlank(t.line - 1), true);
        setFocus("source");
        if (t.approximate) message("Approximate: no word spacing to read here", "info");
      });
    },
    onSelectSource: (t) => showSelectionInEditor(t),
    onContextMenu: (m) => void previewMenu(m),
    clipboardWrite: (t) => td.clipboardWrite(t),
    onLatchScroll: (file, line) => {
      const f = S.current;
      if (!f || f.path !== file) return;
      f.editor.glideToLine(line, 0.3);
    },
    onStatus: renderPdfInfo,
    onSnippetAction,
  });
  pdf.latched = S.prefs.latch;
  pdf.onTab = (d) => stepTab(d);
  workshop = new Workshop({
    td,
    doc: () => S.doc,
    message: (t, k) => message(t, k),
    showPdf: async (bytes) => {
      if (S.previewTab !== "specimen") return;
      if (shownView !== "specimen") leaveView();
      if (bytes) {
        await pdf.load(bytes, null, snapshotSources());
        restoreView(`specimen:${workshop.specimen}:${workshop.variant}`);
      } else pdf.clear();
      renderPreview();
    },
    onSpecimenTab: () => S.previewTab === "specimen",
    pickSpecimenTab: () => {
      S.previewTab = "specimen";
      S.turnPdf = null;
      renderPreview();
      void workshop.show();
    },
    openFile: (path, line) => {
      void openFile(path).then(() => {
        S.current?.editor.goto(line - 1, 0, true);
        setFocus("source");
      });
    },
    save: () => save(),
    askClaude: async (prompt) => {
      if (!(S.agentOpen && S.sideTab === "claude")) toggleSidebar("claude", true);
      await chats.send(prompt).catch((err) => message(`Claude: ${err.message}`, "error"));
    },
    rerender: () => render(),
  });
  $("pdf-pane").insertBefore(workshop.bar, $("pdf-host"));
  home = new Home(document.getElementById("app")!, {
    td,
    open: (id) => openDocument(id).catch((e) => message(`Open failed: ${e.message}`, "error")),
    hasDocument: () => !!S.doc,
    backToEditor: () => hideHome(),
    message: (t, k) => message(t, k),
    serverLabel: () => serverLabel,
    lastDocument: () => S.prefs.lastDocument,
    exportDoc: (d, what) => exportDoc(what, d),
    renamed: (d) => {
      if (S.doc?.id !== d.id) return;
      S.doc = { ...S.doc, ...d };
      document.title = S.doc.title;
      render();
    },
  });
  search = new SearchTab(
    $("panes"),
    () => {
      const panes = $("panes").getBoundingClientRect();
      const src = $("source-pane").getBoundingClientRect();
      const em = parseFloat(getComputedStyle(document.body).fontSize) || 13;
      return { left: src.right - panes.left, top: 34 + Math.round(1.5 * em) };
    },
    () => renderStatus(),
    (t, k) => message(t, k),
  );
  outline = new OutlinePanel($("source-pane"), {
    textOf: (p) => S.files.get(p)?.editor.text ?? S.texts[p],
    main: () => S.doc?.main ?? null,
    files: () => ({ text: Object.keys(S.texts), binary: S.binary }),
    currentFile: () => S.current?.path ?? null,
    cursorLine: () => S.current?.editor.vim.cursor.line ?? 0,
    isDirty: (p) => {
      const f = S.files.get(p);
      return !!f && f.editor.text !== f.saved;
    },
    pageOf: (file, line) => pdf.pageOf(file, line),
    dragOut: (p) => dragOut(p),
    jump: (file, line) => {
      closeOutline();
      openFile(file).then(() => S.current?.editor.goto(line, S.current.editor.vim.doc.firstNonBlank(line), true));
    },
    openFile: (p) => {
      closeOutline();
      openFile(p);
    },
    close: () => closeOutline(),
    volumes: () => S.volumes,
    attachVolume: () => attachVolume(),
    ejectVolume: (name) => ejectVolume(name),
    addFiles: () => addFilesDialog(),
  });
  td.onDocEvent(onDocEvent);
  td.onVolumes((doc, vols) => {
    if (doc !== S.doc?.id) return;
    S.volumes = vols;
    outline.refreshFiles();
  });
  chats = new ChatPanel({
    td,
    doc: () => S.doc,
    message: (t, k) => message(t, k),
    pull: () => pull(),
    flush: () => flushAutosave(),
    showTurnPdf: (rev, banner) => showTurnPdf(rev, banner),
    showDiff: (title, diff) => {
      S.review = { session: null, title, diff };
      openDrawer("review");
    },
    review: (s) => reviewSession(s),
    sendBox: () => {
      chatBox.submit();
      chatBox.focus();
    },
    attach: () => void attachVolume(),
    focusBox: () => setFocus("agent"),
    focusSource: () => setFocus("source"),
    render: () => {
      renderAgent();
      renderTabs();
    },
  });
  chatBox = new ChatBox(
    $("agent-input"),
    {
      // Claude starts from what is on screen: unsaved edits go to the server first
      send: (t) => {
        const text = withSelection(t, editorSelection());
        return flushAutosave()
          .then(() => chats.send(text))
          .catch((err) => message(`Claude: ${err.message}`, "error"));
      },
      leave: () => setFocus("source"),
      interrupt: () => {
        if (!chats.live()) return false;
        chats.interrupt().catch((err) => message(`Interrupt failed: ${err.message}`, "error"));
        return true;
      },
      onState: () => renderStatus(),
      message: (t, k) => message(t, k),
      clipboardRead: () => td.clipboardRead(),
      clipboardWrite: (t) => td.clipboardWrite(t),
      exCommand: (cmd, args, bang) => exCommand(cmd, args, bang),
    },
    S.prefs.vimrc,
  );
  installCommandKeys(chatBox.vim, "agent");
  wireUi();
  wireDrop();
  const c = await td.connection();
  if (!c.connected) showLogin(c.error);
  else {
    serverLabel = c.url.replace(/^https?:\/\//, "");
    me = c.name ?? me;
    message(`Connected to ${c.url} as ${c.name}`);
    showHome("welcome");
  }
  render();
}

let serverLabel = "";

// ------------------------------------------------------------------ export and drag out

/** The editor's unsaved text, so exports and drags carry what the editor shows. */
function unsavedTexts(): Record<string, string> {
  const t: Record<string, string> = {};
  for (const f of dirtyFiles()) t[f.path] = f.editor.text;
  return t;
}

/** Exports the document picked in the documents view, else the open one. */
async function exportDoc(what: "pdf" | "zip" | "folder", d?: DocumentInfo | null) {
  const doc = d ?? home.selected() ?? S.doc;
  if (!doc) return message("Open or select a document to export", "error");
  const mine = doc.id === S.doc?.id;
  const label = what === "pdf" ? "PDF" : "source";
  try {
    message(`Exporting the ${label} of ${doc.title}…`);
    const path = await td.exportDoc(doc.id, what, mine && what !== "pdf" ? unsavedTexts() : undefined);
    if (!path) return message("Export cancelled");
    const note = mine && what === "pdf" && hasUnsaved() ? " (the last build: unsaved edits are not in it)" : "";
    message(`Saved the ${label} to ${path.replace(/^\/Users\/[^/]+/, "~")}${note}`);
  } catch (e) {
    message(`Export failed: ${(e as Error).message}`, "error");
  }
}

/** Print resolution: sharp text on a laser printer, and a page PNG of a few hundred KB. */
const PRINT_DPI = 300;
let printing = false;

/** Prints the PDF on screen (the last build, or the version or turn being looked at). */
async function printPdf() {
  if (printing) return message("Already getting the pages ready to print");
  const doc = S.doc;
  const data = doc ? await pdf.data() : null;
  if (!doc || !data) return message(doc ? "There is no PDF to print yet: build it first (␣b)" : "Open a document to print its PDF", "error");
  printing = true;
  try {
    const pages = await renderForPrint(data, PRINT_DPI, (n, of) => message(`Getting page ${n} of ${of} ready to print…`));
    message("Printing…");
    const done = await td.print(doc.title, pages);
    const note = S.turnPdf ? " (the version on screen)" : hasUnsaved() ? " (the last build: unsaved edits are not in it)" : "";
    message(done ? `Sent ${doc.title} to the printer${note}` : "Print cancelled");
  } catch (e) {
    message(`Print failed: ${(e as Error).message}`, "error");
  } finally {
    printing = false;
  }
}

function dragOut(path: string) {
  if (!S.doc) return;
  const f = S.files.get(path);
  td.dragOut(S.doc.id, [path], f ? { [path]: f.editor.text } : S.texts[path] !== undefined ? { [path]: S.texts[path] } : {});
}

function showHome(view: "welcome" | "documents" | "classes", layout?: "thumbs" | "list") {
  if (search.open) search.close(false);
  closeOutline();
  home.show(view, layout);
}

function hideHome() {
  home.hide();
  refocus();
  render();
}

function showLogin(err?: string) {
  $("login").hidden = false;
  $("login-error").textContent = err ?? "";
  $<HTMLInputElement>("login-token").focus();
}

// ------------------------------------------------------------------ documents

async function openDocument(id: string) {
  // one window per document: if another window has it open, that window comes forward
  if (S.doc?.id !== id && (await td.focusIfOpen(id))) return;
  if (S.doc && S.doc.id !== id) await flushAutosave();
  if (dirtyFiles().length && S.doc && S.doc.id !== id && !confirm("Unsaved changes in this document will be lost. Open anyway?")) return;
  message("Opening…");
  const o = await td.open(id);
  home.hide();
  S.diagnostics = [];
  S.buildState = "none";
  S.log = "";
  S.review = null;
  S.session = null;
  S.agentBuilds = [];
  S.claudeView = null;
  pdf.setClaudeMark(null);
  S.turnPdf = null;
  S.turnTab = null;
  S.live = null;
  S.previewTab = "pdf";
  S.docClasses = [];
  pdf.clear();
  loadOpened(o, true);
  void workshop.load(true);
  void loadDocClasses();
  document.title = o.doc.title;
  td.watch(o.doc.id);
  S.prefs = await td.setPrefs({ lastDocument: o.doc.id });
  message(`${o.doc.title} at ${o.commit.slice(0, 7)}`);
  refreshOutputs();
  loadHistory();
  loadSessions();
  chats.load(o.doc.id);
  loadVolumes();
}

// ------------------------------------------------------------------ files: drop in, attach folders

async function loadVolumes() {
  if (!S.doc) return;
  try {
    S.volumes = await td.volumes(S.doc.id);
  } catch {
    S.volumes = [];
  }
  outline.refreshFiles();
}

async function attachVolume(path?: string) {
  if (!S.doc) return message("Open a document first", "error");
  try {
    const v = await td.attachVolume(S.doc.id, path);
    if (!v) return;
    message(`Attached ${v.name} read-only at /volumes/${v.name} (${v.files} files). It stays in step while the editor is open.`);
    await loadVolumes();
  } catch (e) {
    message(`Attach failed: ${(e as Error).message}`, "error");
  }
}

async function addFilesDialog() {
  if (!S.doc) return message("Open a document first", "error");
  const paths = await td.pickFiles();
  if (!paths.length) return;
  try {
    const r = await td.addFiles(S.doc.id, paths);
    if (!r.added.length) return;
    message(`Added ${r.added.length === 1 ? r.added[0] : `${r.added.length} files`} to the document`);
    await pull();
  } catch (e) {
    message(`Adding files failed: ${(e as Error).message}`, "error");
  }
}

async function ejectVolume(name: string) {
  if (!S.doc) return;
  try {
    await td.ejectVolume(S.doc.id, name);
    message(`Ejected ${name}`);
    await loadVolumes();
  } catch (e) {
    message(`Eject failed: ${(e as Error).message}`, "error");
  }
}

/**
 * Files dropped on the window: copied into the document as one commit. Dropped on a chat,
 * they go into that chat's session only. With ⌥ held, a dropped folder is attached
 * read-only instead of copied.
 */
function wireDrop() {
  const hasFiles = (e: DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].includes("Files");
  let target: HTMLElement | null = null;
  const mark = (el: HTMLElement | null) => {
    target?.classList.remove("drop-target");
    target = el;
    target?.classList.add("drop-target");
  };
  window.addEventListener("dragover", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer!.dropEffect = "copy";
    const overChat = !!(e.target as HTMLElement).closest?.("#agent") && S.sideTab === "claude" && !!chats.current;
    mark(overChat ? $("agent") : $("center"));
  });
  window.addEventListener("dragleave", (e) => {
    if (!e.relatedTarget) mark(null);
  });
  window.addEventListener("drop", async (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    const overChat = target === $("agent");
    mark(null);
    if (!S.doc) return message("Open a document first", "error");
    const paths = [...e.dataTransfer!.files].map((f) => td.pathForFile(f)).filter(Boolean);
    if (!paths.length) return;
    if (e.altKey && paths.length === 1) return attachVolume(paths[0]);
    try {
      if (overChat && chats.current) {
        const r = await td.addFiles(S.doc.id, paths, chats.current.session);
        message(`Copied ${r.added.length} file${r.added.length === 1 ? "" : "s"} into this chat's workspace only`);
      } else {
        const r = await td.addFiles(S.doc.id, paths);
        if (!r.added.length) return;
        message(`Added ${r.added.length === 1 ? r.added[0] : `${r.added.length} files`} to the document`);
        await pull();
      }
    } catch (err) {
      message(`Adding files failed: ${(err as Error).message}`, "error");
    }
  });
}

function loadOpened(o: OpenedDocument, fresh: boolean) {
  const keepCursor = new Map([...S.files].map(([p, f]) => [p, { ...f.editor.vim.cursor }]));
  const current = S.current?.path;
  if (fresh) {
    for (const f of S.files.values()) f.el.remove();
    S.files.clear();
    S.current = null;
  }
  S.doc = o.doc;
  S.commit = o.commit;
  S.texts = o.text;
  S.binary = o.binary;
  if (fresh || !comments.dirty) comments.load(o.text[COMMENTS_PATH]);
  else comments.saved = o.text[COMMENTS_PATH] ?? "";
  // files already open: take the server's text, merging it into unsaved edits
  const conflicted: string[] = [];
  for (const [p, f] of S.files) {
    const t = o.text[p];
    if (t === undefined || t === f.saved) continue;
    const m = merge3(f.saved, f.editor.text, t);
    f.editor.replaceAll(m.text);
    f.saved = t; // unsaved edits now diff against the server's text
    if (m.conflicts) conflicted.push(p);
  }
  S.conflicts = conflicted;
  const main = o.text[o.doc.main] !== undefined ? o.doc.main : Object.keys(o.text).find((p) => p.endsWith(".tex")) ?? Object.keys(o.text).find((p) => !p.startsWith(".texdojo/"));
  const target = (!fresh && current && o.text[current] !== undefined ? current : main) ?? null;
  if (target) openFile(target, keepCursor.get(target));
  render();
}

async function openFile(path: string, cursor?: { line: number; ch: number }) {
  path = relPath(path);
  if (S.current && S.current.path !== path) {
    void flushAutosave();
    if (chats?.touchedFiles().has(path)) message(`Claude is editing ${path} in a running turn: if you both change the same lines, Claude resolves it after the turn, keeping your text`);
  }
  let f = S.files.get(path);
  if (!f) {
    const text = S.texts[path];
    if (text === undefined) {
      message(`${path} is not a text file of this document`, "error");
      return;
    }
    const el = h("div", { class: "ed" }) as HTMLDivElement;
    $("editors").appendChild(el);
    const editor = new SourceEditor(el, editorCallbacks(() => f!), S.prefs.vimrc);
    editor.vim.registers = sharedRegisters;
    editor.setText(text, cursor);
    editor.view.scrollDOM.addEventListener("scroll", () => onSourceScroll(f!));
    editor.view.contentDOM.addEventListener("focus", () => setFocus("source", false));
    // a click in the text always takes focus back from the sidebar or the PDF, even when the
    // browser's focus never left the editor (the chat box can't take it while disabled)
    editor.view.dom.addEventListener("mousedown", () => S.focus !== "source" && setFocus("source", false), true);
    f = { path, saved: text, editor, el };
    S.files.set(path, f);
    installLeaderKeys(f);
  }
  if (S.current && S.current !== f) S.current.el.hidden = true;
  f.el.hidden = false;
  const viewWas = S.current ? (isBoardPath(S.current.path) ? S.current.path : "doc") : null;
  S.current = f;
  const viewNow = isBoardPath(path) ? path : "doc";
  if (viewWas !== null && viewWas !== viewNow && !S.turnPdf) void refreshOutputs();
  pdf.latchFile = path;
  applyDiagnostics();
  f.editor.focus();
  f.editor.render("center");
  render();
}

function editorCallbacks(file: () => OpenFile) {
  return {
    exCommand: (cmd: string, args: string, bang: boolean) => exCommand(cmd, args, bang),
    message: (t: string, k: "info" | "error") => message(t, k),
    onState: () => {
      renderStatus();
      // leaving insert mode shortens the wait to the pause delay
      const mode = file()?.editor.vim.mode;
      if (mode !== lastMode) {
        lastMode = mode;
        if (S.current === file()) scheduleAutosave();
      }
    },
    onChange: () => {
      renderDirty();
      scheduleAutosave();
    },
    option: (name: string, on: boolean) => setOption(name, on),
    onCursor: () => {
      if (S.current === file()) {
        renderStatus();
        markComments();
      }
    },
    onEdit: (changes: ChangeSet, before: Text) => {
      const f = file();
      if (!f || !comments.in(f.path).length) return;
      const after = f.editor.view.state.doc;
      comments.remap(f.path, (line, end) => {
        if (line > before.lines) return after.lines;
        const l = before.line(Math.max(1, line));
        return after.lineAt(changes.mapPos(end ? l.to : l.from, end ? -1 : 1)).number;
      });
      markComments();
    },
    openSearch: (forward: boolean) => {
      const f = file();
      if (!f) return false;
      search.show(f.editor, forward);
      return true;
    },
    clipboardRead: () => td.clipboardRead(),
    clipboardWrite: (t: string) => td.clipboardWrite(t),
  };
}

function dirtyFiles(): OpenFile[] {
  return [...S.files.values()].filter((f) => f.editor.text !== f.saved);
}

function hasUnsaved() {
  return dirtyFiles().length > 0 || comments.dirty;
}


// ------------------------------------------------------------------ snippet documents

function isSnippets(): boolean {
  return S.doc?.kind === "snippets";
}

/**
 * The snippets file the snippet commands work on, or null: a snippet document's main file.
 * (One place to widen when other files hold snippets too.)
 */
function snippetsPath(): string | null {
  if (inBoard()) return S.current!.path;
  return S.doc && isSnippets() ? S.doc.main : null;
}

/** The snippets file's editor, opened if it isn't. */
async function snippetsFile() {
  const path = snippetsPath();
  if (!path) return null;
  if (S.current?.path !== path) await openFile(path);
  return S.current?.path === path ? S.current : null;
}

/**
 * The snippet commands act on: the one whose page is in view when the PDF has focus, else the
 * one the cursor is in. Its source span (from the current text) and its page in the last build.
 */
function currentSnippet(): { line: number; end: number; title: string; page: number | null } | null {
  const path = snippetsPath();
  if (!path) {
    message("Snippet commands work in snippet documents (:NewSnippets makes one)", "error");
    return null;
  }
  const text = S.files.get(path)?.editor.text ?? S.texts[path] ?? "";
  const spans = parseSnippets(text);
  let line: number | null = null;
  if (S.focus === "pdf") {
    const sn = pdf.snippetOfPage(pdf.position().page);
    if (sn) line = sn.line;
  } else if (S.current?.path === path) line = S.current.editor.vim.cursor.line + 1;
  const span = line ? snippetAtLine(spans, line) : null;
  if (!span) {
    message(S.focus === "pdf" ? "No snippet on this page" : "Put the cursor in a snippet (or go to its page in the PDF)", "error");
    return null;
  }
  const built = pdf.snippets?.build.snippets.find((x) => x.line === span.line && x.title === span.title) ?? pdf.snippetAt(span.line);
  return { ...span, page: built?.page ?? null };
}

/** ␣s / :Snippet [title]: a new snippet after the current one, cursor in its body, insert mode. */
async function addSnippet(title: string) {
  if (!snippetsPath()) return void currentSnippet();
  const f = await snippetsFile();
  if (!f) return;
  const ed = f.editor;
  const r = newSnippet(ed.text, ed.vim.cursor.line + 1, title);
  ed.replaceRange(r.insert, { line: r.at, ch: 0 });
  setFocus("source", false);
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

function copySnippet() {
  const sn = currentSnippet();
  const path = snippetsPath();
  if (!sn || !path) return;
  const text = S.files.get(path)?.editor.text ?? S.texts[path] ?? "";
  const body = snippetBody(text, { line: sn.line, end: sn.end, title: sn.title });
  td.clipboardWrite(body + "\n");
  message(`Copied the LaTeX of ${sn.title || "the snippet"}`);
}

async function copySnippetImage() {
  const sn = currentSnippet();
  if (!sn) return;
  if (!sn.page) return message("This snippet has no page in the last build: build it first (␣b)", "error");
  const png = await pdf.pagePng(sn.page, 3);
  if (!png) return message("There is no PDF to copy from", "error");
  await td.copyImage(png);
  message(`Copied ${sn.title || "the snippet"} as an image${hasUnsaved() ? " (the last build: unsaved edits are not in it)" : ""}`);
}

async function exportSnippet() {
  const sn = currentSnippet();
  if (!sn || !S.doc) return;
  if (!sn.page) return message("This snippet has no page in the last build: build it first (␣b)", "error");
  try {
    const name = pdfFileName(sn.title || `${S.doc.title} - snippet`, S.doc.slug);
    const path = await td.exportSnippet(S.doc.id, sn.page, name, inBoard() ? boardName(S.current!.path) : undefined);
    if (!path) return message("Export cancelled");
    message(`Saved ${sn.title || "the snippet"} to ${path.replace(/^\/Users\/[^/]+/, "~")}`);
  } catch (e) {
    message(`Export failed: ${(e as Error).message}`, "error");
  }
}

/** :SendSnippet doc [file]: appends the snippet's LaTeX to another document (its main file by default). */
async function sendSnippet(args: string) {
  const sn = currentSnippet();
  if (!sn || !S.doc) return;
  const [key, file] = args.split(/\s+/).filter(Boolean);
  if (!key) return message("Usage: :SendSnippet <document short name> [file]", "error");
  const docs = await td.listDocuments();
  const target = docs.find((d) => d.slug === key || d.id === key) ?? docs.find((d) => d.title.toLowerCase() === key.toLowerCase());
  if (!target) return message(`No document ${key}`, "error");
  if (target.id === S.doc.id) return message("That is this document", "error");
  const src = snippetsPath()!;
  const text = S.files.get(src)?.editor.text ?? S.texts[src] ?? "";
  const body = snippetBody(text, { line: sn.line, end: sn.end, title: sn.title });
  const path = file || target.main;
  try {
    const r = await td.appendToDocument(target.id, path, body);
    message(`Added ${sn.title || "the snippet"} to the end of ${path} in ${target.title} (${r.commit.slice(0, 7)})`);
  } catch (e) {
    message(`Could not add it: ${(e as Error).message}`, "error");
  }
}


// ------------------------------------------------------------------ snippet boards

/** Whether the open file is a snippet board (`.snippets/<name>.tex`): the PDF pane shows its build. */
function inBoard(): boolean {
  return isBoardPath(S.current?.path);
}

/** Where ␣S on a board goes back to, and the board ␣s opens, per document. */
const boardMemo = new Map<string, { lastBoard?: string; back?: { path: string; line: number } }>();
function memo() {
  const id = S.doc?.id ?? "";
  let m = boardMemo.get(id);
  if (!m) boardMemo.set(id, (m = {}));
  return m;
}

/** The document's boards, as the server last listed them. */
let boards: Board[] = [];
async function loadBoards(): Promise<Board[]> {
  if (!S.doc) return [];
  try {
    boards = await td.boards(S.doc.id);
  } catch {
    boards = [];
  }
  return boards;
}

/** The figure a board is for, from its header line (as the file is now). */
function boardLink(path: string): { file: string; label: string | null; line: number; promoted: string | null } | null {
  const text = S.files.get(path)?.editor.text ?? S.texts[path] ?? "";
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
async function openBoard(name: string) {
  if (!S.doc) return;
  const path = boardPath(name);
  if (S.texts[path] === undefined && !S.files.has(path)) {
    await pull(false, true);
    if (S.texts[path] === undefined) return message(`There is no board ${name} (:Boards lists them)`, "error");
  }
  if (!inBoard() && S.current) memo().back = { path: S.current.path, line: S.current.editor.vim.cursor.line };
  await openFile(path);
}

/** ␣S off a board, :SnippetThis: a board for the figure at the cursor (or the selected lines). */
async function snippetThis(args: string, visual: boolean) {
  if (!S.doc) return;
  if (inBoard()) return boardBack();
  const f = S.current;
  if (!f || !f.path.endsWith(".tex")) return message("Put the cursor in a figure (or select the lines to try) in a .tex file", "error");
  if (isSnippets()) return message("This is a snippet document already: ␣s adds a snippet", "error");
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
  if (!(await save())) return;
  try {
    // a board already made for this figure opens instead of a second one
    if (!name) {
      const plan = await td.newBoard(S.doc.id, req, true);
      const l = plan.board.link;
      const have = (await loadBoards()).find((b) => b.link && l && b.link.file === l.file && (l.label ? b.link.label === l.label : b.link.line === l.line));
      if (have) {
        await openBoard(have.name);
        return message(`Opened board ${have.name}, already made for ${l?.label ?? "this figure"} (:SnippetThis <name> makes another)`);
      }
    }
    const r = await td.newBoard(S.doc.id, req);
    memo().back = { path: f.path, line: v.cursor.line };
    await pull(false, true);
    await loadBoards();
    await openFile(r.board.path);
    message(`New board ${r.board.name}${r.board.link ? ` for ${r.board.link.label ?? `the ${r.board.link.env} at line ${r.board.link.line}`}` : ""}: add \\snippet{title} variants, save to build; Promote puts one into the figure`);
    void buildBoardNow();
  } catch (e) {
    message(`No board: ${(e as Error).message}`, "error");
  }
}

/** ␣S on a board, :BoardBack: back to where ␣S was pressed, or the board's figure. */
async function boardBack() {
  const m = memo();
  if (inBoard()) {
    const link = boardLink(S.current!.path);
    const back = m.back && (!link || m.back.path === link.file) ? m.back : link ? { path: link.file, line: Math.max(0, link.line - 1) } : null;
    if (!back) return message("This board is not linked to a figure", "error");
    await openFile(back.path);
    S.current?.editor.goto(back.line, 0, true);
    setFocus("source");
  } else message("Not on a board (␣s opens the last one)");
}

/** ␣s outside snippet files: the last board of this document, or the first one. */
async function lastBoard() {
  if (!S.doc) return;
  const m = memo();
  const list = await loadBoards();
  const name = (m.lastBoard && list.some((b) => b.name === m.lastBoard) ? m.lastBoard : list[0]?.name) ?? null;
  if (!name) return message("This document has no snippet boards: ␣S on a figure makes one", "error");
  await openBoard(name);
}

async function listBoards() {
  const list = await loadBoards();
  if (!list.length) return message("This document has no snippet boards: ␣S on a figure makes one");
  openPalette(".snippets/");
  message(list.map((b) => `${b.name}${b.link?.label ? ` (${b.link.label})` : ""}: ${b.snippets.length} variant${b.snippets.length === 1 ? "" : "s"}`).join(" · "));
}

/** The variant a board command works on: `title` if given, else the current one. */
function boardSnippet(title: string): { line: number; end: number; title: string } | null {
  if (!inBoard()) {
    message("Board commands work on a snippet board (␣s opens one, ␣S makes one)", "error");
    return null;
  }
  if (title) {
    const sn = findSnippet(S.current!.editor.text, title);
    if (!sn) message(`No variant ${title} on this board`, "error");
    return sn;
  }
  return currentSnippet();
}

/** Puts new board text in the editor (undo brings the old back), saves and builds. */
async function rewriteBoard(text: string, line: number | null, note: string) {
  const f = S.current!;
  f.editor.replaceAll(text);
  if (line) f.editor.goto(line - 1, 0, true);
  renderDirty();
  message(note);
  await saveAndBuild();
}

async function dupSnippet(title: string, of?: { line: number; title: string }) {
  const sn = of ? findSnippet(S.current?.editor.text ?? "", String(of.title)) ?? boardSnippet("") : boardSnippet("");
  if (!sn) return;
  const text = S.current!.editor.text;
  const taken = parseSnippets(text).map((x) => x.title);
  const t = freeTitle(taken, title || `${sn.title || "Variant"} copy`);
  const r = duplicateSnippet(text, sn, t);
  await rewriteBoard(r.text, r.line + 1, `Duplicated ${sn.title || "the variant"} as ${t}`);
}

async function deleteVariant(title: string) {
  const sn = boardSnippet(title);
  if (!sn) return;
  await rewriteBoard(deleteSnippet(S.current!.editor.text, sn), null, `Deleted ${sn.title || "the variant"} (u brings it back)`);
}

async function keepOnlyVariant(title: string) {
  const sn = boardSnippet(title);
  if (!sn) return;
  await rewriteBoard(keepOnly(S.current!.editor.text, sn), null, `Kept only ${sn.title || "this variant"} (u brings the others back)`);
}

/** :Promote[!] [title]: the variant goes into the figure (the server commits it). */
async function promoteVariant(title: string, force: boolean) {
  const sn = boardSnippet(title);
  if (!sn || !S.doc) return;
  if (!(await save())) return;
  const name = boardName(S.current!.path);
  try {
    const r = await td.promote(S.doc.id, name, sn.title || String(parseSnippets(S.current!.editor.text).findIndex((x) => x.line === sn.line) + 1), force);
    await pull(false, true);
    message(`${r.message} (${(r.commit ?? "").slice(0, 7)}); build the document to see it there`);
    void buildBoardNow();
  } catch (e) {
    const m = (e as Error).message;
    message(/changed since/.test(m) ? `${m.split(". It is now")[0]}. :Promote! replaces it.` : `Promote failed: ${m}`, "error");
  }
}

async function deleteBoard(name: string) {
  if (!S.doc) return;
  const n = name || (inBoard() ? boardName(S.current!.path) : "");
  if (!n) return message("Usage: :BoardDelete <name> (or run it on the board)", "error");
  if (inBoard() && boardName(S.current!.path) === n) {
    S.current!.editor.replaceAll(S.files.get(S.current!.path)!.saved); // its unsaved edits go with it
    await boardBack().catch(() => {});
    if (inBoard()) await openFile(S.doc.main);
  }
  try {
    await td.deleteBoard(S.doc.id, n);
    const f = S.files.get(boardPath(n));
    if (f) {
      f.el.remove();
      S.files.delete(f.path);
    }
    if (memo().lastBoard === n) memo().lastBoard = undefined;
    await pull(false, true);
    await loadBoards();
    message(`Deleted board ${n} (its history keeps it)`);
  } catch (e) {
    message(`Could not delete board ${n}: ${(e as Error).message}`, "error");
  }
}

/** :Variants [n] [what]: asks Claude in the chat for more variants on this board. */
async function askVariants(args: string, of?: { title: string; current?: boolean }) {
  if (!S.doc) return;
  if (!inBoard()) return message("Open a board first (␣s, or ␣S on a figure)", "error");
  const path = S.current!.path;
  const name = boardName(path);
  const m = args.trim().match(/^(\d+)?\s*(.*)$/)!;
  const n = Number(m[1] ?? 3);
  const what = m[2]?.trim();
  if (!(await save())) return;
  const link = boardLink(path);
  const base = of && !of.current && of.title ? `, starting from the variant "${of.title}"` : "";
  const fig = link ? `${link.label ?? "the figure"} in ${link.file}` : "this board";
  const prompt = `On snippet board ${name} (${path}: variants of ${fig}), add ${n} new variant${n === 1 ? "" : "s"}${base}${what ? `: ${what}` : ", each trying a different idea"}. Add them as new \\snippet{short title} blocks at the end of the board; don't change the document itself or the existing variants. Then build with \`texdojo board build ${name}\`, look at the pages, and fix any variant with errors.`;
  if (!(S.agentOpen && S.sideTab === "claude")) toggleSidebar("claude", true);
  message(`Asked Claude for ${n} variant${n === 1 ? "" : "s"} on board ${name}: they show here when its turn builds the board`);
  await chats.send(prompt).catch((err) => message(`Claude: ${err.message}`, "error"));
}

/** ]s-style moves between snippets, by ex command and from the PDF. */
function stepSnippet(dir: 1 | -1) {
  const path = snippetsPath();
  if (!path) return message("Not in a snippet document or board", "error");
  const f = S.files.get(path);
  const spans = parseSnippets(f?.editor.text ?? S.texts[path] ?? "");
  if (!spans.length) return message("No snippets yet");
  let line: number;
  if (S.focus === "pdf") line = pdf.snippetOfPage(pdf.position().page)?.line ?? 0;
  else line = (f?.editor.vim.cursor.line ?? 0) + 1;
  const cur = spans.findIndex((s) => s.line <= line && line <= s.end);
  const i = cur < 0 ? (dir > 0 ? spans.findIndex((s) => s.line > line) : spans.length - 1) : cur + dir;
  const to = spans[Math.max(0, Math.min(spans.length - 1, i < 0 ? 0 : i))];
  f?.editor.goto(to.line - 1, 0, S.focus !== "pdf");
  const page = pdf.snippetAt(to.line)?.page;
  if (page) pdf.showPage(page);
}

/** A button over a board page or on its bar. */
function onSnippetAction(action: SnippetAction, sn: SnippetInfo | null, arg?: string) {
  const title = sn?.title ?? "";
  const at = sn && !sn.current ? sn.line : null;
  const run = async () => {
    if (at && S.current) S.current.editor.goto(at - 1, 0); // board commands act on the cursor's variant
    switch (action) {
      case "promote":
        return promoteVariant(title || String(sn ? parseSnippets(S.current!.editor.text).findIndex((x) => x.line === sn.line) + 1 : ""), false);
      case "duplicate":
        return dupSnippet("");
      case "variants":
        return askVariants("", sn ?? undefined);
      case "copy":
        S.focus = "source";
        return copySnippet();
      case "delete":
        return deleteVariant("");
      case "back":
        return boardBack();
      case "open-board":
        return arg ? openBoard(arg) : undefined;
      case "new-board":
        return newEmptyBoard();
      case "delete-board":
        return deleteBoard("");
    }
  };
  run().catch((e) => message(String((e as Error).message ?? e), "error"));
}

async function newEmptyBoard() {
  if (!S.doc) return;
  if (!(await save())) return;
  try {
    const r = await td.newBoard(S.doc.id, {});
    await pull(false, true);
    await loadBoards();
    await openFile(r.board.path);
    message(`New empty board ${r.board.name}: add \\snippet{title} blocks, save to build`);
  } catch (e) {
    message(`No board: ${(e as Error).message}`, "error");
  }
}

/** Builds the open board (the saved head), like build() for the document. */
async function buildBoardNow() {
  if (!S.doc || !inBoard()) return;
  if (S.building) return;
  const name = boardName(S.current!.path);
  S.building = true;
  S.buildState = "running";
  S.log = "";
  const sources = snapshotSources();
  const id = `b${++streamSeq}`;
  const t0 = performance.now();
  let exit: number | null = null;
  let err: string | null = null;
  streams.set(id, (ev) => {
    if (ev.type === "log") {
      S.log += ev.text;
      if (S.previewTab === "log") renderLogLive();
    } else if (ev.type === "done") exit = ev.exit_code;
    else if (ev.type === "error") err = ev.message;
  });
  renderBuild();
  try {
    await td.buildBoard(S.doc.id, name, id);
  } finally {
    streams.delete(id);
    S.building = false;
  }
  const secs = ((performance.now() - t0) / 1000).toFixed(1);
  if (err) {
    S.buildState = "failed";
    message(`Board build: ${err}`, "error");
  } else {
    S.buildState = exit === 0 ? "ok" : "failed";
    message(exit === 0 ? `Built board ${name} in ${secs} s` : exit === null ? "Board build stopped at the time limit" : `Board build failed (exit ${exit}): the log has why (␣l)`, exit === 0 ? "info" : "error");
  }
  S.builtAt = Date.now();
  await refreshOutputs(sources);
  const sb = pdf.snippets?.build;
  if (!err && sb) {
    const bad = sb.snippets.filter((x) => x.errors.length).length;
    if (bad || sb.errors.length) message(`Built board ${name} in ${secs} s; ${bad ? `${bad} variant${bad > 1 ? "s have" : " has"} errors` : "the setup has errors"} (shown under ${bad ? "them" : "the bar"})`, "error");
  }
  renderBuild();
}

/** The PDF pane's reading position for each view (the document, each board), kept across switches. */
const viewPos = new Map<string, { page: number; y: number }>();
let shownView = "";

/** The board's build in the PDF pane (null when it has none yet). */
async function loadBoardOutputs(sources: Record<string, string>): Promise<boolean> {
  if (!S.doc || !inBoard()) return false;
  const path = S.current!.path;
  const name = boardName(path);
  memo().lastBoard = name;
  const o = await td.boardOutputs(S.doc.id, name);
  if (!boards.some((b) => b.name === name)) await loadBoards();
  if (!o.pdf || !o.snippets) return false;
  const link = boardLink(path);
  const view = `board:${name}`;
  await pdf.load(o.pdf, o.synctex, sources, {
    build: o.snippets,
    file: path,
    board: {
      name,
      linkText: link ? `${link.label ?? `the figure at line ${link.line}`} in ${link.file}` : null,
      promoted: link?.promoted ?? null,
      boards: boards.map((b) => b.name),
    },
  });
  restoreView(view);
  return true;
}

/** Called after a load: back to where this view was last read. */
function restoreView(view: string) {
  if (view !== shownView) {
    const p = viewPos.get(view);
    if (p) pdf.restorePosition(p);
    else if (view.startsWith("board:")) pdf.scroller.scrollTop = 0; // the bar and the Current tile
  }
  shownView = view;
}

/** Remembers where the view on screen was read, before another replaces it. */
function leaveView() {
  if (shownView) viewPos.set(shownView, pdf.position());
}

// ------------------------------------------------------------------ save & build

/**
 * Saves edited files to the server as one commit. Saves run one at a time. A manual save
 * (`:w`, ⌘Q) refuses while any file has conflict markers; an autosave skips those files and
 * saves the rest, quietly, folding into the server's rolling autosave commit.
 */
function save(auto = false): Promise<boolean> {
  const p = S.saving.then(() => saveNow(auto), () => saveNow(auto));
  S.saving = p.catch(() => {});
  return p;
}

async function saveNow(auto: boolean): Promise<boolean> {
  if (!S.doc) return false;
  await S.pulling;
  const doc = S.doc;
  const dirty = dirtyFiles();
  const marked = dirty.filter((f) => firstConflict(f.editor.text) >= 0);
  if (marked.length && !auto) {
    const f = marked[0];
    openFile(f.path);
    f.editor.goto(firstConflict(f.editor.text), 0, true);
    message(`${marked.map((f) => f.path).join(", ")} still ha${marked.length > 1 ? "ve" : "s"} conflict markers from a reload: keep the lines you want, delete the markers, then save`, "error");
    return false;
  }
  const ready = dirty.filter((f) => !marked.includes(f));
  const cdirty = comments.dirty;
  if (!ready.length && !cdirty) return !marked.length;
  const files: Record<string, string> = {};
  for (const f of ready) files[f.path] = f.editor.text;
  const cjson = cdirty ? comments.serialize() : null;
  if (cjson !== null) files[COMMENTS_PATH] = cjson;
  const names = [...ready.map((f) => f.path), ...(cdirty ? ["comments"] : [])];
  S.saveState = "saving";
  renderDirty();
  try {
    if (!auto) message("Saving…");
    const r = await td.save(doc.id, files, [], `Edit ${names.join(", ")}`, { autosave: auto });
    if (S.doc?.id !== doc.id) return true;
    for (const f of ready) {
      f.saved = files[f.path];
      S.texts[f.path] = files[f.path];
    }
    if (cjson !== null) {
      comments.saved = cjson;
      S.texts[COMMENTS_PATH] = cjson;
    }
    S.commit = r.commit;
    S.saveState = "saved";
    autosaveRetry = 0;
    if (!auto) message(r.committed ? `Saved ${names.length} file${names.length > 1 ? "s" : ""} as ${r.commit.slice(0, 7)}` : "Nothing to save");
    // the server merged this save with newer changes: bring them into the editor
    if (r.merged) await pull(false, true);
    if (S.live && r.committed) void buildLive();
    if (!auto || (S.drawerOpen && S.drawerTab === "history")) loadHistory();
    render();
    return !marked.length;
  } catch (e) {
    const msg = String((e as Error).message ?? e);
    S.saveState = "failed";
    if (/409|head|base|pull|clash/i.test(msg)) {
      if (!auto) message("The server has newer changes that clash with your edits: reloading them into your edits", "error");
      S.saveState = "saved";
      await pull(false, true);
    } else {
      if (!auto) message(`Save failed: ${msg}`, "error");
      else retryAutosave();
    }
    renderDirty();
    return false;
  }
}

// ------------------------------------------------------------------ autosave
//
// Edits reach the server a second or two after each pause, so Claude, MCP edits and builds
// always start from what is on screen. Also at once when focus leaves the text, on a file or
// document switch, when the window loses focus, and before a chat message or a build.

const AUTOSAVE_PAUSE_MS = 1000;
const AUTOSAVE_TYPING_MS = 2000;
const AUTOSAVE_CAP_MS = 15_000;
let autosaveTimer: ReturnType<typeof setTimeout> | undefined;
let autosaveSince = 0;
let autosaveRetry = 0;
let lastMode: string | undefined;

function autosaveOn(): boolean {
  return !!S.doc && S.prefs?.autosave !== false && !S.autosaveOff.has(S.doc.id);
}

/** Restarts the wait after an edit: shorter in normal mode, capped while typing nonstop. */
function scheduleAutosave() {
  clearTimeout(autosaveTimer);
  if (!autosaveOn() || !hasUnsaved()) {
    autosaveSince = 0;
    return;
  }
  const now = Date.now();
  if (!autosaveSince) autosaveSince = now;
  const v = S.current?.editor.vim;
  const typing = v?.mode === "insert" || v?.mode === "replace";
  const wait = Math.max(0, Math.min(typing ? AUTOSAVE_TYPING_MS : AUTOSAVE_PAUSE_MS, autosaveSince + AUTOSAVE_CAP_MS - now));
  autosaveTimer = setTimeout(() => void flushAutosave(), wait);
}

/** Saves now if autosave is on and anything is unsaved; resolves once no save is in flight. */
function flushAutosave(): Promise<boolean> {
  clearTimeout(autosaveTimer);
  autosaveSince = 0;
  if (!autosaveOn() || !hasUnsaved()) return S.saving.then(() => true);
  return save(true);
}

/** An autosave that failed (offline, server down): try again later, backing off to a minute. */
function retryAutosave() {
  autosaveRetry = Math.min(autosaveRetry + 1, 6);
  clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(() => void flushAutosave(), Math.min(60_000, 2000 * 2 ** (autosaveRetry - 1)));
}

/** `:set autosave` / `:set noautosave` for this document. */
function setOption(name: string, on: boolean): boolean {
  if (name === "construction") {
    S.construction = on;
    localStorage.setItem("texdojo.construction", on ? "on" : "off");
    renderClassChips();
    message(on ? "Construction look on for class documents" : "Construction look off");
    return true;
  }
  if (name !== "autosave") return false;
  if (!S.doc) return true;
  if (on) S.autosaveOff.delete(S.doc.id);
  else S.autosaveOff.add(S.doc.id);
  message(on ? "Autosave on" : `Autosave off for ${S.doc.title}: :w saves`);
  if (on) scheduleAutosave();
  renderDirty();
  return true;
}

let streamSeq = 0;
const streams = new Map<string, (ev: StreamEvent) => void>();
td.onStream((id, ev) => streams.get(id)?.(ev as StreamEvent));

async function saveAndBuild() {
  if (!S.doc || S.building) return;
  if (!(await save())) return;
  build();
}

async function build() {
  if (!S.doc) return;
  if (inBoard()) return buildBoardNow();
  S.building = true;
  S.buildState = "running";
  S.log = "";
  const sources = snapshotSources();
  const id = `b${++streamSeq}`;
  const t0 = performance.now();
  let exit: number | null = null;
  let err: string | null = null;
  streams.set(id, (ev) => {
    if (ev.type === "log") {
      S.log += ev.text;
      if (S.previewTab === "log") renderLogLive();
    } else if (ev.type === "done") exit = ev.exit_code;
    else if (ev.type === "error") err = ev.message;
  });
  renderBuild();
  try {
    await td.build(S.doc.id, id);
  } finally {
    streams.delete(id);
  }
  S.building = false;
  const secs = ((performance.now() - t0) / 1000).toFixed(1);
  if (err) {
    S.buildState = "failed";
    message(`Build error: ${err}`, "error");
  } else {
    S.buildState = exit === 0 ? "ok" : "failed";
    message(exit === 0 ? `Built in ${secs} s` : exit === null ? "Build stopped at the time limit" : `Build failed (exit ${exit})`, exit === 0 ? "info" : "error");
  }
  S.builtAt = Date.now();
  await refreshOutputs(sources);
  const sb = pdf.snippets?.build;
  if (S.buildState === "ok" && sb) {
    const bad = sb.snippets.filter((x) => x.errors.length).length;
    if (bad || sb.errors.length) message(`Built in ${secs} s; ${bad ? `${bad} snippet${bad > 1 ? "s have" : " has"} errors` : "the setup has errors"} (shown under ${bad ? "them" : "the first label"})`, "error");
  }
  if (S.buildState === "failed") openDrawer("problems");
  renderBuild();
  afterClassSave();
}

/** In a class document a build also refreshes the class and rebuilds the specimen on show. */
function afterClassSave() {
  if (S.doc?.kind !== "class") return;
  home.forgetThumbs(S.doc.slug);
  void workshop.load().then(() => {
    if (S.previewTab === "specimen") void workshop.build();
  });
}

/** The classes the open document uses, for the title bar's live chips. */
async function loadDocClasses() {
  const d = S.doc;
  if (!d || d.kind === "class") return renderClassChips();
  S.docClasses = await classApi(td)
    .docClasses(d.id)
    .catch(() => [] as DocClass[]);
  renderClassChips();
}

function renderClassChips() {
  const badge = $("class-badge");
  const isClass = S.doc?.kind === "class";
  document.body.classList.toggle("construction", isClass && S.construction);
  badge.hidden = !isClass;
  if (isClass) badge.replaceChildren(cone(13), document.createTextNode(` CLASS · ${S.doc!.slug}`));
  const chips = $("class-chips");
  const live = isClass ? [] : S.docClasses.filter((c) => c.ref === "live");
  const stale = isClass ? [] : S.docClasses.filter((c) => c.ref !== "live" && c.commit && c.latest && c.commit !== c.latest);
  chips.replaceChildren(
    ...live.map((c) => h("span", { class: "chip live-chip mono", title: `Follows every change to class ${c.name} (no pin)`, text: `${c.name}: live` })),
    ...stale.map((c) => h("button", { class: "chip stale-chip mono", title: `Class ${c.name} has changed since this document pinned it: :ClassUpdate ${c.name}`, text: `${c.name}: update`, onclick: () => runCommand("class-update", c.name) })),
  );
}

/** :Specimen add NAME: puts a specimen in the class's own list in texdojo.toml (unsaved). */
async function addSpecimen(name: string) {
  await openFile("texdojo.toml");
  const f = S.current;
  if (!f || f.path !== "texdojo.toml") return message("This class has no texdojo.toml", "error");
  const t = f.editor.text;
  const list = (workshop.info?.specimens ?? []).filter((x) => x !== name).concat(name);
  const line = `specimens = [${list.map((x) => JSON.stringify(x)).join(", ")}]`;
  let out: string;
  if (/^specimens\s*=.*$/m.test(t)) out = t.replace(/^specimens\s*=.*$/m, line);
  else if (/^\[class\]\s*$/m.test(t)) out = t.replace(/^\[class\]\s*$/m, `[class]\n${line}`);
  else out = `${t.replace(/\n*$/, "\n")}\n[class]\n${line}\n`;
  f.editor.replaceAll(out);
  message(`Added ${name} to the class's specimens: :w saves`);
}

/** :Class with no name: what the document uses. */
function classLine(cs: DocClass[]): string {
  if (!cs.length) return "No classes from class documents: :Class name uses one";
  return cs.map((c) => `${c.name} = ${c.ref}${c.commit ? ` @ ${c.commit.slice(0, 7)}` : ""}${c.latest && c.commit && c.latest !== c.commit ? " (newer exists)" : ""}${c.found ? "" : " (missing)"}`).join(" · ");
}

function needClass(): boolean {
  if (S.doc?.kind === "class") return true;
  message("Open a class document first (:Classes)", "error");
  return false;
}

function snapshotSources(): Record<string, string> {
  const out = { ...S.texts };
  for (const f of S.files.values()) out[f.path] = f.saved;
  return out;
}

async function refreshOutputs(sources = snapshotSources()) {
  if (!S.doc) return;
  try {
    if (S.previewTab === "figure" && S.live && !inBoard()) {
      await loadLiveOutputs();
      render();
      return;
    }
    if (S.previewTab === "specimen" && S.doc.kind === "class") {
      await workshop.show();
      render();
      return;
    }
    const view = inBoard() ? `board:${boardName(S.current!.path)}` : "doc";
    if (view !== shownView) leaveView();
    if (inBoard()) {
      if (!S.turnPdf && !(await loadBoardOutputs(sources))) {
        if (!S.building) {
          message("This board has no build yet: building it");
          void buildBoardNow();
        }
      }
      render();
      return;
    }
    const o = await td.outputs(S.doc.id, S.doc.main);
    if (o.log) {
      if (!S.building) S.log = o.log;
      S.diagnostics = parseLog(o.log);
      applyDiagnostics();
    }
    if (o.pdf && !S.turnPdf) {
      const snip = isSnippets() && o.snippets ? { build: o.snippets, file: S.doc.main } : null;
      await pdf.load(o.pdf, o.synctex, sources, snip);
      restoreView("doc");
      if (S.buildState === "none") S.buildState = "ok";
    } else {
      // back from a board to a document with no build: don't leave the board's pages up
      if (!S.turnPdf && pdf.snippets?.board) {
        pdf.clear();
        shownView = "doc";
      }
      if (S.buildState === "none" && S.doc.kind !== "class") message("No build yet: :w or ␣b builds");
    }
  } catch (e) {
    message(`Could not fetch the build: ${(e as Error).message}`, "error");
  }
  render();
}

function applyDiagnostics() {
  for (const f of S.files.values()) {
    f.editor.diagnostics = S.diagnostics.filter((d) => d.file === f.path && d.line).map((d) => ({ line: d.line! - 1, kind: d.kind, text: d.text }));
    f.editor.decorate();
  }
  renderDrawer();
}

/**
 * Fetches the server's head into the open files and reloads the PDF. Unsaved edits are merged
 * with the server's changes; where both changed the same lines, both versions stay between
 * conflict markers. Pulls run one at a time. `auto` is a pull the change feed asked for: quiet
 * when nothing changed for the open files. `quiet` is a pull after a save the server merged or
 * refused: it says nothing unless edits clash.
 */
function pull(auto = false, quiet = false): Promise<void> {
  const run = async () => {
    if (!S.doc) return;
    if (auto && !S.remoteHead) return;
    if (auto && S.remoteHead === S.commit) return;
    const id = S.doc.id;
    let o: OpenedDocument;
    try {
      o = await td.pull(id);
    } catch (e) {
      if (!auto && !quiet) message(`Reload failed: ${(e as Error).message}`, "error");
      return;
    }
    if (S.doc?.id !== id) return;
    const was = S.commit;
    loadOpened(o, false);
    if (!auto || o.commit !== was) await refreshOutputs();
    const short = o.commit.slice(0, 7);
    if (S.conflicts.length) {
      message(`${who()} changed lines you were editing in ${S.conflicts.join(", ")}: both versions are kept between <<<<<<< and >>>>>>> markers; resolve them, then save`, "error");
      const f = S.files.get(S.conflicts[0]);
      if (f) {
        openFile(f.path);
        const line = firstConflict(f.editor.text);
        if (line >= 0) f.editor.goto(line, 0, true);
      }
    } else if (quiet) {
      /* nothing to say */
    } else if (!auto) message(o.commit === was ? `Up to date at ${short}` : `Reloaded ${short}${dirtyFiles().length ? "; your unsaved edits are merged in" : ""}`);
    else if (o.commit !== was) message(`${who()} changed the document: reloaded ${short}${dirtyFiles().length ? ", your unsaved edits merged in" : ""}`);
    S.remoteEditor = null;
    loadHistory();
  };
  const next = S.pulling.then(run, run);
  S.pulling = next.catch(() => {});
  return next;
}

/** Keeps one side (or both) of the reload conflict under the cursor, or the next one. */
function pickConflict(side: "ours" | "theirs" | "both") {
  const f = S.current;
  if (!f) return;
  const line = f.editor.vim.cursor.line;
  const b = conflictAt(f.editor.text, line);
  if (!b) return message("No conflict markers here or below");
  const before = f.editor.text;
  f.editor.replaceAll(pickSide(before, b, side));
  f.editor.goto(b.start, 0, true);
  const left = firstConflict(f.editor.text);
  message(left >= 0 ? `Kept ${side === "both" ? "both sides" : side === "ours" ? "your edits" : "the server's version"}; more conflicts below (:Ours, :Theirs, :Both)` : "Conflict resolved: autosave picks it up");
  renderDirty();
  scheduleAutosave();
}

/** Hands this file's reload conflicts to Claude in the chat on screen, your text winning ties. */
async function resolveWithClaude() {
  const f = S.current;
  if (!f) return;
  if (firstConflict(f.editor.text) < 0) return message(`${f.path} has no conflict markers`);
  const marks = [MARK_OURS, MARK_SEP, MARK_THEIRS].map((m) => `\`${m}\``).join(", ");
  const prompt = `My copy of ${f.path} has conflict markers from a reload (${marks}): my unsaved edits clashed with newer changes on the server. Here is the file as I have it, markers included:\n\n\`\`\`latex\n${f.editor.text}\n\`\`\`\n\nWrite ${f.path} with every clash resolved: keep both where they fit together, and my edits where they contradict. Change nothing outside the clashes, then build.`;
  if (!(S.agentOpen && S.sideTab === "claude")) toggleSidebar("claude", true);
  // the file on the server is the version without my edits; the chat brings them in
  f.editor.replaceAll(f.saved);
  renderDirty();
  message(`Sent ${f.path}'s conflicts to Claude: its edit reloads here when the turn ends (u brings your marked copy back)`);
  await chats.send(prompt).catch((err) => message(`Claude: ${err.message}`, "error"));
}

/** Who moved main, as the change feed said. */
function who(): string {
  return S.remoteEditor ?? "The server";
}

/** The open document's change feed: main moved (an MCP edit, another Claude, the CLI) or a build ended. */
function onDocEvent(docId: string, ev: DocEvent) {
  if (docId !== S.doc?.id) return;
  if (ev.type === "head") {
    S.remoteHead = ev.commit;
    if (ev.editor) S.remoteEditor = ev.editor;
    if (ev.commit && ev.commit !== S.commit) schedulePull();
  } else if (ev.type === "board") {
    // a board built by Claude, MCP or the CLI: show it if it is on screen
    if (S.building || S.turnPdf) return;
    if (inBoard() && boardName(S.current!.path) === ev.name) S.pulling.then(() => refreshOutputs());
  } else if (ev.type === "view") {
    onClaudeView(ev);
  } else if (ev.type === "build") {
    if (ev.by?.agent) onAgentBuild(ev);
    if (ev.status === "running") return;
    // the editor's own builds load their PDF themselves
    if (S.building || S.turnPdf || inBoard()) return;
    if (ev.commit === S.commit) refreshOutputs();
    else if (ev.commit === S.remoteHead) S.pulling.then(() => {
      if (S.commit === ev.commit) refreshOutputs();
    });
  }
}

// ------------------------------------------------------------------ Claude's builds, live

/** Who an agent build or view is for, in words: the chat's title, or the connection's name. */
function agentWho(by: BuildBy): string {
  const c = by.session ? chats.bySession(by.session) : null;
  if (c) return chats.title(c);
  if (by.name === "claude-code") return "Claude Code";
  if (by.name === "claude-ai") return "Claude";
  return by.name || "Claude";
}

/** Initials for the page mark ("CC" for Claude Code). */
function agentInitials(by: BuildBy): string {
  const c = by.session ? chats.bySession(by.session) : null;
  if (c || !by.name) return "Claude";
  return agentWho(by);
}

/** Following, and not paused by your own scrolling since Claude's latest build began. */
function following(): boolean {
  return S.followClaude && pdf.inputAt <= S.followFrom;
}

function onAgentBuild(ev: Extract<DocEvent, { type: "build" }>) {
  let b = S.agentBuilds.find((x) => x.id === ev.build_id);
  if (!b) {
    b = { id: ev.build_id, commit: ev.commit, by: ev.by ?? {}, onMain: ev.on_main !== false, status: ev.status, started: Date.now() };
    S.agentBuilds.push(b);
    if (S.agentBuilds.length > 12) S.agentBuilds.shift();
  }
  b.status = ev.status;
  b.error = ev.error;
  if (ev.status === "running") {
    // a new build from Claude: following picks up again, and the old page mark goes
    S.followFrom = performance.now();
    pdf.setClaudeMark(null);
  } else {
    b.ended = Date.now();
    if (ev.status === "ok") setTimeout(renderAgentPill, 3200);
  }
  if (ev.status === "ok" && !b.onMain && !inBoard() && !S.building && following()) {
    // a chat turn still going built its branch: show that draft beside your PDF
    void showTurnPdf(ev.commit, `Claude's draft · ${agentWho(b.by)}`).then(() => {
      if (S.turnTab?.rev === ev.commit) S.turnTab.draft = true;
      renderPreview();
    });
  } else if (ev.status === "ok" && b.onMain && S.turnTab?.draft) {
    // the turn landed on main: the draft tab gives way to the document's PDF
    S.turnTab = null;
    if (S.turnPdf) void showTurnPdf(null);
  }
  renderAgentPill();
}

function onClaudeView(ev: Extract<DocEvent, { type: "view" }>) {
  S.claudeView = { by: ev.by, commit: ev.commit, page: ev.page, board: ev.board, snippet: ev.snippet, at: Date.now() };
  const label = agentInitials(ev.by);
  if (ev.board) {
    // a snippet: mark its tile when that board is on screen
    const sn = inBoard() && boardName(S.current!.path) === ev.board ? pdf.snippets?.build.snippets.find((x) => (ev.snippet === "Current" ? x.current : x.title === ev.snippet)) : null;
    if (sn?.page) {
      pdf.setClaudeMark(sn.page, label);
      if (following()) pdf.goToPage(sn.page);
    }
  } else if (ev.page) {
    pdf.setClaudeMark(ev.page, label);
    if (following() && S.previewTab === "pdf" && !inBoard()) pdf.goToPage(ev.page);
  }
  renderAgentPill();
}

/** ␣F: Follow Claude on or off. */
function toggleFollowClaude() {
  S.followClaude = !S.followClaude;
  S.followFrom = performance.now();
  message(S.followClaude ? "Following Claude: its builds show here and the preview goes to the page it looks at" : "Not following Claude: its page is still marked (␣g goes there)");
  renderAgentPill();
}

/** ␣g: the page Claude last looked at, once. */
function goToClaudePage() {
  const v = S.claudeView;
  if (!v) return message("Claude hasn't looked at a page yet");
  if (v.board) {
    if (!(inBoard() && boardName(S.current!.path) === v.board)) return message(`Claude looked at "${v.snippet}" in board ${v.board} (open the board to see it)`);
    const sn = pdf.snippets?.build.snippets.find((x) => (v.snippet === "Current" ? x.current : x.title === v.snippet));
    if (sn?.page) pdf.goToPage(sn.page);
    return;
  }
  if (S.previewTab !== "pdf") {
    S.previewTab = "pdf";
    renderPreview();
  }
  if (v.page) pdf.goToPage(v.page);
  setFocus("pdf");
}

/** Shows a running agent build's log in the log tab, as it comes. */
async function followAgentLog(b: AgentBuild) {
  if (!S.doc || S.building) return toggleLog(true);
  const id = `al${++streamSeq}`;
  S.log = `${agentWho(b.by)} is building ${b.commit.slice(0, 7)}…\n`;
  streams.set(id, (ev) => {
    if (ev.type === "log") {
      S.log += ev.text;
      if (S.previewTab === "log") renderLogLive();
    }
  });
  toggleLog(true);
  try {
    await td.buildLog(S.doc.id, b.id, id);
  } finally {
    streams.delete(id);
  }
}

let pillTimer: ReturnType<typeof setInterval> | undefined;

/** The preview header's line about Claude: building (with seconds), failed, built, or looking at a page. */
function renderAgentPill() {
  const el = $("agent-pill");
  const now = Date.now();
  const running = S.agentBuilds.filter((b) => b.status === "running" && now - b.started < 15 * 60_000);
  const last = S.agentBuilds[S.agentBuilds.length - 1];
  const failed = last && ["failed", "timeout", "error"].includes(last.status) ? last : null;
  const fresh = last && last.status === "ok" && last.ended && now - last.ended < 3000 ? last : null;
  const view = S.claudeView && now - S.claudeView.at < 120_000 ? S.claudeView : null;
  const kids: (HTMLElement | string)[] = [];
  const pill = (cls: string, text: string, title: string, onclick: () => void) =>
    h("button", { class: `pill ${cls}`, title: `${text}\n${title}`, onclick }, h("span", { class: "dot" }), h("span", { class: "txt", text }));
  if (running.length) {
    const b = running[running.length - 1];
    const secs = Math.round((now - b.started) / 1000);
    const more = running.length > 1 ? ` +${running.length - 1}` : "";
    kids.push(pill("running", `${agentWho(b.by)} · building${b.onMain ? "" : " draft"} · ${secs} s${more}`, "Claude's build: click for its log as it runs", () => void followAgentLog(b)));
  } else if (failed) {
    const what = failed.status === "timeout" ? "timed out" : "failed";
    kids.push(pill("failed", `${agentWho(failed.by)} · build ${what}${failed.error ? `: ${failed.error}` : ""}`, "Claude's last build did not pass: click for the log", () => toggleLog(true)));
    const session = failed.by.session;
    if (session && chats.bySession(session))
      kids.push(
        h("button", {
          class: "btn small",
          text: "Fix it",
          title: "Ask that chat to fix the build",
          onclick: () => {
            const text = `The build of ${failed.commit.slice(0, 7)} failed${failed.error ? `: ${failed.error}` : ""}. Please fix it and build again.`;
            failed.status = "handled";
            void chats.fixSession(session, text);
            toggleSidebar("claude", true);
            renderAgentPill();
          },
        }),
      );
  } else if (fresh) {
    kids.push(pill("", `${agentWho(fresh.by)} · built`, "Claude's build passed", () => setFocus("pdf")));
  } else if (view) {
    const where = view.board ? `“${view.snippet}” in ${view.board}` : `p. ${view.page}`;
    kids.push(pill("", `${agentWho(view.by)} is looking at ${where}`, "Go to that page (␣g)", goToClaudePage));
  }
  if (kids.length)
    kids.push(
      h("button", {
        class: "btn small" + (S.followClaude ? " on" : ""),
        text: "Follow",
        title: S.followClaude ? "Following Claude: its drafts open here and the preview goes to its page; scrolling the PDF pauses it until its next build (␣F)" : "Follow Claude (␣F)",
        onclick: toggleFollowClaude,
      }),
    );
  el.replaceChildren(...kids);
  el.hidden = !kids.length;
  if (running.length && !pillTimer) pillTimer = setInterval(renderAgentPill, 1000);
  else if (!running.length && pillTimer) {
    clearInterval(pillTimer);
    pillTimer = undefined;
  }
}

let pullTimer: ReturnType<typeof setTimeout> | undefined;
/** Pulls soon: a burst of edits (an agent's tool calls) becomes one reload, and a save in flight lands first. */
function schedulePull() {
  clearTimeout(pullTimer);
  pullTimer = setTimeout(async () => {
    await S.saving;
    pull(true);
  }, 400);
}

// ------------------------------------------------------------------ ex commands and leader keys

/** What each command in the table (src/shared/commands.ts) does, by id. */
const RUN: Record<string, (args: string, from: { visual?: boolean; bang?: boolean }) => void> = {
  // from the PDF with text selected, ␣e takes the selection along, in visual mode
  "focus-editor": () => {
    if (S.focus === "pdf" && pdf.hasSelection()) void pdf.sendSelection();
    else setFocus("source");
  },
  "focus-pdf": () => setFocus("pdf"),
  "follow-claude": () => toggleFollowClaude(),
  "claude-page": () => goToClaudePage(),
  "focus-chat": () => {
    if (!(S.agentOpen && S.sideTab === "claude")) toggleSidebar("claude", true);
    setFocus("agent");
  },
  "normal-mode": () => normalMode(),
  claude: () => sidebarKey("claude"),
  comments: () => sidebarKey("comments"),
  sidebar: () => toggleSidebar(S.sideTab, !S.agentOpen),
  "save-build": () => saveAndBuild(),
  "review-resolution": () => void chats.reviewResolution(),
  "undo-resolution": () => void chats.undoResolution(),
  "resolve-with-claude": () => void resolveWithClaude(),
  unwrap: (_a, from) => void unwrapLines(from.visual ? visualLines() : null),
  "conflict-ours": () => pickConflict("ours"),
  "conflict-theirs": () => pickConflict("theirs"),
  "conflict-both": () => pickConflict("both"),
  build: () => build(),
  pull: () => pull(),
  edit: (args) => (args.trim() ? openFile(args.trim()) : pull()),
  "forward-sync": () => forwardSync(),
  "pdf-back": () => pdf.back(),
  "pdf-forward": () => pdf.forward(),
  latch: () => toggleLatch(),
  log: () => toggleLog(),
  history: () => toggleDrawer("history"),
  problems: () => toggleDrawer("problems"),
  "next-problem": () => nextProblem(1),
  "prev-problem": () => nextProblem(-1),
  "new-chat": () => newChatKey(),
  accept: () => acceptKey(),
  files: () => showFiles(),
  "palette-commands": () => openPalette(">"),
  "palette-outline": () => (S.doc ? openPalette("@") : message("Open a document first")),
  "palette-ex": () => startEx(),
  outline: (a) => showOutline(a),
  find: () => {
    if (S.current && !home.visible) search.show(S.current.editor, true);
  },
  "add-files": () => addFilesDialog(),
  attach: () => attachVolume(),
  comment: (args, from) => newComment(!!from.visual, args.trim() || undefined),
  "next-comment": () => nextThread(1),
  "prev-comment": () => nextThread(-1),
  home: () => showHome("welcome"),
  documents: () => showDocuments(),
  "new-document": () => home.newDocument(),
  "new-from-folder": () => home.newDocument(undefined, true),
  "new-snippets": () => home.newDocument(undefined, false, "snippets"),
  "new-snippet": (args) => (snippetsPath() ? addSnippet(args.trim()) : void lastBoard()),
  "snippet-this": (args, from) => void snippetThis(args, !!from.visual),
  boards: () => void listBoards(),
  board: (args) => (args.trim() ? void openBoard(args.trim()) : void listBoards()),
  "board-back": () => void boardBack(),
  "dup-snippet": (args) => void dupSnippet(args.trim()),
  promote: (args, from) => (S.doc?.kind === "class" && !inBoard() ? void workshop.promote(args) : void promoteVariant(args.trim(), !!from.bang)),
  "keep-only": (args) => void keepOnlyVariant(args.trim()),
  "delete-snippet": (args) => void deleteVariant(args.trim()),
  "board-delete": (args) => void deleteBoard(args.trim()),
  variants: (args) => (S.doc?.kind === "class" && !inBoard() ? message(workshop.info ? `Variants: ${workshop.info.variants.map((v) => (v.kind === "options" ? `${v.name} (${v.options})` : v.name)).join(", ")} · :Variant name shows one` : "Loading the class…") : void askVariants(args)),
  classes: (args) => {
    const a = args.trim().toLowerCase();
    if (a && a !== "thumbs" && a !== "list") return message("Usage: :Classes thumbs | list", "error");
    showHome("classes", (a || undefined) as "thumbs" | "list" | undefined);
  },
  "new-class": (args) => home.newClass(args.trim()),
  "link-class": (args) => home.linkClass(args.trim()),
  specimen: (args) => {
    if (!needClass()) return;
    const a = args.trim();
    const add = a.match(/^add\s+([\w-]+)$/);
    if (add) return void addSpecimen(add[1]);
    if (a) {
      const known = workshop.shelf.some((x) => x.name === a) || workshop.info?.specimens.includes(a);
      if (!known) message(`${a} isn't on the shelf: trying it as a document`);
    }
    workshop.pick(a || undefined);
  },
  "build-specimens": (args) => {
    if (!needClass() || !workshop.info) return;
    const all = args.trim() === "all";
    S.previewTab = "specimen";
    renderPreview();
    void workshop.build(workshop.info.specimens.length ? workshop.info.specimens : workshop.shelf.map((x) => x.name), all ? ["all"] : [workshop.variant]);
  },
  "class-variant": (args) => {
    if (!needClass() || !workshop.info) return;
    const v = args.trim() || "base";
    if (!workshop.info.variants.some((x) => x.name === v)) return message(`No variant ${v}: ${workshop.info.variants.map((x) => x.name).join(", ")}`, "error");
    workshop.pick(undefined, v);
  },
  compare: () => needClass() && void workshop.compare(),
  "class-problem": () => needClass() && workshop.jumpToProblem(),
  "class-github": (args) => needClass() && void workshop.github(args),
  "class-release": (args) => needClass() && void workshop.release(args),
  "class-usage": () => needClass() && message(workshop.usage()),
  "use-class": (args) => {
    const d = S.doc;
    if (!d) return message("Open a document first", "error");
    if (d.kind === "class") return void workshop.useIn();
    const [name, ref] = args.trim().split(/\s+/).filter(Boolean);
    if (!name) return void classApi(td).docClasses(d.id).then((cs) => message(classLine(cs)), (e) => message(e.message, "error"));
    void (async () => {
      if (!(await save())) return;
      try {
        const cs = await classApi(td).use(d.id, name, ref || "main", true);
        S.docClasses = cs;
        renderClassChips();
        message(`Uses ${classLine(cs.filter((c) => c.name === name))}: building`);
        await pull(false, true);
        void build();
      } catch (e) {
        message(`:Class: ${(e as Error).message}`, "error");
      }
    })();
  },
  "class-update": (args) => {
    const d = S.doc;
    if (!d || d.kind === "class") return message("Open a document that uses a class", "error");
    void (async () => {
      try {
        const cs = await classApi(td).update(d.id, args.trim() || undefined);
        S.docClasses = cs;
        renderClassChips();
        message(`Classes: ${classLine(cs)}`);
        await pull(false, true);
        void build();
      } catch (e) {
        message(`:ClassUpdate: ${(e as Error).message}`, "error");
      }
    })();
  },
  "next-snippet": () => stepSnippet(1),
  "prev-snippet": () => stepSnippet(-1),
  "copy-snippet": () => copySnippet(),
  "copy-snippet-image": () => void copySnippetImage(),
  "export-snippet": () => void exportSnippet(),
  "send-snippet": (args) => void sendSnippet(args.trim()),
  "rename-document": () => {
    const d = home.selected() ?? S.doc;
    if (!d) return message("Open or select a document to rename", "error");
    home.rename(d);
  },
  "export-pdf": (args) => {
    const what = (args.trim() || "pdf").toLowerCase();
    if (what !== "pdf" && what !== "zip" && what !== "folder") return message("Usage: :Export pdf | zip | folder", "error");
    exportDoc(what);
  },
  print: () => void printPdf(),
  "export-zip": () => exportDoc("zip"),
  "export-folder": () => exportDoc("folder"),
  chats: () => {
    if (!(S.agentOpen && S.sideTab === "claude")) toggleSidebar("claude", true);
    chats.toggleMenu(true);
  },
  "rename-chat": (a) => {
    if (!(S.agentOpen && S.sideTab === "claude")) toggleSidebar("claude", true);
    if (a.trim()) void chats.rename(a);
    else chats.startRename();
  },
  "edit-in-place": () => void editInPlace(),
  close: () => void closeEscalating(),
  // sent by the main process when another window asked for this window's document
  "show-document": () => {
    if (settings.visible) hideSettings();
    if (home.visible && S.doc) hideHome();
  },
  "close-tab": (_a, o) => void closeTab(S.current?.path ?? "", !!o.bang),
  "next-tab": (a) => stepTab(1, /^\d+$/.test(a.trim()) ? +a.trim() : undefined),
  "prev-tab": () => stepTab(-1),
  theme: (args) => {
    const t = args.trim().toLowerCase();
    if (!t) return void toggleTheme();
    if (t !== "light" && t !== "dark" && t !== "system") return message("Usage: :Theme light | dark | system", "error");
    setTheme(t);
  },
  settings: () => (settings.visible ? hideSettings() : showSettings()),
  "check-updates": () => checkForUpdates(),
  "restart-update": () => restartToUpdate(),
};

// ------------------------------------------------------------------ updates

/** Set by a manual check, so its outcome lands in the status line; launch checks stay quiet. */
let updateAsked = false;
/** The pill's Later hides it until the next version. */
let updateDismissed = "";

function onUpdate(u: UpdateState) {
  const was = update.phase;
  update = u;
  if (u.phase === "ready" && was !== "ready") td.notify("TeX dojo update ready", `Version ${u.version} installs when you quit, or restart now.`);
  if (updateAsked && (u.phase === "none" || u.phase === "error" || u.phase === "ready" || u.phase === "no-token")) {
    updateAsked = false;
    message(updateLine(u), u.phase === "error" ? "error" : "info");
  } else if (updateAsked && u.phase === "downloading" && was !== "downloading") message(updateLine(u));
  renderUpdatePill();
  if (settings.visible) settings.render();
}

async function checkForUpdates() {
  if (update.phase === "disabled") return message(updateLine(update));
  if (update.phase === "ready") return message(updateLine(update) + " :Restart restarts now.");
  if (!updateToken) {
    showSettings();
    return message("Updates need a GitHub token: paste one under Updates", "error");
  }
  updateAsked = true;
  message("Checking for updates…");
  onUpdate(await td.checkForUpdates());
}

async function restartToUpdate() {
  if (update.phase !== "ready") return message(update.phase === "downloading" ? updateLine(update) : "No update is downloaded yet. :Update checks for one.");
  message(`Saving, then restarting into ${update.version}…`);
  const ok = await td.installUpdate();
  if (!ok) message("Still open: saving failed, so the update waits for the next quit", "error");
}

/** A small corner card once an update is downloaded, above every view (editor, home, settings). */
function renderUpdatePill() {
  let el = document.getElementById("update-pill");
  const show = update.phase === "ready" && updateDismissed !== update.version;
  if (!show) {
    el?.remove();
    return;
  }
  if (!el) {
    el = h("div", { id: "update-pill", role: "status" });
    document.body.append(el);
  }
  el.replaceChildren(
    h("span", { text: `TeX dojo ${update.version} is ready` }),
    h("button", { class: "btn small primary", text: "Restart", title: "Saves your work, then restarts into the new version (:Restart)", onclick: () => restartToUpdate() }),
    h("button", {
      class: "btn small",
      text: "Later",
      title: "It installs when you quit",
      onclick: () => {
        updateDismissed = update.version ?? "";
        renderUpdatePill();
        refocus();
      },
    }),
  );
}

/** Runs a command from the table, from any of its keys, its ex names or the menu. */
function runCommand(id: string, args = "", from: { visual?: boolean; bang?: boolean } = {}) {
  const fn = RUN[id];
  if (!fn) return message(`No command ${id}`, "error");
  try {
    fn(args, from);
  } catch (e) {
    message(String((e as Error).message ?? e), "error");
  }
}

/** The source editor's visual selection as 0-based lines; it ends the selection. */
function visualLines(): [number, number] | null {
  const v = S.current?.editor.vim;
  if (!v || !v.mode.startsWith("visual")) return null;
  const r: [number, number] = [Math.min(v.anchor.line, v.cursor.line), Math.max(v.anchor.line, v.cursor.line)];
  v.feed("<Esc>");
  return r;
}

/**
 * :Unwrap: joins hard-wrapped prose lines in the file, or in lines range[0]..range[1]
 * (0-based), the server's way (the automatic unwrap of Claude's lines, applied to yours),
 * so the PDF doesn't change. The result goes into the buffer as one undoable change.
 */
async function unwrapLines(range: [number, number] | null) {
  const f = S.current;
  if (!f || !S.doc || home.visible) return message("Open a file first");
  if (!f.path.endsWith(".tex")) return message("Unwrap works on .tex files", "error");
  const sent = f.editor.text;
  let r: { text: string; joined: number };
  try {
    r = range ? await td.unwrap(S.doc.id, f.path, sent, range[0] + 1, range[1] + 1) : await td.unwrap(S.doc.id, f.path, sent);
  } catch (e) {
    return message(`Unwrap failed: ${(e as Error).message}`, "error");
  }
  if (!r.joined) return message(range ? "Nothing to unwrap in those lines" : "Nothing to unwrap");
  if (S.current !== f || f.editor.text !== sent) return message("The file changed while unwrapping: run :Unwrap again", "error");
  f.editor.replaceAll(r.text);
  message(`Joined ${r.joined} line break${r.joined === 1 ? "" : "s"} (u undoes)`);
}

/** ⌘N: normal mode in whichever vim box has focus. */
function normalMode() {
  const v = S.focus === "agent" ? chatBox.vim : S.current?.editor.vim;
  if (!v) return;
  if (v.cmdline || v.mode !== "normal") v.feed("<Esc>");
}

function exCommand(cmd: string, args: string, bang: boolean): boolean {
  const c = byEx(cmd);
  if (!c) return false;
  runCommand(c.id, args, { bang });
  return true;
}

/** The table's ␣ keys and other keys, as vim actions in an engine (an editor or the chat box). */
function installCommandKeys(e: VimEngine, pane: Pane) {
  e.completer = completeEx;
  e.labelKeys = S.prefs.labelKeys;
  e.displayJk = S.prefs.displayJk ?? true;
  for (const c of COMMANDS) {
    // every ␣ key works in visual mode too (v, V and ⌃V), see leaderInVisual
    if (c.leader && (!c.panes || c.panes.includes(pane)))
      e.defineAction(`<leader>${c.leader}`, (eng) => (eng.mode.startsWith("visual") ? leaderInVisual(c.id, !!c.visual, eng, pane) : runCommand(c.id)), { modes: ["n", "v"] });
    if (pane === "source") for (const k of c.keys ?? []) e.defineAction(k, () => runCommand(c.id));
  }
}

/** The ␣ keys that go to the chat; from the source they leave its selection in place. */
const TO_CHAT = new Set(["claude", "new-chat", "focus-chat"]);

/**
 * A ␣ key pressed with a selection. Commands that work on a selection (␣m comment) get it.
 * ␣c and ␣n from the source move to the chat and leave the selection as it is, still
 * highlighted, so the chat sees it (see editorSelection) like an editor's selection in VS
 * Code. Everything else ends the selection first, like Esc, then runs.
 */
function leaderInVisual(id: string, takesVisual: boolean, eng: VimEngine, pane: Pane) {
  if (takesVisual) return runCommand(id, "", { visual: true });
  if (pane === "source" && TO_CHAT.has(id)) return runCommand(id === "claude" ? "focus-chat" : id);
  eng.feed("<Esc>");
  runCommand(id);
}

/** The source editor's visual selection, which the chat box sends along with a message. */
function editorSelection(): EditorSelection | null {
  const f = S.current;
  const v = f?.editor.vim;
  if (!f || !v || !v.mode.startsWith("visual")) return null;
  return {
    file: f.path,
    from: Math.min(v.anchor.line, v.cursor.line) + 1,
    to: Math.max(v.anchor.line, v.cursor.line) + 1,
    text: v.rangeText(v.visualRange()).text,
    unsaved: f.editor.text !== f.saved,
  };
}

/** The chip over the chat box naming the selection the next message takes along. */
function renderSelectionChip() {
  const el = $("agent-selection");
  const sel = editorSelection();
  el.hidden = !sel;
  el.textContent = sel ? selectionLabel(sel) : "";
  el.title = sel ? `Sent with your next message. ⎋ in the editor drops it.\n\n${sel.text}` : "";
}

function installLeaderKeys(f: OpenFile) {
  const e = f.editor.vim;
  installCommandKeys(e, "source");
  // :Unwrap takes a range (:'<,'>Unwrap, :%Unwrap, :10,20Unwrap); the table's entry has none
  e.defineEx("Unwrap", (_e, range) => void unwrapLines(range));
  const act = (keys: string, fn: () => void) => e.defineAction(keys, () => fn());
  act("<C-w>l", () => setFocus("pdf"));
  act("<C-w><C-l>", () => setFocus("pdf"));
  act("<C-w>w", () => setFocus("pdf"));
  e.defineAction("gt", (_e, c) => stepTab(1, c.hasCount ? c.count : undefined));
  // as in vim: {count}gt goes to tab count, {count}gT goes back count tabs
  e.defineAction("gT", (_e, c) => {
    for (let i = 0; i < (c.hasCount ? c.count : 1); i++) stepTab(-1);
  });
}

async function forwardSync() {
  const f = S.current;
  if (!f) return;
  const c = f.editor.vim.cursor;
  await pdf.forwardSync(f.path, c.line + 1, c.ch);
}

function nextProblem(dir: 1 | -1) {
  const list = S.diagnostics.filter((d) => d.file && d.line);
  if (!list.length) return message("No problems with a line");
  const f = S.current;
  const cur = f ? f.editor.vim.cursor.line + 1 : 0;
  const sorted = [...list].sort((a, b) => (a.file === b.file ? a.line! - b.line! : a.file! < b.file! ? -1 : 1));
  const here = sorted.filter((d) => d.file === f?.path);
  let pick = dir > 0 ? here.find((d) => d.line! > cur) : [...here].reverse().find((d) => d.line! < cur);
  pick ??= dir > 0 ? sorted[0] : sorted[sorted.length - 1];
  gotoDiagnostic(pick);
}

async function gotoDiagnostic(d: Diagnostic) {
  if (!d.file) return;
  await openFile(d.file);
  if (d.line) S.current?.editor.goto(d.line - 1, 0, true);
  message(`${d.kind}: ${d.text}`, d.kind === "error" ? "error" : "info");
}

// ------------------------------------------------------------------ latching

let followRaf = 0;
function onSourceScroll(f: OpenFile) {
  // only scrolls the user made here drive the PDF; scrolls the PDF made here must not echo back
  if (f !== S.current || !pdf.latched || !f.editor.userDriven()) return;
  cancelAnimationFrame(followRaf);
  followRaf = requestAnimationFrame(() => {
    const v = f.editor.view;
    const top = v.scrollDOM.scrollTop + v.scrollDOM.clientHeight * 0.3;
    const block = v.lineBlockAtHeight(top - v.documentPadding.top);
    const line = v.state.doc.lineAt(block.from).number;
    const frac = block.height ? Math.min(0.99, Math.max(0, (top - v.documentPadding.top - block.top) / block.height)) : 0;
    pdf.follow(f.path, line + frac);
  });
}

async function toggleLatch() {
  pdf.latched = !pdf.latched;
  S.prefs = await td.setPrefs({ latch: pdf.latched });
  renderPdfInfo();
}

// ------------------------------------------------------------------ palettes

interface PaletteItem {
  label: string;
  num?: string;
  meta?: string;
  sub?: string;
  badge?: { text: string; cls?: string };
  pad?: number;
  run: () => void;
}

/**
 * One palette, four modes, picked by what the box starts with: nothing searches files, >
 * commands by their long names, @ the outline, and : hands over to vim's own command line,
 * which the palette then shows (with completions) while the keys keep going to vim, so maps
 * and macros that type : still work.
 */
type PaletteMode = "files" | "commands" | "outline" | "ex";
let palette: { mode: PaletteMode; items: PaletteItem[]; sel: number; engine?: VimEngine } | null = null;

const PALETTE_TITLES: Record<PaletteMode, [string, string]> = {
  files: ["Files", "⏎ open · > commands · @ outline · : ex · ⎋ close"],
  commands: ["Commands", "⏎ run · ⎋ close"],
  outline: ["Go to", "⏎ jump · ⎋ close"],
  ex: ["Ex command", "Tab completes · ↑↓ history · ⏎ runs · ⎋ cancels"],
};

/** Opens the palette with this text in its box: "" files, ">" commands, "@" outline. */
function openPalette(initial = "") {
  if (initial.startsWith(":")) return startEx(initial.slice(1));
  const input = $<HTMLInputElement>("palette-input");
  input.hidden = false;
  $("palette-cmd").hidden = true;
  $("overlay").hidden = false;
  input.value = initial;
  palette = { mode: "files", items: [], sel: 0 };
  updatePalette();
  input.focus();
}

/** Re-reads the box: switches mode on its first character and filters. */
function updatePalette() {
  if (!palette || palette.mode === "ex") return;
  const q = $<HTMLInputElement>("palette-input").value;
  if (q.startsWith(":")) {
    closePalette(false);
    return startEx(q.slice(1));
  }
  const mode: PaletteMode = q.startsWith(">") ? "commands" : q.startsWith("@") ? "outline" : "files";
  const rest = mode === "files" ? q : q.slice(1).trimStart();
  palette.mode = mode;
  palette.items = fuzzy(mode === "files" ? fileItems() : mode === "commands" ? commandItems() : outlineItems(), rest);
  palette.sel = 0;
  const [title, hint] = PALETTE_TITLES[mode];
  $("palette-title").textContent = title;
  $("palette-hint").textContent = hint;
  $("palette-foot").textContent =
    mode === "files" ? (S.doc ? (S.binary.length ? `${S.binary.length} other files (images, PDFs) stay on the server` : "") : "No document open") : mode === "outline" && !S.doc ? "No document open" : "";
  renderPalette();
}

function fileItems(): PaletteItem[] {
  if (!S.doc) return [];
  const paths = Object.keys(S.texts).sort((a, b) => (a === S.doc!.main ? -1 : b === S.doc!.main ? 1 : a.localeCompare(b)));
  return paths.map((p) => ({
    label: p,
    meta: S.files.get(p) && S.files.get(p)!.editor.text !== S.files.get(p)!.saved ? "edited" : "",
    run: () => openFile(p),
  }));
}

function commandItems(): PaletteItem[] {
  return COMMANDS.filter((c) => !c.hidden).map((c) => ({
    label: c.label,
    sub: c.ex ? `:${c.ex[0]}${c.args ? ` ${c.args}` : ""}` : undefined,
    meta: keysOf(c).map((k) => k.replace(/`/g, "")).join("  "),
    run: () => runCommand(c.id),
  }));
}

function outlineItems(): PaletteItem[] {
  const main = S.doc?.main;
  if (!main) return [];
  return buildOutline(main, (p) => S.files.get(p)?.editor.text ?? S.texts[p]).map((e) => {
    const page = pdf.pageOf(e.file, e.line + 1);
    return {
      label: e.label,
      num: e.num || (e.kind === "label" ? "label" : ""),
      pad: e.kind === "sec" ? e.depth : 0,
      meta: page ? `p. ${page}` : "",
      sub: e.file !== main ? e.file : undefined,
      run: () => openFile(e.file).then(() => S.current?.editor.goto(e.line, S.current.editor.vim.doc.firstNonBlank(e.line), true)),
    };
  });
}

/** The vim engine that : goes to: the chat box when it has focus, else the source editor. */
function exEngine(): VimEngine | null {
  return S.focus === "agent" && S.agentOpen ? chatBox.vim : (S.current?.editor.vim ?? null);
}

/** Opens vim's command line (which the palette then shows), with text already typed. */
function startEx(text = "") {
  const v = exEngine();
  if (!v) return message("Open a file first: : runs in the editor");
  if (v === chatBox.vim) setFocus("agent");
  else setFocus("source");
  if (v.mode === "insert" || v.mode === "replace") v.feed("<Esc>");
  if (!v.cmdline) v.feed(":");
  if (v.cmdline) v.cmdline.text += text;
  renderStatus();
}

/** Keeps the palette in step with vim's : command line; called after every key. */
function syncExPalette() {
  const v = exEngine();
  const c = v?.cmdline?.prefix === ":" ? v.cmdline : null;
  if (!c) {
    if (palette?.mode === "ex") closePalette(false);
    return;
  }
  if (palette && palette.mode !== "ex") closePalette(false);
  if (!palette) {
    palette = { mode: "ex", items: [], sel: 0, engine: v! };
    $<HTMLInputElement>("palette-input").hidden = true;
    $("palette-cmd").hidden = false;
    $("overlay").hidden = false;
    const [title, hint] = PALETTE_TITLES.ex;
    $("palette-title").textContent = title;
    $("palette-hint").textContent = hint;
    $("palette-foot").textContent = "";
  }
  $("palette-cmd").replaceChildren(":" + c.text, h("span", { class: "cur", text: " " }));
  // a bare range (":12", ":'<,'>") lists nothing until a command name starts; Tab still completes
  const list = c.comp ? c.comp.list : /^\s*[%.$\d,'<>+\-]+\s*$/.test(c.text) ? [] : completeEx(c.text);
  const items: PaletteItem[] = list.slice(0, 200).map((t) => ({
    label: t,
    sub: exDescription(t),
    run: () => {
      if (!v!.cmdline) return;
      v!.cmdline.text = t;
      v!.cmdline.comp = undefined;
      syncExPalette();
    },
  }));
  // nothing typed: recent commands first
  if (!c.text && v!.cmdHistory.length)
    items.unshift(
      ...[...new Set([...v!.cmdHistory].reverse())].slice(0, 6).map((t) => ({
        label: t,
        meta: "recent",
        run: () => {
          if (!v!.cmdline) return;
          v!.cmdline.text = t;
          syncExPalette();
        },
      })),
    );
  palette.items = items;
  palette.sel = c.comp ? c.comp.i : -1;
  renderPalette();
}

/** The long name of the command an ex line runs, or "vim". */
function exDescription(line: string): string {
  const name = /^[\s%.$\d,'<>+\-]*([A-Za-z]+)/.exec(line)?.[1];
  if (!name) return "";
  const c = byEx(name);
  return c ? c.label : EX_NAMES.includes(name) ? "vim" : "";
}

/** Whole-line completions for the : line: command names, then their arguments. */
function completeEx(text: string): string[] {
  const head = /^(\s*[%.$\d,'<>+\-]*\s*)([A-Za-z]*)$/.exec(text);
  if (head) {
    const [, range, word] = head;
    const app = COMMANDS.filter((c) => !c.hidden).flatMap((c) => c.ex ?? []);
    const names = [...new Set([...app, ...EX_NAMES])];
    const exact = names.filter((n) => n.startsWith(word));
    const loose = word ? names.filter((n) => !n.startsWith(word) && n.toLowerCase().startsWith(word.toLowerCase())) : [];
    return [...exact.sort((a, b) => a.localeCompare(b)), ...loose].filter((n) => n !== word).map((n) => range + n);
  }
  const arg = /^(\s*[%.$\d,'<>+\-]*\s*)([A-Za-z]+)(!?\s+)(.*)$/.exec(text);
  if (!arg) return [];
  const [, range, name, sep, typed] = arg;
  let options: string[] = [];
  const c = byEx(name);
  if (c?.args?.includes("|")) options = c.args.split("|").map((x) => x.trim());
  else if (c?.id === "edit") options = Object.keys(S.texts).sort();
  else if (name === "set" || name === "se") options = ["tabstop=", "shiftwidth=", "expandtab", "noexpandtab", "autoindent", "ignorecase", "noignorecase", "smartcase", "nosmartcase", "wrapscan", "nowrapscan", "textwidth=", "iskeyword=", "hlsearch", "nohlsearch", "clipboard=unnamed"];
  const last = typed.lastIndexOf(" ") + 1;
  const done = typed.slice(0, last);
  const word = typed.slice(last);
  return options.filter((o) => o.startsWith(word) && o !== word).map((o) => `${range}${name}${sep}${done}${o}`);
}

function closePalette(refocusAfter = true) {
  const p = palette;
  palette = null;
  $("overlay").hidden = true;
  // leaving the ex palette by a click outside cancels vim's command line
  if (p?.mode === "ex" && p.engine?.cmdline) {
    p.engine.feed("<Esc>");
    renderStatus();
  }
  if (refocusAfter) refocus();
}

function renderPalette() {
  if (!palette) return;
  const list = $("palette-list");
  list.replaceChildren(
    ...palette.items.map((it, i) =>
      h(
        "button",
        { class: "item" + (i === palette!.sel ? " sel" : ""), style: it.pad ? `padding-left:${8 + it.pad * 16}px` : undefined, onmousedown: (e: MouseEvent) => e.preventDefault(), onclick: () => pick(i) },
        it.num !== undefined ? h("span", { class: "num", text: it.num }) : null,
        h("span", { class: "label" }, it.label, it.sub ? h("span", { class: "sub", text: it.sub }) : null),
        it.badge ? h("span", { class: "badge " + (it.badge.cls ?? ""), text: it.badge.text }) : null,
        it.meta ? h("span", { class: "meta", text: it.meta }) : null,
      ),
    ),
  );
  (list.children[Math.max(0, palette.sel)] as HTMLElement | undefined)?.scrollIntoView({ block: "nearest" });
}

function pick(i: number) {
  const p = palette;
  const it = p?.items[i];
  if (p?.mode === "ex") {
    it?.run(); // fills vim's command line; Enter runs it
    return;
  }
  closePalette();
  it?.run();
}

function fuzzy(items: PaletteItem[], q: string): PaletteItem[] {
  if (!q) return items;
  const ql = q.toLowerCase();
  const score = (s: string) => {
    s = s.toLowerCase();
    const i = s.indexOf(ql);
    if (i >= 0) return 1000 - i;
    let j = 0;
    let gaps = 0;
    for (let k = 0; k < s.length && j < ql.length; k++) {
      if (s[k] === ql[j]) j++;
      else if (j) gaps++;
    }
    return j === ql.length ? 500 - gaps : -1;
  };
  return items
    .map((it) => ({ it, s: Math.max(score(it.label), score(it.sub ?? "") - 50) }))
    .filter((x) => x.s >= 0)
    .sort((a, b) => b.s - a.s)
    .map((x) => x.it);
}

function showDocuments() {
  showHome("documents");
}

function showFiles() {
  if (!S.doc) return showDocuments();
  openPalette("");
}

/** ␣o: the Files and Outline panel (on the tab last used), or :Outline files|outline. Pressed again, closes it. */
function showOutline(tab?: string) {
  if (!S.doc) return;
  const t = tab?.trim().toLowerCase().startsWith("f") ? "files" : tab?.trim() ? "outline" : undefined;
  if (outline.open && (!t || t === outline.tab)) return closeOutline();
  outline.show(t);
}

function closeOutline() {
  if (!outline?.open) return;
  outline.hide();
  S.current?.editor.focus();
}

// ------------------------------------------------------------------ drawer

function openDrawer(tab: typeof S.drawerTab) {
  S.drawerTab = tab;
  S.drawerOpen = true;
  renderDrawer();
}
function toggleDrawer(tab: typeof S.drawerTab) {
  if (S.drawerOpen && S.drawerTab === tab) S.drawerOpen = false;
  else {
    S.drawerOpen = true;
    S.drawerTab = tab;
  }
  renderDrawer();
}

let history: Version[] = [];
/** Folded runs of board edits opened in the history list, by their newest commit. */
const openHistoryFolds = new Set<string>();
async function loadHistory() {
  if (!S.doc) return;
  try {
    history = await td.versions(S.doc.id);
  } catch {
    history = [];
  }
  if (S.drawerTab === "history") renderDrawer();
}

function renderDrawer() {
  const d = $("drawer");
  d.classList.toggle("closed", !S.drawerOpen);
  for (const b of d.querySelectorAll<HTMLButtonElement>(".tab")) b.classList.toggle("active", S.drawerOpen && b.dataset.tab === S.drawerTab);
  const errs = S.diagnostics.filter((x) => x.kind === "error").length;
  const warns = S.diagnostics.length - errs;
  $("problem-count").textContent = S.diagnostics.length ? `${errs ? errs + "E " : ""}${warns ? warns + "W" : ""}` : "";
  $("review-tab").hidden = !S.review;
  $("drawer-hint").textContent = buildSummary();
  if (!S.drawerOpen) return;
  const body = $("drawer-body");
  if (S.drawerTab === "problems") {
    if (!S.diagnostics.length) body.replaceChildren(h("div", { class: "muted", text: S.log ? "No errors or warnings in the last log." : "No build log yet." }));
    else
      body.replaceChildren(
        ...S.diagnostics.map((x) =>
          h(
            "button",
            { class: `problem ${x.kind}`, onclick: () => gotoDiagnostic(x) },
            h("span", { class: "k", text: x.kind === "error" ? "error" : "warn" }),
            h("span", { class: "where", text: x.file ? `${x.file}${x.line ? ":" + x.line : ""}` : "—" }),
            h("span", { text: x.text }),
          ),
        ),
      );
  } else if (S.drawerTab === "history") {
    const row = (v: Version, cls = "") =>
      h(
        "div",
        { class: "hist" + cls },
        h("span", { class: "sha", text: v.commit.slice(0, 7) }),
        h("span", { text: v.agent ? `${v.author} · ${v.agent}` : v.author, style: v.agent ? "color:var(--cmt)" : undefined }),
        h("span", { text: v.message }),
        h("span", { class: "muted", text: ago(v.time) }),
        h("span", { class: "tag", text: v.tags.map((t) => "tag: " + t).join(" ") }),
      );
    const rows: HTMLElement[] = [];
    for (const r of foldHistory(history)) {
      if (r.kind === "commit") {
        rows.push(row(r.v, r.v.boards_only ? " board" : ""));
        continue;
      }
      // a run of snippet board edits: one row, unfolding to its commits
      const key = r.list[0].commit;
      const open = openHistoryFolds.has(key);
      const names = boardsIn(r.list);
      const first = r.list[r.list.length - 1];
      const last = r.list[0];
      rows.push(
        h(
          "button",
          {
            class: "hist fold" + (open ? " open" : ""),
            "aria-expanded": String(open),
            title: open ? "Fold these snippet board edits" : "Show each commit",
            onclick: () => {
              if (open) openHistoryFolds.delete(key);
              else openHistoryFolds.add(key);
              renderDrawer();
            },
          },
          h("span", { class: "sha", text: `${r.list.length} commits` }),
          h("span", { text: [...new Set(r.list.map((v) => (v.agent ? `${v.author} · ${v.agent}` : v.author)))].join(", ") }),
          h("span", {}, h("span", { class: "twisty", "aria-hidden": "true" }), ` Snippet board edits${names.length ? `: ${names.join(", ")}` : ""}`),
          h("span", { class: "muted", text: ago(first.time) === ago(last.time) ? ago(last.time) : `${ago(first.time)} – ${ago(last.time)}` }),
          h("span"),
        ),
      );
      if (open) rows.push(...r.list.map((v) => row(v, " board inner")));
    }
    body.replaceChildren(...rows);
  } else if (S.drawerTab === "review" && S.review) {
    body.replaceChildren(h("div", { class: "muted review-title", text: S.review.title }), diffView(S.review.diff));
  }
}

function renderLogLive() {
  const pre = document.getElementById("log-pre");
  if (!pre || S.previewTab !== "log") return;
  const atBottom = pre.parentElement!.scrollTop + pre.parentElement!.clientHeight >= pre.parentElement!.scrollHeight - 30;
  pre.replaceChildren(
    ...S.log.split("\n").map((l) => {
      const cls = /^!|Error|error:/.test(l) ? "err" : /Warning|Overfull|Underfull/.test(l) ? "warn" : /^Output written|^Latexmk: All targets/.test(l) ? "ok" : "";
      return h("span", { class: cls }, l + "\n");
    }),
  );
  if (atBottom || S.building) pre.parentElement!.scrollTop = pre.parentElement!.scrollHeight;
}

function diffView(diff: string) {
  return h(
    "pre",
    { class: "diff" },
    ...diff.split("\n").map((l) => h("span", { class: l.startsWith("+++") || l.startsWith("---") || l.startsWith("diff ") ? "file" : l.startsWith("@@") ? "hunk" : l.startsWith("+") ? "add" : l.startsWith("-") ? "del" : "" }, l + "\n")),
  );
}

// ------------------------------------------------------------------ Claude panel

function toggleAgent() {
  toggleSidebar("claude");
}

/**
 * ␣c and ␣C: open that sidebar tab and move into it. From the editor or the PDF they only move
 * focus when the tab is already open; pressed in the sidebar itself, they close it.
 */
function sidebarKey(tab: typeof S.sideTab) {
  if (S.agentOpen && S.sideTab === tab && S.focus !== "agent") return setFocus("agent");
  toggleSidebar(tab);
  if (S.agentOpen) setFocus("agent");
}

/**
 * Space as the leader in the panes that aren't the editor (the PDF, and the sidebar when you
 * aren't typing in a box): ␣e editor, ␣p PDF, ␣c Claude, ␣C comments. Returns true when the
 * key was taken.
 */
let paneLeader = false;
function paneLeaderKey(e: KeyboardEvent): boolean {
  if (e.metaKey || e.ctrlKey || e.altKey) return false;
  if (!paneLeader) {
    if (e.key !== " " || e.shiftKey) return false;
    paneLeader = true;
    showPaneLeader(true);
    e.preventDefault();
    return true;
  }
  paneLeader = false;
  showPaneLeader(false);
  e.preventDefault();
  if (e.key === "Escape") return true;
  const pane = leaderPane();
  const c = byLeader(e.key, pane);
  if (c) runCommand(c.id);
  else {
    const some = COMMANDS.filter((x) => x.leader && (!x.panes || x.panes.includes(pane))).slice(0, 6);
    message(`␣${e.key === " " ? "␣" : e.key} does nothing here: ${some.map((x) => `␣${x.leader} ${x.title ?? x.label}`).join(" · ")}`);
  }
  return true;
}
function showPaneLeader(on: boolean) {
  $("showcmd").textContent = on ? "␣" : "";
  updateLeaderOverlay();
}

/** The pane the ␣ keys of paneLeaderKey act in. */
function leaderPane(): Pane {
  return S.focus === "pdf" ? "pdf" : S.focus === "agent" ? "agent" : "empty";
}

/** Shows (after the delay), narrows or hides the ␣ overlay for the keys pending now. */
function updateLeaderOverlay() {
  if (!leader) return;
  if (paneLeader) return leader.update("", leaderPane());
  const v = S.focus === "agent" ? (chatBox?.editor.view.hasFocus ? chatBox.vim : null) : S.focus === "source" ? S.current?.editor.vim : null;
  const sc = v && !v.cmdline ? v.showcmd : "";
  if (!v || !sc.startsWith(" ")) return leader.update(null, "source");
  leader.update(sc.slice(1), S.focus === "agent" ? "agent" : "source", v.mode.startsWith("visual"));
}

/** The right sidebar: Claude and Comments tabs. Pressing the open tab's key closes it. */
function toggleSidebar(tab: typeof S.sideTab, force?: boolean) {
  const open = force ?? !(S.agentOpen && S.sideTab === tab);
  S.agentOpen = open;
  S.sideTab = tab;
  if (open && tab === "claude") loadSessions();
  renderAgent();
  renderComments();
  markComments();
  if (open && tab === "claude") setFocus("agent");
  else if (S.focus === "agent") setFocus("source");
  else refocus();
  search?.reposition();
}

// ------------------------------------------------------------------ comments

/** A comment being written: anchored before it is added. */
let composing: { file: string; from: number; to: number; quote: string } | null = null;
let replyOpen = "";
let showResolved = false;

function newComment(fromVisual: boolean, text?: string) {
  const f = S.current;
  if (!f) return;
  const v = f.editor.vim;
  let a = v.cursor.line;
  let b = a;
  if (fromVisual) {
    a = Math.min(v.anchor.line, v.cursor.line);
    b = Math.max(v.anchor.line, v.cursor.line);
    v.feed("<Esc>");
  }
  const doc = f.editor.view.state.doc;
  const quote = Array.from({ length: b - a + 1 }, (_, i) => doc.line(a + i + 1).text).join("\n");
  if (text) {
    const t = comments.add(f.path, a + 1, b + 1, quote, me, text);
    afterCommentChange(t);
    return;
  }
  composing = { file: f.path, from: a + 1, to: b + 1, quote };
  toggleSidebar("comments", true);
  const ta = document.querySelector<HTMLTextAreaElement>("#comments-body .composer textarea");
  ta?.focus();
}

function afterCommentChange(t?: Thread) {
  markComments();
  renderComments();
  renderDirty();
  scheduleAutosave();
  if (t) message(`Comment on ${t.file}:${t.from}${t.to > t.from ? "–" + t.to : ""} ${autosaveOn() ? "" : " · :w saves it with the document"}`);
}

/** Line decorations for the current file, and the active thread under the cursor. */
function markComments() {
  const f = S.current;
  if (!f) return;
  const active = comments.at(f.path, f.editor.vim.cursor.line + 1);
  const marks = comments
    .in(f.path)
    .filter((t) => t.status === "open")
    .map((t) => ({ from: t.from - 1, to: t.to - 1, active: t === active }));
  const bg = S.agentOpen && S.sideTab === "comments";
  const key = JSON.stringify([marks, bg]);
  if ((f as OpenFile & { markKey?: string }).markKey !== key) {
    (f as OpenFile & { markKey?: string }).markKey = key;
    f.editor.comments = marks;
    f.editor.showCommentBg = bg;
    f.editor.decorate();
  }
  if (bg) {
    const id = active?.id ?? "";
    if (id !== activeThread) {
      activeThread = id;
      renderComments();
    }
  }
}
let activeThread = "";

function nextThread(dir: 1 | -1) {
  const f = S.current;
  if (!f) return;
  const all = comments.open().filter((t) => S.texts[t.file] !== undefined || S.files.has(t.file));
  if (!all.length) return message("No open comments");
  const here = { file: f.path, line: f.editor.vim.cursor.line + 1 };
  const cmp = (t: Thread) => (t.file === here.file ? t.from - here.line : t.file < here.file ? -1e9 : 1e9);
  const pick = dir > 0 ? all.find((t) => cmp(t) > 0) ?? all[0] : [...all].reverse().find((t) => cmp(t) < 0) ?? all[all.length - 1];
  gotoThread(pick);
}

function gotoThread(t: Thread) {
  openFile(t.file).then(() => {
    const e = S.current?.editor;
    if (!e) return;
    const line = Math.min(t.from - 1, e.view.state.doc.lines - 1);
    e.goto(line, e.vim.doc.firstNonBlank(line), true);
    markComments();
  });
}

function renderComments() {
  const body = $("comments-body");
  const shown = S.agentOpen && S.sideTab === "comments";
  body.hidden = !shown;
  $("tab-claude").classList.toggle("on", S.sideTab === "claude");
  $("tab-comments").classList.toggle("on", S.sideTab === "comments");
  $("comment-count").textContent = comments.open().length ? String(comments.open().length) : "";
  $("comments-btn").classList.toggle("on", shown);
  if (!shown) return;
  const kids: (HTMLElement | null)[] = [];
  if (composing) {
    const c = composing;
    const ta = h("textarea", { rows: "3", placeholder: "Write a comment · ⌘⏎ adds it · ⎋ cancels" }) as HTMLTextAreaElement;
    const add = () => {
      const text = ta.value.trim();
      if (!text) return;
      composing = null;
      const t = comments.add(c.file, c.from, c.to, c.quote, me, text);
      afterCommentChange(t);
      S.current?.editor.focus();
    };
    const cancel = () => {
      composing = null;
      renderComments();
      S.current?.editor.focus();
    };
    ta.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        add();
      } else if (e.key === "Escape") {
        e.preventDefault();
        cancel();
      }
    });
    kids.push(
      h(
        "div",
        { class: "thread composer active" },
        h("div", { class: "th-where mono", text: `${c.file}:${c.from}${c.to > c.from ? "–" + c.to : ""}` }),
        h("div", { class: "th-quote mono", text: c.quote }),
        ta,
        h("div", { class: "row" }, h("button", { class: "btn small primary", text: "Comment", onclick: add }), h("button", { class: "btn small", text: "Cancel", onclick: cancel })),
      ),
    );
  }
  const list = comments.threads.filter((t) => showResolved || t.status === "open");
  for (const t of list) kids.push(threadCard(t));
  if (!list.length && !composing)
    kids.push(h("div", { class: "notice", text: "No comments yet. Put the cursor on a line, or select some lines in visual mode, and press ␣m. Comments are saved with the document in .texdojo/comments.json." }));
  const resolved = comments.threads.length - comments.open().length;
  body.replaceChildren(
    h(
      "div",
      { class: "comments-head" },
      h("span", { class: "muted small", text: "␣m comment · ]t [t next/prev" }),
      h("div", { class: "grow" }),
      resolved ? h("button", { class: "link small", text: showResolved ? "Hide resolved" : `Show resolved (${resolved})`, onclick: () => ((showResolved = !showResolved), renderComments()) }) : null,
    ),
    ...kids.filter((k): k is HTMLElement => !!k),
  );
  body.querySelector(".thread.active:not(.composer)")?.scrollIntoView({ block: "nearest" });
}

function threadCard(t: Thread): HTMLElement {
  const active = t.id === activeThread;
  const reply = h("textarea", { rows: "2", placeholder: "Reply · ⌘⏎ sends" }) as HTMLTextAreaElement;
  const send = () => {
    const text = reply.value.trim();
    if (!text) return;
    comments.reply(t, me, text);
    replyOpen = "";
    afterCommentChange();
  };
  reply.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      send();
    } else if (e.key === "Escape") {
      replyOpen = "";
      renderComments();
      S.current?.editor.focus();
    }
  });
  const setStatus = (st: Thread["status"]) => {
    t.status = st;
    afterCommentChange();
  };
  const del = () => {
    if (!confirm("Delete this comment thread?")) return;
    comments.threads = comments.threads.filter((x) => x !== t);
    afterCommentChange();
  };
  const open = replyOpen === t.id;
  return h(
    "div",
    { class: "thread" + (active ? " active" : "") + (t.status === "resolved" ? " resolved" : "") },
    h(
      "button",
      { class: "th-where mono", title: "Go to the lines", onclick: () => gotoThread(t) },
      `${t.file}:${t.from}${t.to > t.from ? "–" + t.to : ""}`,
      t.status === "resolved" ? h("span", { class: "muted", text: " · resolved" }) : null,
    ),
    t.quote ? h("div", { class: "th-quote mono", text: t.quote }) : null,
    ...t.messages.map((m) => h("div", { class: "th-msg" }, h("div", { class: "th-who" }, h("b", { text: m.who }), h("span", { class: "muted small", text: " · " + ago(m.when) })), h("div", { class: "th-text", text: m.text }))),
    open ? reply : null,
    h(
      "div",
      { class: "row" },
      open
        ? h("button", { class: "btn small primary", text: "Reply", onclick: send })
        : h(
            "button",
            {
              class: "btn small",
              text: "Reply",
              onclick: () => {
                replyOpen = t.id;
                renderComments();
                document.querySelector<HTMLTextAreaElement>("#comments-body .thread textarea")?.focus();
              },
            },
          ),
      t.status === "open" ? h("button", { class: "btn small", text: "Resolve", onclick: () => setStatus("resolved") }) : h("button", { class: "btn small", text: "Reopen", onclick: () => setStatus("open") }),
      h("div", { class: "grow" }),
      h("button", { class: "btn small danger", text: "Delete", onclick: del }),
    ),
  );
}

async function loadSessions() {
  if (!S.doc) return;
  try {
    S.sessions = await td.sessions(S.doc.id);
  } catch {
    S.sessions = [];
  }
  renderAgent();
}

function renderAgent() {
  $("agent").hidden = !S.agentOpen;
  const claude = S.agentOpen && S.sideTab === "claude";
  $("claude-btn").classList.toggle("on", claude);
  $("claude-btn").classList.toggle("working", !!chats?.chats.some((c) => c.busy));
  $("agent-body").hidden = !claude;
  $("agent-input-wrap").hidden = !claude;
  $("agent-refresh").hidden = !claude;
  $("chat-head").hidden = !claude;
  if (!claude) return;
  const body = $("agent-body");
  const stick = body.scrollHeight - body.scrollTop - body.clientHeight < 40;
  const kids: HTMLElement[] = [];
  const ready = chats.status === "ready";
  if (chats.status === "unavailable")
    kids.push(h("div", { class: "notice", text: "This server doesn't run Claude yet. Sessions that other agents opened show up below for review." }));
  else if (chats.status === "no-credential")
    kids.push(h("div", { class: "notice", text: "The server has no Claude credential. Run `texdojo agent login` once, then Refresh." }));
  $("chat-head").replaceChildren(...(ready ? [chats.renderHead()] : []));
  $("chat-controls").replaceChildren(...(ready ? [chats.renderComposer()] : []));
  if (ready) kids.push(...chats.renderChat(chats.current));
  // sessions other agents opened (over SSH or with their own token), which aren't chats
  if (!chats.current) {
    const mine = new Set(chats.chats.map((c) => c.session));
    const live = S.sessions.filter((s) => !mine.has(s.id) && (s.status === "active" || s.status === "review"));
    if (live.length) kids.push(h("div", { class: "muted", text: "Other agents' sessions" }));
    for (const s of live) {
      kids.push(
        h(
          "div",
          { class: "card" + (s.status === "review" ? " accent" : "") },
          h("div", { class: "title", text: `${s.identity} · ${s.branch}` }),
          h("div", { class: "muted", text: `${s.status === "review" ? "Ready for review: main moved, so this needs a merge" : "Working"} · ${ago(s.last_active_at)}${s.note ? " · " + s.note : ""}` }),
          h(
            "div",
            { class: "row" },
            h("button", { class: "btn small", onclick: () => reviewSession(s), text: "Review diff" }),
            s.status === "review" ? h("button", { class: "btn small primary", onclick: () => sessionAction(s, "merge"), text: "Merge" }) : h("button", { class: "btn small", onclick: () => sessionAction(s, "end"), text: "End and merge" }),
            h("button", { class: "btn small danger", onclick: () => sessionAction(s, "discard"), text: "Discard" }),
          ),
        ),
      );
    }
  }
  body.replaceChildren(...kids);
  if (stick) body.scrollTop = body.scrollHeight;
  chatBox.disabled = !ready || !S.doc;
  chatBox.placeholder = !ready ? "Claude isn't available on this server" : chats.current ? (chats.live() ? "Message Claude (joins the current turn)" : "Continue this chat") : "Ask Claude for a change (starts a new chat)";
}

/**
 * A chat turn's PDF in its own preview tab (it stays until closed); null goes back to the
 * document's PDF tab.
 */
async function showTurnPdf(rev: string | null, label?: string) {
  if (!S.doc) return;
  S.previewTab = "pdf";
  if (!rev) {
    if (S.turnPdf) {
      S.turnPdf = null;
      await refreshOutputs();
    }
    renderPreview();
    return;
  }
  const bytes = await td.pdfAt(S.doc.id, rev);
  if (!bytes) return message("That turn has no PDF (its build failed or was pruned)", "error");
  S.turnPdf = rev;
  S.turnTab = { rev, label: label ?? `Version ${rev.slice(0, 7)}` };
  await pdf.load(bytes, null, snapshotSources());
  renderPreview();
}

// ------------------------------------------------------------------ edit in place
//
// The figure component editor: the figure stays where it is in the document and is edited
// there, while the preview's Figure tab shows just that figure, built from a board linked to
// it that has no variants (only its Current tile). Each save rebuilds it in about a second on
// the board lane, so the document's own 20 s build isn't needed to see a change.

/** :EditInPlace: starts on the figure at the cursor, or stops. */
async function editInPlace() {
  if (S.live) return stopEditInPlace();
  if (!S.doc) return;
  const f = S.current;
  if (inBoard()) return message("This is a board: :EditInPlace works on a figure in the document", "error");
  if (!f || !f.path.endsWith(".tex")) return message("Put the cursor in a figure in a .tex file", "error");
  if (isSnippets()) return message("Snippet documents preview each snippet already", "error");
  const req: NewBoard = { file: f.path, line: f.editor.vim.cursor.line + 1, empty: true };
  if (!(await save())) return;
  try {
    const plan = await td.newBoard(S.doc.id, req, true);
    const l = plan.board.link;
    if (!l) return message("No figure at the cursor", "error");
    const what = l.label ?? `the ${l.env} at line ${l.line}`;
    // a live board made for this figure before is used again
    const have = (await loadBoards()).find((b) => b.name.endsWith("-live") && !b.snippets.length && b.link && b.link.file === l.file && (l.label ? b.link.label === l.label : b.link.line === l.line));
    let name = have?.name;
    if (!name) {
      name = (await td.newBoard(S.doc.id, req)).board.name;
      await pull(false, true);
      await loadBoards();
    }
    S.live = { file: f.path, board: name, what };
    S.previewTab = "figure";
    renderPreview();
    message(`Editing ${what} in place: each save rebuilds just this figure. :EditInPlace again (or × on the Figure tab) stops`);
    await buildLive();
  } catch (e) {
    message(`Edit in place: ${(e as Error).message}`, "error");
  }
}

function stopEditInPlace() {
  if (!S.live) return;
  const what = S.live.what;
  S.live = null;
  liveAgain = false;
  if (S.previewTab === "figure") {
    S.previewTab = "pdf";
    void refreshOutputs();
  }
  renderPreview();
  message(`Stopped editing ${what} in place`);
}

let liveBuilding = false;
let liveAgain = false;
/** Builds the live board (one at a time; a save during a build builds once more after it). */
async function buildLive() {
  const live = S.live;
  if (!S.doc || !live) return;
  if (liveBuilding) {
    liveAgain = true;
    return;
  }
  liveBuilding = true;
  const id = `l${++streamSeq}`;
  let exit: number | null = null;
  let err: string | null = null;
  let log = "";
  streams.set(id, (ev) => {
    if (ev.type === "log") log += ev.text;
    else if (ev.type === "done") exit = ev.exit_code;
    else if (ev.type === "error") err = ev.message;
  });
  const t0 = performance.now();
  liveState = "building";
  renderPreview();
  try {
    await td.buildBoard(S.doc.id, live.board, id);
  } catch (e) {
    err = (e as Error).message;
  } finally {
    streams.delete(id);
    liveBuilding = false;
  }
  if (S.live !== live) return;
  liveSecs = (performance.now() - t0) / 1000;
  liveState = err || exit !== 0 ? "failed" : "ok";
  if (err) message(`Figure build: ${err}`, "error");
  else if (exit !== 0) {
    S.log = log;
    message(`The figure didn't build (${exit === null ? "time limit" : `exit ${exit}`}): the Build log tab has why`, "error");
  }
  if (S.previewTab === "figure") await loadLiveOutputs();
  renderPreview();
  if (liveAgain) {
    liveAgain = false;
    void buildLive();
  }
}
let liveState: "building" | "ok" | "failed" = "ok";
let liveSecs = 0;

/** The live board's last build in the PDF pane: just the figure. */
async function loadLiveOutputs() {
  if (!S.doc || !S.live) return;
  const o = await td.boardOutputs(S.doc.id, S.live.board);
  if (!o.pdf) {
    pdf.clear();
    return;
  }
  if (shownView !== `live:${S.live.board}`) leaveView();
  await pdf.load(o.pdf, null, snapshotSources());
  restoreView(`live:${S.live.board}`);
  const errs = o.snippets?.snippets.flatMap((s) => s.errors) ?? [];
  if (errs.length) message(`The figure has errors: ${errs[0].file}:${errs[0].line}: ${errs[0].message}`, "error");
}

/** Closes the chat turn's preview tab. */
function closeTurnTab() {
  S.turnTab = null;
  void showTurnPdf(null);
}

/** ␣l: the build log tab, or back to the PDF from it. */
let beforeLog: "pdf" | "figure" | "specimen" = "pdf";
function toggleLog(show = S.previewTab !== "log") {
  if (show && S.previewTab !== "log") beforeLog = S.previewTab;
  S.previewTab = show ? "log" : S.live && beforeLog === "figure" ? "figure" : beforeLog === "specimen" && S.doc?.kind === "class" ? "specimen" : "pdf";
  if (!show && (S.previewTab === "figure" || S.previewTab === "specimen")) void refreshOutputs();
  renderPreview();
  if (show) {
    renderLogLive();
    const v = $("log-view");
    v.scrollTop = v.scrollHeight;
    setFocus("pdf");
  } else if (S.focus === "pdf") setFocus("pdf");
}

/** The preview's tabs, in order, with what picking each does. */
function previewTabs(): { id: string; label: string; title: string; active: boolean; pick: () => void; close?: () => void }[] {
  const log = S.previewTab === "log";
  const board = inBoard() ? boardName(S.current!.path) : null;
  type Tab = { id: string; label: string; title: string; active: boolean; pick: () => void; close?: () => void };
  const tabs: Tab[] = [
    {
      id: "pdf",
      label: board ? `Board ${board}` : "PDF",
      title: board ? "The board's variants (␣S goes back to the figure)" : "The document's PDF (␣p)",
      active: S.previewTab === "pdf" && !S.turnPdf,
      pick: () => {
        const was = S.previewTab;
        S.previewTab = "pdf";
        if (S.turnPdf) void showTurnPdf(null);
        else if (was === "figure" || was === "specimen") void refreshOutputs();
        renderPreview();
      },
    },
  ];
  if (S.live) {
    const lv = S.live;
    const state = liveState === "building" ? " · building…" : liveState === "failed" ? " · failed" : liveSecs ? ` · ${liveSecs.toFixed(1)} s` : "";
    tabs.push({
      id: "figure",
      label: `Figure${state}`,
      title: `Editing ${lv.what} in place: each save rebuilds just this figure (:EditInPlace stops)`,
      active: S.previewTab === "figure",
      pick: () => {
        S.previewTab = "figure";
        void refreshOutputs();
      },
      close: stopEditInPlace,
    });
  }
  if (S.doc?.kind === "class") {
    const v = workshop.variant !== "base" ? ` [${workshop.variant}]` : "";
    tabs.push({
      id: "specimen",
      label: `Specimen · ${workshop.specimen || "…"}${v}${workshop.building ? " · building…" : ""}`,
      title: "The class set on a sample document (:Specimen name, :Variant name)",
      active: S.previewTab === "specimen",
      pick: () => {
        S.previewTab = "specimen";
        S.turnPdf = null;
        void refreshOutputs();
      },
    });
  }
  if (S.turnTab) {
    const t = S.turnTab;
    tabs.push({ id: "turn", label: t.label, title: `A chat turn's PDF (${t.rev.slice(0, 7)})`, active: S.previewTab === "pdf" && S.turnPdf === t.rev, pick: () => void showTurnPdf(t.rev, t.label), close: closeTurnTab });
  }
  tabs.push({ id: "log", label: "Build log", title: "The last build's log (␣l, ⌘L)", active: log, pick: () => toggleLog(true) });
  return tabs;
}

function renderPreview() {
  const log = S.previewTab === "log";
  document.body.classList.toggle("on-specimen", S.previewTab === "specimen" && S.doc?.kind === "class");
  $("pdf-host").hidden = log;
  $("pdf-note").hidden = log;
  $("log-view").hidden = !log;
  $("pdf-tools").hidden = log;
  $("pdf-info").hidden = log;
  $("preview-tabs").replaceChildren(
    ...previewTabs().map((t) =>
      h(
        "button",
        { class: "file-tab" + (t.active ? " active" : ""), role: "tab", "aria-selected": String(t.active), title: t.title, onclick: () => (t.active ? setFocus("pdf") : t.pick()) },
        h("span", { class: "tab-name", text: t.label }),
        t.close ? h("span", { class: "x", role: "button", "aria-label": `Close ${t.label}`, title: "Close", text: "×", onclick: (e: MouseEvent) => (e.stopPropagation(), t.close!()) }) : null,
      ),
    ),
  );
}

/** gt / gT: the next or previous tab of the pane with focus; with a count, that tab. */
function stepTab(dir: 1 | -1, n?: number) {
  if (S.focus === "pdf") {
    const tabs = previewTabs();
    const at = tabs.findIndex((t) => t.active);
    const next = n !== undefined ? n - 1 : (at + dir + tabs.length) % tabs.length;
    tabs[next]?.pick();
    return;
  }
  const list = [...S.files.keys()];
  if (!list.length) return;
  const at = S.current ? list.indexOf(S.current.path) : 0;
  const next = n !== undefined ? n - 1 : (at + dir + list.length) % list.length;
  if (list[next]) void openFile(list[next]);
}

/** ⌘W: closes the editor tab; with one tab left it goes to the welcome screen, and there it
 *  closes the window (⌘⇧W closes the window at once). */
async function closeEscalating() {
  if (settings.visible) return hideSettings();
  if (home.visible) return home.view !== "welcome" ? showHome("welcome") : window.close();
  if (S.current && S.files.size > 1) return closeTab(S.current.path);
  showHome("welcome");
}

/** Closes a file's tab (:q). Unsaved edits are saved first unless forced (:q!). */
async function closeTab(path: string, force = false) {
  const f = S.files.get(path);
  if (!f) return message("No file to close");
  if (!force && f.editor.text !== f.saved) {
    if (!autosaveOn()) return message(`${path} has unsaved edits: :w saves them, :q! drops them`, "error");
    if (!(await save(true)) || f.editor.text !== f.saved) return message(`${path} isn't saved yet: :q! drops its edits`, "error");
  }
  if (force && f.editor.text !== f.saved) f.editor.setText(f.saved);
  const list = [...S.files.keys()];
  const at = list.indexOf(path);
  f.editor.view.destroy();
  f.el.remove();
  S.files.delete(path);
  if (S.current === f) {
    S.current = null;
    const next = list[at + 1] ?? list[at - 1];
    if (next && S.files.has(next)) await openFile(next);
  }
  render();
}

async function reviewSession(s: Session) {
  if (!S.doc || !s.last_commit) return message("Nothing committed in that session yet");
  try {
    const diff = await td.diff(S.doc.id, s.base, s.last_commit);
    S.review = { session: s, title: `${s.identity} · ${s.branch}`, diff };
    openDrawer("review");
  } catch (e) {
    message(`Diff failed: ${(e as Error).message}`, "error");
  }
}

async function sessionAction(s: Session, what: "merge" | "end" | "discard") {
  if (what === "discard" && !confirm(`Drop ${s.branch}? Its changes are lost.`)) return;
  try {
    if (what === "merge") await td.sessionMerge(s.id);
    else if (what === "end") await td.sessionEnd(s.id);
    else await td.sessionDiscard(s.id);
    message(what === "discard" ? `Dropped ${s.branch}` : `Merged ${s.branch}`);
    if (S.review?.session?.id === s.id) S.review = null;
    await loadSessions();
    if (what !== "discard") pull();
  } catch (e) {
    message(`${what} failed: ${(e as Error).message}`, "error");
  }
}

// ------------------------------------------------------------------ focus, theme, rendering

// ------------------------------------------------------------------ text selected in the PDF

/** A selection from the PDF, in the editor: its file open, the range in visual mode. */
function showSelectionInEditor(t: SourceSelection) {
  void openFile(t.file).then(() => {
    const f = S.current;
    if (!f || f.path !== t.file) return;
    f.editor.selectVisual({ line: t.from.line - 1, ch: t.from.col }, { line: t.to.line - 1, ch: t.to.col }, t.mode);
    setFocus("source");
    if (t.note) message(t.note, "info");
  });
}

/** The source text of a range picked from the PDF. */
function sourceText(t: SourceSelection): string | null {
  const src = S.files.get(t.file)?.editor.text ?? S.texts[t.file];
  if (src == null) return null;
  const lines = src.split("\n").slice(t.from.line - 1, t.to.line);
  if (!lines.length) return null;
  if (t.mode === "visual-line") return lines.join("\n");
  if (lines.length === 1) return lines[0].slice(t.from.col, t.to.col + 1);
  lines[0] = lines[0].slice(t.from.col);
  lines[lines.length - 1] = lines[lines.length - 1].slice(0, t.to.col + 1);
  return lines.join("\n");
}

/** Right-click in the PDF: Look Up, Copy, Copy as LaTeX Source, Show in Editor, Ask Claude, Search. */
async function previewMenu(m: PdfContextMenu) {
  const flat = m.text.replace(/\s+/g, " ").trim();
  const selection = flat.length > 28 ? flat.slice(0, 26).trimEnd() + "…" : flat;
  const id = await td.previewMenu({ selection, canAsk: !!S.doc && !chatBox.disabled });
  if (id === "copy") pdf.copySelection();
  else if (id === "show") {
    if (flat) void pdf.sendSelection();
    else pdf.reverseAt(m.at);
  } else if (id === "copy-source") {
    const t = await pdf.selectionToSource();
    const text = t && sourceText(t);
    if (!t || !text) return message("Couldn't place the selection in the source", "error");
    td.clipboardWrite(text);
    message(t.approximate ? `Copied the LaTeX source (approximate): ${t.file}:${t.from.line}` : `Copied the LaTeX source from ${t.file}:${t.from.line}`);
  } else if (id === "search") window.open(`https://www.google.com/search?q=${encodeURIComponent(flat)}`, "_blank");
  else if (id === "ask") void askClaudeAbout(m.text);
}

/** Ask Claude About This: the selection quoted in the chat box, with where it is, ready to type. */
async function askClaudeAbout(text: string) {
  const t = await pdf.selectionToSource();
  if (!(S.agentOpen && S.sideTab === "claude")) toggleSidebar("claude", true);
  if (chatBox.disabled) return message("Claude isn't available on this server", "error");
  const quote = text
    .split("\n")
    .map((l) => (l.trim() ? `> ${l}` : ">"))
    .join("\n");
  const where = t ? `\n(${t.file}, line${t.to.line > t.from.line ? `s ${t.from.line}–${t.to.line}` : ` ${t.from.line}`})` : "";
  const body = `${quote}${where}\n\n`;
  const lines = body.split("\n");
  chatBox.editor.setText(body, { line: lines.length - 1, ch: 0 });
  setFocus("agent");
  if (chatBox.vim.mode !== "insert") chatBox.vim.feed("A");
}

function setFocus(p: typeof S.focus, move = true) {
  if (p !== "source") void flushAutosave();
  S.focus = p;
  $("source-pane").classList.toggle("focused", p === "source");
  $("pdf-pane").classList.toggle("focused", p === "pdf");
  if (move) {
    if (p === "source") S.current?.editor.focus();
    else if (p === "pdf") (S.previewTab === "log" ? $("log-view") : pdf.scroller).focus();
    else if (p === "agent") {
      // the chat box is off until the server runs Claude: focus the panel then
      if (!(S.sideTab === "claude" && !$("agent-input-wrap").hidden && chatBox.focus())) $("agent").focus();
    }
  }
  renderStatus();
}

function refocus() {
  setFocus(S.focus === "agent" && !S.agentOpen ? "source" : S.focus);
}

const systemDark = window.matchMedia("(prefers-color-scheme: dark)");

/** Light or dark right now, after Match system is worked out. */
function themeNow(): "light" | "dark" {
  const t = S.prefs.theme;
  return t === "system" ? (systemDark.matches ? "dark" : "light") : t;
}

function applyTheme() {
  const now = themeNow();
  document.body.dataset.theme = now === "dark" ? "terminal" : "paper";
  $("theme-btn").textContent = now === "dark" ? "Light" : "Dark";
  $("theme-btn").title = `${now === "dark" ? "Light" : "Dark"} theme (␣t). Match system is in Settings (⌘,)`;
}

/** ␣t: the other of light and dark, kept as the setting (so it no longer matches the system). */
function toggleTheme() {
  return setTheme(themeNow() === "dark" ? "light" : "dark");
}

async function setTheme(theme: ThemePref) {
  S.prefs = await td.setPrefs({ theme });
  applyTheme();
  settings.render();
}

function showSettings() {
  if (search.open) search.close(false);
  closeOutline();
  settings.show();
}

function hideSettings() {
  settings.hide();
  if (home.visible) home.el.focus();
  else refocus();
  render();
}

function message(text: string, kind: "info" | "error" = "info") {
  S.message = text;
  S.messageKind = kind;
  const m = $("message");
  m.textContent = text;
  m.className = kind === "error" ? "mono error" : "mono";
}

function render() {
  $("doc-title").textContent = S.doc ? S.doc.title : "No document";
  const c = $("commit");
  c.hidden = !S.commit;
  c.textContent = S.commit ? `main · ${S.commit.slice(0, 7)}` : "";
  $("empty-source").hidden = !!S.current;
  // a document with no text files yet: ways in that don't need an open file
  const emptyDoc = !S.current && !!S.doc;
  $("empty-text").textContent = emptyDoc ? `${S.doc!.title} has no text files yet.` : "Open a document from the server to start.";
  for (const id of ["empty-add", "empty-attach", "empty-outline", "empty-hint"]) $(id).hidden = !emptyDoc;
  renderTabs();
  renderPreview();
  renderClassChips();
  if (workshop) workshop.render();
  renderDirty();
  renderBuild();
  renderStatus();
  renderPdfInfo();
  renderDrawer();
}

function renderTabs() {
  const tabs = $("file-tabs");
  const list = [...S.files.keys()];
  // files a running Claude turn is writing to: edits to the same lines will have to be resolved
  const touched = chats?.touchedFiles() ?? new Set<string>();
  tabs.replaceChildren(
    ...list.map((p) => {
      const f = S.files.get(p)!;
      const dirty = f.editor.text !== f.saved;
      return h(
        "button",
        { class: "file-tab" + (f === S.current ? " active" : "") + (dirty ? " dirty" : ""), role: "tab", "aria-selected": String(f === S.current), onclick: () => (f === S.current ? f.editor.focus() : openFile(p)), onauxclick: (e: MouseEvent) => e.button === 1 && closeTab(p), draggable: "true", title: touched.has(p) ? "Claude is editing this file in a running turn" : "gt / gT switch tabs, :q closes. Drag out to save a copy", ondragstart: (e: DragEvent) => (e.preventDefault(), dragOut(p)) },
        h("span", { class: "tab-name", text: p }),
        touched.has(p) ? h("span", { class: "claude-editing", text: "✎" }) : null,
        dirty ? h("span", { class: "mod", text: "●" }) : null,
        h("span", { class: "x", role: "button", "aria-label": `Close ${p}`, title: "Close (:q)", text: "×", onclick: (e: MouseEvent) => (e.stopPropagation(), void closeTab(p)) }),
      );
    }),
  );
}

let dirtyCount = -1;
function renderDirty() {
  const n = dirtyFiles().length;
  if (n !== dirtyCount) {
    dirtyCount = n;
    renderTabs();
  }
  const cd = comments.dirty;
  const d = $("dirty");
  const edited = n ? `${n} edited` : "comments edited";
  let text = "";
  if (!autosaveOn()) text = n || cd ? `${edited} · :w saves and builds` : "";
  else if (S.saveState === "saving") text = "Saving…";
  else if (S.saveState === "failed" && (n || cd)) text = `${edited} · not saved yet, retrying`;
  else {
    const marked = dirtyFiles().filter((f) => firstConflict(f.editor.text) >= 0).length;
    // other edits are a second from saving: only files held back by markers are news
    text = marked ? `${marked} not saved: conflict markers` : "";
  }
  d.hidden = !text;
  d.textContent = text;
  d.classList.toggle("error", S.saveState === "failed" || text.includes("markers"));
}

function buildSummary() {
  if (S.buildState === "running") return "Building…";
  if (S.buildState === "none") return "Not built";
  const errs = S.diagnostics.filter((x) => x.kind === "error").length;
  const warns = S.diagnostics.length - errs;
  const when = S.builtAt ? ` ${ago(new Date(S.builtAt).toISOString())}` : "";
  const parts = [`${S.buildState === "ok" ? "Built" : "Failed"}${when}`];
  if (pdf?.pageCount) parts.push(`${pdf.pageCount} pages`);
  if (errs) parts.push(`${errs} error${errs > 1 ? "s" : ""}`);
  if (warns) parts.push(`${warns} warning${warns > 1 ? "s" : ""}`);
  return parts.join(" · ");
}

function renderBuild() {
  document.body.classList.toggle("doc-building", S.buildState === "running");
  const b = $("build-status");
  b.className = "build-status " + S.buildState;
  b.querySelector(".txt")!.textContent = buildSummary();
  $("drawer-hint").textContent = buildSummary();
}

function renderStatus() {
  renderSelectionChip();
  const f = S.current;
  const mode = $("mode");
  const v = f?.editor.vim;
  if (S.focus === "pdf") {
    mode.textContent = "PDF";
    mode.className = "mode";
  } else if (S.focus === "agent") {
    const m = chatBox?.editor.view.hasFocus ? chatBox.mode : null;
    mode.textContent = m === "insert" ? "C·INSERT" : m && m.startsWith("visual") ? "C·VISUAL" : m ? "C·NORMAL" : "CLAUDE";
    mode.className = "mode" + (m === "insert" ? " insert" : m?.startsWith("visual") ? " visual" : "");
  } else if (v) {
    const m = v.mode;
    mode.textContent = m === "visual-line" ? "V-LINE" : m === "visual-block" ? "V-BLOCK" : m === "operator-pending" ? "NORMAL" : m.toUpperCase();
    mode.className = "mode " + (m.startsWith("visual") ? "visual" : m === "insert" ? "insert" : m === "replace" ? "replace" : "");
  }
  syncExPalette();
  const cl = $("cmdline");
  if (v?.cmdline && v.cmdline.prefix !== ":") {
    cl.replaceChildren(v.cmdline.prefix + v.cmdline.text, h("span", { class: "cur", text: " " }));
  } else cl.replaceChildren();
  $("status-file").textContent = S.focus === "pdf" ? `PDF · page ${pdf.currentPage} of ${pdf.pageCount}` : f ? f.path : "";
  $("status-pos").textContent = v && S.focus === "source" ? `${v.cursor.line + 1}:${v.cursor.ch + 1}${v.recording ? `  recording @${v.recording.reg}` : ""}` : "";
  if (!paneLeader) $("showcmd").textContent = v?.showcmd ?? "";
  updateLeaderOverlay();
  if (v && v.message && v.message !== S.message) message(v.message);
}

function renderPdfInfo() {
  if (!pdf) return;
  $("pdf-info").textContent = pdf.pageCount ? `page ${pdf.currentPage} of ${pdf.pageCount} · ${pdf.fitWidth ? "fit width" : Math.round(pdf.scale * 100) + "%"}` : "";
  const l = $("latch-btn");
  l.textContent = pdf.latched ? "Latched to source" : "Free scroll";
  l.classList.toggle("on", pdf.latched);
  $("status-latch").textContent = pdf.latched ? "synctex: latched" : "synctex: free";
  $("pdf-note").textContent = pdf.message || "";
  if (S.focus === "pdf") renderStatus();
}

// ------------------------------------------------------------------ wiring

function wireUi() {
  $("doc-btn").onclick = showDocuments;
  $("brand-btn").onclick = () => showHome("welcome");
  $("comments-btn").onclick = () => toggleSidebar("comments");
  $("tab-claude").onclick = () => toggleSidebar("claude", true);
  $("tab-comments").onclick = () => toggleSidebar("comments", true);
  window.addEventListener("resize", () => search.reposition());
  $("open-docs").onclick = showDocuments;
  $("empty-add").onclick = () => addFilesDialog();
  $("empty-attach").onclick = () => attachVolume();
  $("empty-outline").onclick = () => showOutline("files");
  // with no file open, space keys still work from the empty source pane
  document.addEventListener("keydown", (e) => {
    if (S.current || !S.doc || home.visible || settings.visible || !$("overlay").hidden) return;
    const t = e.target as HTMLElement;
    if (t.closest("#agent, #pdf-pane, input, textarea, [contenteditable]")) return;
    paneLeaderKey(e);
  });
  $("theme-btn").onclick = toggleTheme;
  $("claude-btn").onclick = toggleAgent;
  $("agent-refresh").onclick = () => {
    loadSessions();
    if (S.doc) chats.load(S.doc.id);
  };
  $("latch-btn").onclick = toggleLatch;
  $("zoom-in").onclick = () => pdf.zoom(1.15);
  $("zoom-out").onclick = () => pdf.zoom(1 / 1.15);
  $("zoom-fit").onclick = () => pdf.zoom("fit");
  $("export-pdf-btn").onclick = () => runCommand("export-pdf");
  $("build-btn").onclick = () => runCommand("save-build");
  pdf.scroller.addEventListener("focus", () => setFocus("pdf", false));
  // the build log tab: scrolls like the PDF, gt / gT switch tabs, Esc goes back to the source
  const logView = $("log-view");
  let logG = false;
  logView.addEventListener("focus", () => setFocus("pdf", false));
  logView.addEventListener("keydown", (e) => {
    if (paneLeaderKey(e)) return;
    if (e.metaKey) return;
    const k = e.key;
    const by = (dy: number) => logView.scrollBy({ top: dy });
    let handled = true;
    if (logG && (k === "t" || k === "T")) stepTab(k === "t" ? 1 : -1);
    else if (logG && k === "g") logView.scrollTop = 0;
    else if (k === "g") {
      logG = true;
      e.preventDefault();
      return;
    } else if (k === "G") logView.scrollTop = logView.scrollHeight;
    else if (k === "j" || k === "ArrowDown") by(40);
    else if (k === "k" || k === "ArrowUp") by(-40);
    else if (e.ctrlKey && k === "d") by(logView.clientHeight / 2);
    else if (e.ctrlKey && k === "u") by(-logView.clientHeight / 2);
    else if (k === "Escape" || k === "i") setFocus("source");
    else handled = false;
    logG = false;
    if (handled) e.preventDefault();
  });
  for (const b of document.querySelectorAll<HTMLButtonElement>("#drawer .tab")) b.onclick = () => toggleDrawer(b.dataset.tab as typeof S.drawerTab);

  // the sidebar: Escape or ⌃w h (or a click in the text) goes back to the editor, open or not
  $("agent").addEventListener("keydown", (e) => {
    if (interruptKey(e)) return;
    const inText = (e.target as HTMLElement).tagName === "TEXTAREA" || (e.target as HTMLElement).tagName === "INPUT";
    if (!inText && paneLeaderKey(e)) return;
    if (e.ctrlKey && e.key === "w") {
      agentW = true;
      e.preventDefault();
      return;
    }
    if (agentW && (e.key === "h" || e.key === "w" || e.key === "p")) {
      agentW = false;
      e.preventDefault();
      setFocus(e.key === "p" ? "pdf" : "source");
      return;
    }
    agentW = false;
    if (e.key === "Escape" && !e.defaultPrevented) {
      e.preventDefault();
      setFocus("source");
    } else if (!inText && e.key === "i") setFocus("source");
  });
  $("agent").addEventListener("mousedown", (e) => {
    if (!(e.target as HTMLElement).closest("textarea, input, button")) setFocus("agent", false);
  });

  // panes: Ctrl-w h/l from the PDF and the agent box, Escape back to the source
  pdf.scroller.addEventListener(
    "keydown",
    (e) => {
      if (paneLeaderKey(e)) e.stopImmediatePropagation();
    },
    true,
  );
  pdf.scroller.addEventListener("keydown", (e) => {
    if (e.ctrlKey && e.key === "w") {
      wPending = true;
      e.preventDefault();
      return;
    }
    if (wPending && (e.key === "h" || e.key === "w" || e.key === "p")) {
      wPending = false;
      setFocus("source");
      e.preventDefault();
      return;
    }
    wPending = false;
    if (e.key === "Escape" || e.key === "i") setFocus("source");
  });

  chatBox.editor.view.contentDOM.addEventListener("focus", () => setFocus("agent", false));

  // palette keys
  const pin = $<HTMLInputElement>("palette-input");
  pin.addEventListener("input", () => updatePalette());
  pin.addEventListener("keydown", (e) => {
    if (!palette) return;
    const move = (d: number) => {
      palette!.sel = Math.max(0, Math.min(palette!.items.length - 1, palette!.sel + d));
      renderPalette();
    };
    if (e.key === "Escape") closePalette();
    else if (e.key === "Enter") pick(palette.sel);
    else if (e.key === "ArrowDown" || (e.ctrlKey && (e.key === "n" || e.key === "j"))) move(1);
    else if (e.key === "ArrowUp" || (e.ctrlKey && (e.key === "p" || e.key === "k"))) move(-1);
    else return;
    e.preventDefault();
  });
  $("overlay").addEventListener("mousedown", (e) => e.target === $("overlay") && closePalette());
  // clicks in the ex palette leave the keys with vim
  $("palette").addEventListener("mousedown", (e) => {
    if (palette?.mode === "ex" && (e.target as HTMLElement).id !== "palette-input") e.preventDefault();
  });

  // login
  $("login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const c = await td.login($<HTMLInputElement>("login-url").value.trim(), $<HTMLInputElement>("login-token").value.trim());
    if (!c.connected) $("login-error").textContent = c.error ?? "Could not connect";
    else {
      $("login").hidden = true;
      serverLabel = c.url.replace(/^https?:\/\//, "");
      me = c.name ?? me;
      showHome("welcome");
    }
  });

  // split drag
  const split = $("split");
  split.addEventListener("mousedown", (e) => {
    e.preventDefault();
    const panes = $("panes").getBoundingClientRect();
    const move = (ev: MouseEvent) => {
      const w = Math.max(260, Math.min(panes.width - 300, panes.right - ev.clientX));
      $("pdf-pane").style.width = `${w}px`;
      search.reposition();
    };
    const up = () => {
      search.reposition();
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  });

  window.texdojoCommands.on((cmd) => runCommand(cmd));

  window.texdojoCommands.onQuit(
    () => [...dirtyFiles().map((f) => f.path), ...(comments.dirty ? ["comments"] : [])],
    () => save(),
  );
  window.addEventListener("blur", () => void flushAutosave());
  window.addEventListener("beforeunload", (e) => {
    if (hasUnsaved()) e.returnValue = "unsaved";
  });
  setInterval(renderBuild, 30_000);
}
let wPending = false;
let agentW = false;

/** ⌘. or ⌃C interrupts Claude's turn in the chat on screen (never Escape). */
function interruptKey(e: KeyboardEvent): boolean {
  if (!((e.metaKey && e.key === ".") || (e.ctrlKey && !e.metaKey && e.key === "c"))) return false;
  const ta = e.target as HTMLTextAreaElement;
  // ⌃C with text selected in the box is copy on other platforms; only interrupt with nothing selected
  if (e.ctrlKey && ta?.selectionStart !== undefined && ta.selectionStart !== ta.selectionEnd) return false;
  e.preventDefault();
  if (chats.live()) chats.interrupt().catch((err) => message(`Interrupt failed: ${err.message}`, "error"));
  else message("Claude isn't working in this chat");
  return true;
}

/** ␣n: a new chat, in the Claude panel. */
function newChatKey() {
  if (!(S.agentOpen && S.sideTab === "claude")) toggleSidebar("claude", true);
  chats.newChat();
  setFocus("agent");
}

/** ␣a: accept edits ⇄ manual for the chat on screen (or the next new one). */
function acceptKey() {
  chats.toggleAccept().catch((err) => message(err.message, "error"));
}

function ago(iso: string): string {
  const t = Date.parse(iso);
  if (!t) return "";
  const s = (Date.now() - t) / 1000;
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 86400 * 2) return "yesterday";
  return new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

(window as unknown as { __td: unknown }).__td = S;
(window as unknown as { __chats: () => unknown }).__chats = () => chats;
boot().catch((e) => message(String(e?.message ?? e), "error"));
