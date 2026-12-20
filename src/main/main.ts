// Electron main process: the window, the server connection and every network call.

import { pdfFileName } from "../shared/names.js";
import { app, BrowserWindow, systemPreferences, clipboard, type WebContents, ClipboardItem, dialog, ipcMain, Menu, nativeImage, nativeTheme, Notification, safeStorage, shell, type MenuItemConstructorOptions } from "electron";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { AsyncLocalStorage } from "node:async_hooks";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, normalize, sep } from "node:path";
import { gunzipSync } from "node:zlib";
import type { AcceptMode, BuildOutputs, ClassCall, FileOpsRequest, NewBoard, Connection, OpenedDocument, Prefs, PreviewMenu, PreviewMenuItem, PrintPage, SpellMenu, SpellMenuItem, WordScope, RunEvent, SaveOptions, SnippetBuild, StartRun, StreamEvent } from "../shared/types.js";
import { Api } from "./api.js";
import { byId } from "../shared/commands.js";
import { LAYOUT, type MenuEntry } from "../shared/layout.js";
import { writeZip } from "./zip.js";
import { scanFolder, type FolderScan } from "./folder.js";
import type { TarEntry } from "./tar.js";
import { scan, Volumes } from "./volumes.js";
import { Updates } from "./updates.js";
import { DocWatch } from "./watch.js";
import { applyCorners } from "./corners.js";

let api: Api | null = null;
let connection: Connection = { url: "", connected: false };

// ------------------------------------------------------------------ windows
//
// One window per document: each editor window holds at most one open document, and opening
// a document that another window holds brings that window to the front instead. ⌘⇧N opens a
// new window on the welcome screen.

interface Win {
  win: BrowserWindow;
  /** The document the window has open. */
  doc: string | null;
  /** Every document opened in it, whose attached folders are ejected when it closes. */
  docs: Set<string>;
  watch: DocWatch;
}
const wins = new Map<number, Win>();
/** The editor window used last, for menu commands and dialogs with no window of their own. */
let lastFocused: BrowserWindow | null = null;

const editorWindows = () => [...wins.values()].map((w) => w.win).filter((w) => !w.isDestroyed());
/** The window commands go to: the focused editor window, or the one used last. */
function current(): BrowserWindow | null {
  const f = BrowserWindow.getFocusedWindow();
  if (f && wins.has(f.webContents.id)) return f;
  if (lastFocused && !lastFocused.isDestroyed()) return lastFocused;
  return editorWindows()[0] ?? null;
}
/** The renderer whose IPC call is being handled (it carries through awaits and callbacks). */
const caller = new AsyncLocalStorage<WebContents>();
/** The window behind the IPC call being handled, else the current one: dialogs sit on it. */
const callerWindow = (): BrowserWindow | null => {
  const wc = caller.getStore();
  return (wc && !wc.isDestroyed() && BrowserWindow.fromWebContents(wc)) || current();
};
const broadcast = (channel: string, ...args: unknown[]) => {
  for (const w of editorWindows()) w.webContents.send(channel, ...args);
};
/** The window that holds `doc`, other than `except`. */
const holderOf = (doc: string, except?: number) => [...wins.entries()].find(([id, w]) => id !== except && w.doc === doc && !w.win.isDestroyed())?.[1];

/** Per open document: the commit the files came from and their bytes at that commit. */
const opened = new Map<string, { base: string; files: Map<string, Buffer> }>();

// ------------------------------------------------------------------ login

const loginFile = () => join(app.getPath("userData"), "login.bin");

function cliLogin(): { url: string; token: string } | null {
  const candidates = [
    join(homedir(), "Library", "Application Support", "texdojo", "login.toml"),
    join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "texdojo", "login.toml"),
  ];
  for (const f of candidates) {
    if (!existsSync(f)) continue;
    const t = readFileSync(f, "utf8");
    const get = (k: string) => new RegExp(`^\\s*${k}\\s*=\\s*"([^"]*)"`, "m").exec(t)?.[1];
    const url = get("url");
    const token = get("token");
    if (url && token) return { url, token };
  }
  return null;
}

function savedLogin(): { url: string; token: string } | null {
  try {
    if (!existsSync(loginFile()) || !safeStorage.isEncryptionAvailable()) return null;
    return JSON.parse(safeStorage.decryptString(readFileSync(loginFile())));
  } catch {
    return null;
  }
}

async function connect(l: { url: string; token: string } | null): Promise<Connection> {
  if (!l) return (connection = { url: "", connected: false, error: "No login. Run `texdojo login` or sign in here." });
  const a = new Api(l.url, l.token);
  try {
    const me = await a.whoami();
    api = a;
    connection = { url: l.url, connected: true, name: me.name };
  } catch (e) {
    connection = { url: l.url, connected: false, error: String((e as Error).message ?? e) };
  }
  return connection;
}

function need(): Api {
  if (!api) throw new Error("Not connected to a TeX dojo server");
  return api;
}

// ------------------------------------------------------------------ prefs

const prefsFile = () => join(app.getPath("userData"), "prefs.json");
const DEFAULT_PREFS: Prefs = { theme: "system", lastDocument: null, latch: true, vimrc: "", labelKeys: "aoeuidhtnspyfgcrlqjkxbmwvz", autosave: true, updateChannel: "stable", leaderDelay: 1000, displayJk: true, scrolloff: 7, spellComments: false };
function readPrefs(): Prefs {
  let p: Prefs;
  try {
    p = { ...DEFAULT_PREFS, ...JSON.parse(readFileSync(prefsFile(), "utf8")) };
  } catch {
    p = { ...DEFAULT_PREFS };
  }
  // the first themes were named after the mockups
  const old = p.theme as string;
  if (old === "paper") p.theme = "light";
  else if (old === "terminal") p.theme = "dark";
  else if (old !== "light" && old !== "dark") p.theme = "system";
  return p;
}

/** Native parts (dialogs, menus, the renderer's prefers-color-scheme) follow the theme setting. */
function applyNativeTheme(p: Prefs) {
  nativeTheme.themeSource = p.theme;
  for (const w of editorWindows()) w.setBackgroundColor(nativeTheme.shouldUseDarkColors ? "#0e0f12" : "#e9e8e3");
}

// ------------------------------------------------------------------ documents

function isText(path: string, data: Buffer): boolean {
  if (/\.(pdf|png|jpe?g|gif|eps|ps|zip|gz|ttf|otf|woff2?|pfb|tfm|svgz)$/i.test(path)) return false;
  if (data.length > 4 * 1024 * 1024) return false;
  if (data.includes(0)) return false;
  return Buffer.from(data.toString("utf8"), "utf8").equals(data);
}

async function openDoc(id: string): Promise<OpenedDocument> {
  const a = need();
  const doc = await a.document(id);
  const { commit, entries } = await a.archive(doc.id);
  const files = new Map(entries.map((e) => [e.path, e.data] as const));
  const base = commit ?? doc.head ?? "";
  opened.set(doc.id, { base, files });
  const text: Record<string, string> = {};
  const binary: string[] = [];
  for (const [p, d] of files) {
    if (isText(p, d)) text[p] = d.toString("utf8");
    else binary.push(p);
  }
  return { doc, commit: base, text, binary };
}

async function save(id: string, files: Record<string, string>, deleted: string[], message?: string, opts: SaveOptions = {}) {
  const a = need();
  const o = opened.get(id);
  if (!o) throw new Error("Document is not open");
  const changed = Object.entries(files)
    .map(([path, t]) => ({ path, data: Buffer.from(t, "utf8") }))
    .filter((e) => !o.files.get(e.path)?.equals(e.data));
  const del = deleted.filter((p) => o.files.has(p));
  if (!changed.length && !del.length) return { commit: o.base, committed: false, written: [], deleted: [] };
  const r = await a.putFiles(id, o.base, changed, del, message, { autosave: !!opts.autosave, merge: true });
  for (const e of changed) o.files.set(e.path, e.data);
  for (const p of del) o.files.delete(p);
  o.base = r.commit;
  return r;
}

async function outputs(id: string, main: string): Promise<BuildOutputs> {
  const a = need();
  const stem = basename(main).replace(/\.[^.]+$/, "");
  const [pdf, sync, log, snip] = await Promise.all([
    a.output(id, `${stem}.pdf`),
    a.output(id, `${stem}.synctex.gz`),
    a.output(id, `${stem}.log`),
    a.output(id, `${stem}.snippets.json`).catch(() => null),
  ]);
  let snippets: SnippetBuild | null = null;
  if (snip) {
    try {
      snippets = JSON.parse(snip.toString("utf8")) as SnippetBuild;
    } catch {
      snippets = null;
    }
  }
  let synctex: string | null = null;
  if (sync) {
    try {
      synctex = gunzipSync(sync).toString("utf8");
    } catch {
      synctex = sync.toString("utf8");
    }
  }
  return { pdf: pdf ? new Uint8Array(pdf) : null, synctex, log: log?.toString("utf8") ?? null, snippets };
}

/** A board's last kept build, shaped like a document's outputs. */
async function boardOutputs(id: string, name: string): Promise<BuildOutputs> {
  const b = await need().boardBuild(id, name);
  if (!b) return { pdf: null, synctex: null, log: null, snippets: null };
  let synctex: string | null = null;
  if (b.synctex) {
    try {
      synctex = gunzipSync(b.synctex).toString("utf8");
    } catch {
      synctex = b.synctex.toString("utf8");
    }
  }
  return { pdf: b.pdf ? new Uint8Array(b.pdf) : null, synctex, log: null, snippets: b.build };
}

// ------------------------------------------------------------------ export to disk

/** A server path made safe to join under a folder: no absolute paths, no "..". */
function safeRel(p: string): string | null {
  const n = normalize(p).replace(/^([/\\])+/, "");
  if (!n || n === "." || n.split(/[/\\]/).includes("..")) return null;
  return n;
}

function freePath(p: string): string {
  if (!existsSync(p)) return p;
  for (let i = 2; ; i++) {
    const q = `${p}-${i}`;
    if (!existsSync(q)) return q;
  }
}

/**
 * Writes a document to the local disk: its PDF, or its source as a zip or a folder. The
 * source is the server's saved version, with `overrides` (the editor's unsaved text) on top,
 * so what lands on disk is what the editor shows. Returns the path, or null if cancelled.
 */
async function exportDoc(id: string, what: "pdf" | "zip" | "folder", overrides: Record<string, string> = {}): Promise<string | null> {
  const a = need();
  const doc = await a.document(id);
  const downloads = app.getPath("downloads");
  if (what === "pdf") {
    const pdf = await a.pdf(id);
    if (!pdf) throw new Error("This document has no PDF yet: build it first");
    const r = await dialog.showSaveDialog(callerWindow()!, { title: "Export PDF", defaultPath: join(downloads, pdfFileName(doc.title, doc.slug)), filters: [{ name: "PDF", extensions: ["pdf"] }] });
    if (r.canceled || !r.filePath) return null;
    writeFileSync(r.filePath, pdf);
    shell.showItemInFolder(r.filePath);
    return r.filePath;
  }
  const { entries } = await a.archive(id);
  const files = new Map(entries.filter((e) => !e.path.startsWith(".texdojo/")).map((e) => [e.path, e.data] as const));
  for (const [p, t] of Object.entries(overrides)) if (!p.startsWith(".texdojo/")) files.set(p, Buffer.from(t, "utf8"));
  const list = [...files].map(([path, data]) => ({ path: safeRel(path), data })).filter((e): e is { path: string; data: Buffer } => !!e.path);
  if (what === "zip") {
    const r = await dialog.showSaveDialog(callerWindow()!, { title: "Export Source as Zip", defaultPath: join(downloads, `${doc.slug}.zip`), filters: [{ name: "Zip archive", extensions: ["zip"] }] });
    if (r.canceled || !r.filePath) return null;
    writeFileSync(r.filePath, writeZip(list.map((e) => ({ path: `${doc.slug}/${e.path.split(sep).join("/")}`, data: e.data }))));
    shell.showItemInFolder(r.filePath);
    return r.filePath;
  }
  const r = await dialog.showOpenDialog(callerWindow()!, { title: "Export Source to Folder", message: `A folder named ${doc.slug} is made inside the one you pick.`, defaultPath: downloads, buttonLabel: "Export Here", properties: ["openDirectory", "createDirectory"] });
  if (r.canceled || !r.filePaths[0]) return null;
  const root = freePath(join(r.filePaths[0], doc.slug));
  for (const e of list) {
    const p = join(root, e.path);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, e.data);
  }
  shell.showItemInFolder(join(root, list.find((e) => e.path === doc.main)?.path ?? list[0]?.path ?? ""));
  return root;
}

/** Saves one snippet's cropped page where the user picks. */
async function exportSnippet(id: string, page: number, name: string, board?: string): Promise<string | null> {
  const a = need();
  const pdf = board ? await a.boardPagePdf(id, board, page) : await a.snippetPdf(id, page);
  const r = await dialog.showSaveDialog(callerWindow()!, { title: "Export Snippet", defaultPath: join(app.getPath("downloads"), name), filters: [{ name: "PDF", extensions: ["pdf"] }] });
  if (r.canceled || !r.filePath) return null;
  writeFileSync(r.filePath, pdf);
  shell.showItemInFolder(r.filePath);
  return r.filePath;
}

/** Appends `text` to `path` in another document, as one commit on its head. */
async function appendToDocument(id: string, path: string, text: string): Promise<{ commit: string }> {
  const a = need();
  const rel = safeRel(path);
  if (!rel) throw new Error(`${path} is not a file name in a document`);
  const { commit, entries } = await a.archive(id);
  const cur = entries.find((e) => e.path === rel)?.data.toString("utf8") ?? "";
  const sepr = !cur || cur.endsWith("\n\n") ? "" : cur.endsWith("\n") ? "\n" : "\n\n";
  const data = Buffer.from(cur + sepr + text.replace(/\s*$/, "\n"), "utf8");
  const r = await a.putFiles(id, commit ?? "", [{ path: rel, data }], [], `Add a snippet to ${rel}`);
  return { commit: r.commit };
}

// ------------------------------------------------------------------ print

const esc = (t: string) => t.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * Prints pages the renderer drew from the PDF (pdf.js at print resolution), through a hidden
 * window and the system print dialog. Each page gets its own CSS page of its own size, so
 * landscape and odd sizes print as they are (checked with printToPDF: mixed letter, landscape
 * and small pages come out one page each at their own size). The dialog starts on the first
 * page's size and orientation.
 */
async function printPages(title: string, pages: PrintPage[]): Promise<boolean> {
  if (!pages.length) throw new Error("Nothing to print");
  const dir = mkdtempSync(join(tmpdir(), "texdojo-print-"));
  const sizes = new Map<string, string>(); // "w x h" → @page name
  const body = pages
    .map((p, i) => {
      writeFileSync(join(dir, `p${i + 1}.png`), Buffer.from(p.png));
      const key = `${p.width.toFixed(2)}pt ${p.height.toFixed(2)}pt`;
      if (!sizes.has(key)) sizes.set(key, `s${sizes.size}`);
      return `<div class="pg" style="page:${sizes.get(key)};width:${p.width.toFixed(2)}pt;height:${p.height.toFixed(2)}pt"><img src="p${i + 1}.png"></div>`;
    })
    .join("\n");
  const css = [...sizes].map(([size, name]) => `@page ${name} { size: ${size}; margin: 0 }`).join("\n");
  writeFileSync(
    join(dir, "index.html"),
    `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>
@page { margin: 0 }
${css}
html, body { margin: 0; padding: 0; background: #fff }
.pg { display: flex; align-items: center; justify-content: center; overflow: hidden; break-after: page }
.pg:last-child { break-after: auto }
.pg img { max-width: 100%; max-height: 100%; object-fit: contain }
</style></head><body>${body}</body></html>`,
  );
  const pw = new BrowserWindow({ show: false, webPreferences: { sandbox: true, javascript: false } });
  try {
    await pw.loadFile(join(dir, "index.html"));
    const { width, height } = pages[0];
    const landscape = width > height;
    const um = (pt: number) => Math.round((pt / 72) * 25400);
    return await new Promise<boolean>((resolve, reject) =>
      pw.webContents.print(
        {
          silent: false,
          printBackground: true,
          landscape,
          margins: { marginType: "none" },
          pageSize: { width: um(Math.min(width, height)), height: um(Math.max(width, height)) },
        },
        (ok, why) => (ok || /cancel/i.test(why) ? resolve(ok) : reject(new Error(why))),
      ),
    );
  } finally {
    pw.destroy();
    rmSync(dir, { recursive: true, force: true });
  }
}

// ------------------------------------------------------------------ new document from a folder

async function pickFolder(): Promise<FolderScan | null> {
  const r = await dialog.showOpenDialog(callerWindow()!, { title: "Start a Document from a Folder", message: "Pick the folder that holds the .tex files. Build output and hidden files are left out.", defaultPath: homedir(), buttonLabel: "Use This Folder", properties: ["openDirectory"] });
  if (r.canceled || !r.filePaths[0]) return null;
  return scanFolder(r.filePaths[0]);
}

/**
 * Makes an empty document, then uploads the folder's files as its first commit (removing
 * whatever the empty template had) and points the document at the chosen main file.
 */
async function createFromFolder(req: { title: string; slug?: string; engine?: string }, dir: string, main: string | null) {
  const a = need();
  const scan = scanFolder(dir); // again: the folder may have changed since the form read it
  if (!scan.files.length) throw new Error("That folder has no files to copy");
  const doc = await a.createDocument({ ...req, template: "empty" });
  const { commit, entries } = await a.archive(doc.id);
  const files = scan.files.map((f) => ({ path: f.path, data: readFileSync(join(dir, f.path)) }));
  const keep = new Set(files.map((f) => f.path));
  const del = entries.map((e) => e.path).filter((p) => !keep.has(p) && !p.startsWith(".texdojo/"));
  await a.putFiles(doc.id, commit ?? doc.head ?? "", files, del, `Copy of the local folder ${basename(dir)}`);
  if (main && main !== doc.main) await a.updateDocument(doc.id, { main });
  return a.document(doc.id);
}

// ------------------------------------------------------------------ drag out

/** A 32×32 page with a folded corner, for the drag image. */
const dragIcon = (() => {
  const n = 32;
  const px = Buffer.alloc(n * n * 4);
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const inPage = x >= 6 && x <= 25 && y >= 3 && y <= 28 && !(x > 18 && y < 3 + (x - 18));
      const edge = inPage && (x === 6 || x === 25 || y === 3 || y === 28 || x - 18 === y - 3 || (x > 18 && y === 3 + (x - 18)));
      const fold = x >= 19 && x <= 25 && y >= 3 && y <= 10 && x - 19 <= y - 3 && (x === 19 || y === 10);
      const line = inPage && !edge && x >= 10 && x <= 21 && y >= 14 && y <= 24 && y % 3 === 2;
      const i = (y * n + x) * 4; // BGRA
      const c = edge || fold ? [90, 90, 90, 255] : line ? [170, 160, 150, 255] : inPage ? [250, 250, 250, 255] : [0, 0, 0, 0];
      px[i] = c[0];
      px[i + 1] = c[1];
      px[i + 2] = c[2];
      px[i + 3] = c[3];
    }
  return nativeImage.createFromBitmap(px, { width: n, height: n });
})();

/** Starts an OS drag of document files: written to a temp folder first, as Finder needs a path. */
function dragOut(e: Electron.IpcMainEvent, id: string, paths: string[], texts: Record<string, string>) {
  const o = opened.get(id);
  const root = join(app.getPath("temp"), "texdojo-drag", id.slice(0, 12));
  const files: string[] = [];
  for (const p of paths) {
    const rel = safeRel(p);
    const data = texts[p] !== undefined ? Buffer.from(texts[p], "utf8") : o?.files.get(p);
    if (!rel || !data) continue;
    const f = join(root, rel);
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, data);
    files.push(f);
  }
  if (!files.length) return;
  e.sender.startDrag(files.length === 1 ? { file: files[0], icon: dragIcon } : { file: files[0], files, icon: dragIcon });
}

// ------------------------------------------------------------------ IPC

function handle(name: string, fn: (...args: any[]) => unknown) {
  ipcMain.handle(name, async (e, ...args) => caller.run(e.sender, () => fn(...args)));
}

/** Sends a stream event to the window that started the stream. */
function send(streamId: string, ev: StreamEvent | RunEvent) {
  const wc = caller.getStore();
  if (wc && !wc.isDestroyed()) wc.send("stream", streamId, ev);
}

/** Run event streams the renderer follows, by stream id. */
const follows = new Map<string, AbortController>();

let lastUpdatePhase = "";
const updates = new Updates((s) => {
  broadcast("update", s);
  // the app menu's update item follows the state
  if (s.phase !== lastUpdatePhase) menu();
  lastUpdatePhase = s.phase;
}, () => readPrefs().updateChannel);

const volumes = new Volumes(
  () => api,
  (doc, vols) => broadcast("volumes", doc, vols),
);

/** Copies files (and folders) from disk into the document as one commit, or into a chat's session. */
async function addFiles(id: string, paths: string[], sessionId?: string): Promise<{ added: string[]; commit?: string }> {
  const a = need();
  const entries: TarEntry[] = [];
  for (const p of paths) {
    const st = statSync(p);
    if (st.isDirectory()) {
      const top = basename(p);
      for (const rel of scan(p).keys()) entries.push({ path: `${top}/${rel}`, data: readFileSync(join(p, rel)) });
    } else if (st.isFile()) entries.push({ path: basename(p), data: readFileSync(p) });
  }
  if (!entries.length) return { added: [] };
  const added = entries.map((e) => e.path);
  if (sessionId) {
    await a.putSessionFiles(sessionId, entries);
    return { added };
  }
  const o = opened.get(id);
  if (!o) throw new Error("Document is not open");
  const r = await a.putFiles(id, o.base, entries, [], `Add ${added.length === 1 ? added[0] : `${added.length} files`}`);
  for (const e of entries) o.files.set(e.path, e.data);
  o.base = r.commit;
  return { added, commit: r.commit };
}

function setupIpc() {
  handle("connection", () => connection);
  handle("login", async (url: string, token: string) => {
    const c = await connect({ url, token });
    if (c.connected && safeStorage.isEncryptionAvailable()) {
      mkdirSync(dirname(loginFile()), { recursive: true });
      writeFileSync(loginFile(), safeStorage.encryptString(JSON.stringify({ url, token })));
    }
    return c;
  });
  handle("listDocuments", (q?: string, archived?: boolean) => need().listDocuments(q, archived));
  handle("createDocument", (req: { title: string; slug?: string; template?: string; engine?: string }) => need().createDocument(req));
  handle("updateDocument", (id: string, patch: Record<string, unknown>) => need().updateDocument(id, patch));
  handle("thumbnail", async (id: string) => {
    const b = await need().pdf(id);
    return b ? new Uint8Array(b) : null;
  });
  handle("allSessions", (status?: string) => need().allSessions(status));
  handle("whoami", async () => (api ? api.whoami().catch(() => null) : null));
  handle("focusIfOpen", (id: string) => {
    const other = holderOf(id, caller.getStore()?.id);
    if (!other) return false;
    if (other.win.isMinimized()) other.win.restore();
    other.win.focus();
    other.win.webContents.send("command", "show-document");
    return true;
  });
  handle("open", async (id: string) => {
    const o = await openDoc(id);
    const w = wins.get(caller.getStore()?.id ?? -1);
    if (w) {
      w.doc = o.doc.id;
      w.docs.add(o.doc.id);
    }
    return o;
  });
  handle("pull", openDoc);
  ipcMain.on("watch", (e, id: string | null) => wins.get(e.sender.id)?.watch.watch(id));
  handle("save", save);
  handle("build", async (id: string, streamId: string) => {
    try {
      await need().build(id, (ev) => send(streamId, ev));
    } catch (e) {
      send(streamId, { type: "error", message: String((e as Error).message ?? e) });
    }
  });
  handle("buildLog", async (id: string, bid: string, streamId: string) => {
    try {
      await need().buildLog(id, bid, (ev) => send(streamId, ev));
    } catch (e) {
      send(streamId, { type: "error", message: String((e as Error).message ?? e) });
    }
  });
  handle("outputs", outputs);
  handle("boards", (id: string) => need().boards(id));
  handle("classApi", (call: ClassCall) => need().classApi(call.method, call.path, call.body));
  handle("specimenPdf", async (name: string, variant: string, specimen: string) => {
    const b = await need().specimenPdf(name, variant, specimen);
    return b ? new Uint8Array(b) : null;
  });
  handle("newBoard", (id: string, req: NewBoard, dryRun?: boolean) => need().newBoard(id, req, dryRun));
  handle("deleteBoard", (id: string, name: string) => need().deleteBoard(id, name));
  handle("buildBoard", async (id: string, name: string, streamId: string) => {
    try {
      await need().buildBoard(id, name, (ev) => send(streamId, ev));
    } catch (e) {
      send(streamId, { type: "error", message: String((e as Error).message ?? e) });
    }
  });
  handle("boardOutputs", boardOutputs);
  handle("promote", (id: string, name: string, snippet: string, force?: boolean) => need().promote(id, name, snippet, force));
  handle("unwrap", (id: string, path: string, text: string, from?: number, to?: number) => need().unwrap(id, path, text, from, to));
  handle("fileOps", (id: string, req: FileOpsRequest) => need().fileOps(id, req));
  handle("fileChanges", (id: string, since: string) => need().fileChanges(id, since));
  handle("spellCheck", (id: string, words: string[]) => need().spellCheck(id, words));
  handle("spellSuggest", (id: string, word: string) => need().spellSuggest(id, word));
  handle("spellAsk", (id: string, word: string, sentence: string) => need().spellAsk(id, word, sentence));
  handle("spellWord", (id: string, word: string, scope: WordScope, remove?: boolean) => need().spellWord(id, word, scope, remove));
  handle("versions", (id: string) => need().versions(id));
  handle("diff", (id: string, from: string, to: string) => need().diff(id, from, to));
  handle("sessions", (id: string) => need().sessions(id));
  handle("openSession", (id: string) => need().openSession(id));
  handle("sessionArchive", async (sid: string) => {
    const out: Record<string, string> = {};
    for (const e of await need().sessionArchive(sid)) if (isText(e.path, e.data)) out[e.path] = e.data.toString("utf8");
    return out;
  });
  handle("sessionEnd", (sid: string) => need().sessionEnd(sid));
  handle("sessionMerge", (sid: string) => need().sessionMerge(sid));
  handle("sessionDiscard", (sid: string) => need().sessionDiscard(sid));
  handle("agentStatus", () => (api ? api.agentStatus() : "unavailable"));
  handle("runs", (doc: string) => need().runs(doc));
  handle("run", (rid: string) => need().run(rid));
  handle("startRun", (doc: string, req: StartRun) => need().startRun(doc, req));
  handle("followRun", async (rid: string, after: number, streamId: string) => {
    const ctl = new AbortController();
    follows.set(streamId, ctl);
    try {
      await need().followRun(rid, after, (ev) => send(streamId, ev), ctl.signal);
    } catch (e) {
      if (!ctl.signal.aborted) send(streamId, { type: "error", message: String((e as Error).message ?? e) });
    } finally {
      follows.delete(streamId);
    }
  });
  ipcMain.on("unfollowRun", (_e, streamId: string) => follows.get(streamId)?.abort());
  handle("runMessage", (rid: string, text: string) => need().runMessage(rid, text));
  handle("runInterrupt", (rid: string) => need().runInterrupt(rid));
  handle("runStop", (rid: string) => need().runStop(rid));
  handle("runModel", (rid: string, model?: string, effort?: string) => need().runModel(rid, model, effort));
  handle("runAccept", (rid: string, mode: AcceptMode) => need().runAccept(rid, mode));
  handle("runTitle", (rid: string, title: string) => need().runTitle(rid, title));
  handle("runTurns", (rid: string) => need().runTurns(rid));
  handle("revertTurn", (rid: string, turn: number) => need().revertTurn(rid, turn));
  handle("turnReviewed", (rid: string, turn: number) => need().turnReviewed(rid, turn));
  handle("pdfAt", async (id: string, rev: string) => {
    const b = await need().pdf(id, rev);
    return b ? new Uint8Array(b) : null;
  });
  handle("addFiles", addFiles);
  handle("pickFiles", async () => {
    const r = await dialog.showOpenDialog(callerWindow()!, { title: "Add files to the document", buttonLabel: "Add", properties: ["openFile", "openDirectory", "multiSelections"] });
    return r.canceled ? [] : r.filePaths;
  });
  handle("volumes", (doc: string) => volumes.listed(doc));
  handle("attachVolume", async (doc: string, path?: string) => {
    if (!path) {
      const r = await dialog.showOpenDialog(callerWindow()!, { title: "Attach a folder read-only", buttonLabel: "Attach", properties: ["openDirectory"] });
      if (r.canceled || !r.filePaths[0]) return null;
      path = r.filePaths[0];
    }
    const taken = (await need().volumes(doc)).map((v) => v.name);
    return volumes.attach(doc, path, taken);
  });
  handle("ejectVolume", (doc: string, name: string) => volumes.eject(doc, name));
  ipcMain.on("notify", (e, title: string, body: string) => {
    const w = BrowserWindow.fromWebContents(e.sender);
    if (w && !w.isFocused() && Notification.isSupported()) new Notification({ title, body, silent: false }).show();
  });
  handle("getPrefs", readPrefs);
  handle("setPrefs", (p: Partial<Prefs>) => {
    const next = { ...readPrefs(), ...p };
    mkdirSync(dirname(prefsFile()), { recursive: true });
    writeFileSync(prefsFile(), JSON.stringify(next, null, 2));
    if (p.theme) applyNativeTheme(next);
    if (p.updateChannel) updates.channelChanged();
    return next;
  });
  handle("updateState", () => updates.get());
  handle("checkForUpdates", () => updates.check());
  handle("setUpdateToken", (t: string) => updates.setToken(t));
  handle("hasUpdateToken", () => updates.hasToken());
  handle("installUpdate", () => restartToUpdate());
  handle("pickFolder", () => pickFolder());
  handle("createFromFolder", (req: { title: string; slug?: string; engine?: string }, dir: string, main: string | null) => createFromFolder(req, dir, main));
  handle("print", printPages);
  handle("exportDoc", (id: string, what: "pdf" | "zip" | "folder", overrides?: Record<string, string>) => exportDoc(id, what, overrides));
  handle("exportSnippet", (id: string, page: number, name: string, board?: string) => exportSnippet(id, page, name, board));
  handle("copyImage", (png: Uint8Array) => clipboard.write([new ClipboardItem({ "image/png": new Blob([Buffer.from(png)], { type: "image/png" }) })]));
  handle("previewMenu", (m: PreviewMenu) => previewMenu(m));
  handle("spellMenu", (m: SpellMenu) => spellMenu(m));
  handle("appendToDocument", (id: string, path: string, text: string) => appendToDocument(id, path, text));
  ipcMain.on("dragOut", (e, id: string, paths: string[], texts: Record<string, string>) => dragOut(e, id, paths, texts));
  ipcMain.on("clipboardRead", (e) => (e.returnValue = clipboard.readText()));
  ipcMain.on("clipboardWrite", (_e, t: string) => clipboard.writeText(t));
}

// ------------------------------------------------------------------ PDF preview menu

/**
 * The preview's right-click menu, as in native apps: Look Up first, then copying, the jump to
 * the source and Claude. Look Up and Speech act on the page's selection here; the other items
 * go back to the page by id.
 */
function previewMenu(m: PreviewMenu): Promise<PreviewMenuItem | null> {
  const wc = caller.getStore();
  const win = wc ? BrowserWindow.fromWebContents(wc) : null;
  if (!wc || !win) return Promise.resolve(null);
  return new Promise((resolve) => {
    let done = false;
    const pick = (id: PreviewMenuItem | null) => {
      if (done) return;
      done = true;
      resolve(id);
    };
    const item = (label: string, id: PreviewMenuItem, enabled = true): MenuItemConstructorOptions => ({ label, enabled, click: () => pick(id) });
    const has = !!m.selection;
    const tpl: MenuItemConstructorOptions[] = [];
    if (has && process.platform === "darwin") {
      tpl.push({ label: `Look Up “${m.selection}”`, click: () => (pick(null), wc.showDefinitionForSelection()) }, { type: "separator" });
    }
    tpl.push(item("Copy", "copy", has), item("Copy as LaTeX Source", "copy-source", has), { type: "separator" }, item(has ? "Show in Editor" : "Show Source Here", "show"));
    if (has) {
      tpl.push({ type: "separator" });
      if (m.canAsk) tpl.push(item("Ask Claude About This", "ask"));
      tpl.push(item("Search with Google", "search"));
      if (process.platform === "darwin") {
        tpl.push({ type: "separator" }, { label: "Speech", submenu: [{ role: "startSpeaking" }, { role: "stopSpeaking" }] });
      }
    }
    // a click runs after the menu closes; give it a moment before calling it dismissed
    Menu.buildFromTemplate(tpl).popup({ window: win, callback: () => setTimeout(() => pick(null), 150) });
  });
}

/** The right-click menu on a misspelled word: suggestions first, then Claude and the word lists. */
function spellMenu(m: SpellMenu): Promise<SpellMenuItem | null> {
  const wc = caller.getStore();
  const win = wc ? BrowserWindow.fromWebContents(wc) : null;
  if (!wc || !win) return Promise.resolve(null);
  return new Promise((resolve) => {
    let done = false;
    const pick = (id: SpellMenuItem | null) => {
      if (done) return;
      done = true;
      resolve(id);
    };
    const item = (label: string, id: SpellMenuItem): MenuItemConstructorOptions => ({ label, click: () => pick(id) });
    const tpl: MenuItemConstructorOptions[] = [];
    if (m.british) tpl.push({ label: `British spelling: American is “${m.british}”`, enabled: false });
    m.suggestions.forEach((s, i) => tpl.push(item(s, `s${i}`)));
    if (!m.suggestions.length) tpl.push({ label: "No Guesses Found", enabled: false });
    tpl.push({ type: "separator" });
    if (m.canAsk) tpl.push(item("Ask Claude for the Word", "ask"), { type: "separator" });
    tpl.push(item(`Add “${m.word}” to This Document`, "add-document"), item(`Add “${m.word}” to My Words`, "add-personal"), item("Ignore Spelling", "ignore"));
    Menu.buildFromTemplate(tpl).popup({ window: win, callback: () => setTimeout(() => pick(null), 150) });
  });
}

// ------------------------------------------------------------------ window

function menu() {
  const send = (cmd: string) => () => current()?.webContents.send("command", cmd);
  // every menu comes from LAYOUT.menus (src/shared/layout.ts), shared with the native app
  const item = (e: MenuEntry): MenuItemConstructorOptions => {
    if (e === "-") return { type: "separator" };
    if (typeof e === "string") {
      const c = byId.get(e)!;
      return { label: c.title ?? c.label, accelerator: c.accel, click: send(c.id) };
    }
    if ("role" in e) return { role: e.role };
    switch (e.special) {
      case "new-window": return { label: "New Window", accelerator: "CmdOrCtrl+Shift+N", click: () => void createWindow() };
      case "close-window": return { role: "close", label: "Close Window", accelerator: "CmdOrCtrl+Shift+W" };
      case "update": return updateMenuItem();
      case "reload": return { role: "reload", accelerator: "CmdOrCtrl+Alt+R" };
      case "devtools": return { role: "toggleDevTools" };
      case "sign-in": return { label: "Server Login…", visible: false }; // native only; here `texdojo login` does it
    }
  };
  const tpl: MenuItemConstructorOptions[] = LAYOUT.menus.map((m) =>
    m.title === "Window" && m.items.length === 1 && typeof m.items[0] === "object" && "role" in m.items[0]
      ? { role: m.items[0].role }
      : { label: m.title === "App" ? app.name : m.title, submenu: m.items.map(item) },
  );
  Menu.setApplicationMenu(Menu.buildFromTemplate(tpl));
}

/** "Check for Updates…", or "Restart to Update" once one is downloaded. */
function updateMenuItem(): MenuItemConstructorOptions {
  const u = updates.get();
  if (u.phase === "ready") return { label: `Restart to Update to ${u.version}`, click: () => void restartToUpdate() };
  return { label: "Check for Updates…", enabled: u.phase !== "checking" && u.phase !== "downloading", click: () => current()?.webContents.send("command", "check-updates") };
}

async function createWindow() {
  nativeTheme.themeSource = readPrefs().theme;
  // a new window steps down and right from the current one, like other Mac apps
  const from = current()?.getBounds();
  const win = new BrowserWindow({
    ...(from ? { x: from.x + 24, y: from.y + 24 } : {}),
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 560,
    titleBarStyle: "hiddenInset",
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#0e0f12" : "#e9e8e3",
    webPreferences: { preload: join(__dirname, "preload.cjs"), contextIsolation: true, sandbox: true },
  });
  applyCorners(win);
  // Pinch zooms the PDF preview (see pdf.ts), never the whole window.
  win.webContents.setVisualZoomLevelLimits(1, 1);
  // The renderer blocks unload while files are unsaved; ask instead of silently refusing.
  // Quitting has already asked (see before-quit), so it lets the window go.
  win.webContents.on("will-prevent-unload", (e) => {
    if (quitAsked) return e.preventDefault();
    const choice = dialog.showMessageBoxSync(win, {
      type: "warning",
      buttons: ["Discard changes", "Cancel"],
      defaultId: 1,
      cancelId: 1,
      message: "Some files have unsaved changes.",
      detail: "They are only in this window. Save with :w first to keep them on the server.",
    });
    if (choice === 0) e.preventDefault();
  });
  const id = win.webContents.id;
  const w: Win = { win, doc: null, docs: new Set(), watch: new DocWatch(() => api, (doc, ev) => !win.isDestroyed() && win.webContents.send("doc-event", doc, ev)) };
  wins.set(id, w);
  lastFocused = win;
  win.on("focus", () => (lastFocused = win));
  win.on("closed", () => {
    wins.delete(id);
    w.watch.watch(null);
    if (lastFocused === win) lastFocused = null;
    // a closed window's attached folders go, unless another window has their document now
    for (const doc of w.docs) if (!holderOf(doc)) void volumes.ejectDoc(doc);
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^(https?|mailto):/i.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  await win.loadFile(join(__dirname, "renderer", "index.html"));
}

app.whenReady().then(async () => {
  // Holding a key repeats it (vim's normal mode needs that) instead of opening the accent picker.
  if (process.platform === "darwin") systemPreferences.setUserDefault("ApplePressAndHoldEnabled", "boolean", false);
  setupIpc();
  menu();
  await connect(process.env.TEXDOJO_URL && process.env.TEXDOJO_TOKEN ? { url: process.env.TEXDOJO_URL, token: process.env.TEXDOJO_TOKEN } : (savedLogin() ?? cliLogin()));
  await createWindow();
  updates.start();
  app.on("activate", () => wins.size === 0 && createWindow());
});
app.on("window-all-closed", () => {
  // volumes live only while an editor window is open
  volumes.ejectAll();
  if (process.platform !== "darwin") app.quit();
});

// ------------------------------------------------------------------ quitting
//
// ⌘Q saves unsaved work to the server (no build) and quits, in one press. Only a failed
// save asks anything. After that nothing else may stop the quit: the window's unload prompt
// stands down and volumes are ejected with a short cap, so the app is gone quickly.

/** Set once quitting may go on (saved, or nothing to save). */
let quitAsked = false;
let quitSeq = 0;

/** Asks a window's renderer what is unsaved; null if it does not answer in time. */
function askRenderer<T>(w: BrowserWindow, channel: string, timeoutMs: number): Promise<T | null> {
  if (!w || w.isDestroyed() || w.webContents.isCrashed()) return Promise.resolve(null);
  const id = ++quitSeq;
  return new Promise((resolve) => {
    const reply = (_e: unknown, rid: number, value: T) => {
      if (rid !== id) return;
      done(value);
    };
    const timer = setTimeout(() => done(null), timeoutMs);
    const done = (v: T | null) => {
      clearTimeout(timer);
      ipcMain.off(`${channel}:reply`, reply);
      resolve(v);
    };
    ipcMain.on(`${channel}:reply`, reply);
    w.webContents.send(channel, id);
  });
}

/** Saves unsaved work and says whether quitting may go on. Only a failed save asks anything. */
async function confirmQuit(): Promise<boolean> {
  const unsaved: string[] = [];
  let failed: BrowserWindow | null = null;
  for (const w of editorWindows()) {
    const mine = await askRenderer<string[]>(w, "quit-check", 1500);
    if (!mine?.length) continue; // nothing unsaved, or a hung window: its unload prompt is moot
    if (await askRenderer<boolean>(w, "quit-save", 30_000)) continue;
    unsaved.push(...mine);
    failed ??= w;
  }
  if (!failed) return true;
  failed.focus();
  const list = unsaved.length > 4 ? `${unsaved.slice(0, 4).join(", ")} and ${unsaved.length - 4} more` : unsaved.join(", ");
  const again = await dialog.showMessageBox(failed, {
    type: "error",
    buttons: ["Cancel", "Quit Without Saving"],
    defaultId: 0,
    cancelId: 0,
    message: "Saving failed, so TeX dojo is still open.",
    detail: `Unsaved: ${list}. The status bar says why. Pull first if the server has newer changes; your edits are kept.`,
  });
  return again.response === 1;
}

/** Saves unsaved work like ⌘Q, then quits into the downloaded update, which reopens the app. */
async function restartToUpdate(): Promise<boolean> {
  if (updates.get().phase !== "ready") return false;
  if (!quitAsked && !(await confirmQuit())) return false;
  quitAsked = true;
  updates.install();
  return true;
}

app.on("before-quit", (e) => {
  if (quitAsked) return;
  e.preventDefault();
  confirmQuit().then((go) => {
    if (!go) return;
    quitAsked = true;
    app.quit();
  });
});

let quitDone = false;
app.on("will-quit", (e) => {
  // windows are closed by now; give their volume ejects a moment to reach the server
  if (quitDone) return;
  e.preventDefault();
  quitDone = true;
  Promise.race([volumes.ejectAll(), new Promise((r) => setTimeout(r, 1500))]).finally(() => app.exit(0));
});
