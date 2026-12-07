// Electron main process: the window, the server connection and every network call.

import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, safeStorage, shell, type MenuItemConstructorOptions } from "electron";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { gunzipSync } from "node:zlib";
import type { BuildOutputs, Connection, OpenedDocument, Prefs, StreamEvent } from "../shared/types.js";
import { Api } from "./api.js";

let api: Api | null = null;
let connection: Connection = { url: "", connected: false };
let win: BrowserWindow | null = null;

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
const DEFAULT_PREFS: Prefs = { theme: "paper", lastDocument: null, latch: true, vimrc: "" };
function readPrefs(): Prefs {
  try {
    return { ...DEFAULT_PREFS, ...JSON.parse(readFileSync(prefsFile(), "utf8")) };
  } catch {
    return { ...DEFAULT_PREFS };
  }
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

async function save(id: string, files: Record<string, string>, deleted: string[], message?: string) {
  const a = need();
  const o = opened.get(id);
  if (!o) throw new Error("Document is not open");
  const changed = Object.entries(files)
    .map(([path, t]) => ({ path, data: Buffer.from(t, "utf8") }))
    .filter((e) => !o.files.get(e.path)?.equals(e.data));
  const del = deleted.filter((p) => o.files.has(p));
  if (!changed.length && !del.length) return { commit: o.base, committed: false, written: [], deleted: [] };
  const r = await a.putFiles(id, o.base, changed, del, message);
  for (const e of changed) o.files.set(e.path, e.data);
  for (const p of del) o.files.delete(p);
  o.base = r.commit;
  return r;
}

async function outputs(id: string, main: string): Promise<BuildOutputs> {
  const a = need();
  const stem = basename(main).replace(/\.[^.]+$/, "");
  const [pdf, sync, log] = await Promise.all([a.output(id, `${stem}.pdf`), a.output(id, `${stem}.synctex.gz`), a.output(id, `${stem}.log`)]);
  let synctex: string | null = null;
  if (sync) {
    try {
      synctex = gunzipSync(sync).toString("utf8");
    } catch {
      synctex = sync.toString("utf8");
    }
  }
  return { pdf: pdf ? new Uint8Array(pdf) : null, synctex, log: log?.toString("utf8") ?? null };
}

// ------------------------------------------------------------------ IPC

function handle(name: string, fn: (...args: any[]) => unknown) {
  ipcMain.handle(name, async (_e, ...args) => fn(...args));
}

function send(streamId: string, ev: StreamEvent) {
  win?.webContents.send("stream", streamId, ev);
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
  handle("open", openDoc);
  handle("pull", openDoc);
  handle("save", save);
  handle("build", async (id: string, streamId: string) => {
    try {
      await need().build(id, (ev) => send(streamId, ev));
    } catch (e) {
      send(streamId, { type: "error", message: String((e as Error).message ?? e) });
    }
  });
  handle("outputs", outputs);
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
  handle("agentAvailable", () => (api ? api.agentAvailable() : false));
  handle("agentSend", async (sid: string, text: string, streamId: string) => {
    try {
      await need().agentSend(sid, text, (ev) => send(streamId, ev));
    } catch (e) {
      send(streamId, { type: "error", message: String((e as Error).message ?? e) });
    }
  });
  handle("getPrefs", readPrefs);
  handle("setPrefs", (p: Partial<Prefs>) => {
    const next = { ...readPrefs(), ...p };
    mkdirSync(dirname(prefsFile()), { recursive: true });
    writeFileSync(prefsFile(), JSON.stringify(next, null, 2));
    return next;
  });
  ipcMain.on("clipboardRead", (e) => (e.returnValue = clipboard.readText()));
  ipcMain.on("clipboardWrite", (_e, t: string) => clipboard.writeText(t));
}

// ------------------------------------------------------------------ window

function menu() {
  const send = (cmd: string) => () => win?.webContents.send("command", cmd);
  const tpl: MenuItemConstructorOptions[] = [
    { role: "appMenu" },
    {
      label: "File",
      submenu: [
        { label: "Home", accelerator: "CmdOrCtrl+Shift+H", click: send("home") },
        { label: "All Documents", accelerator: "CmdOrCtrl+O", click: send("documents") },
        { label: "New Document…", accelerator: "CmdOrCtrl+N", click: send("new") },
        { label: "Find and Replace", accelerator: "CmdOrCtrl+F", click: send("find") },
        { label: "Save and Build", accelerator: "CmdOrCtrl+S", click: send("save") },
        { label: "Pull from Server", accelerator: "CmdOrCtrl+Shift+P", click: send("pull") },
        { type: "separator" },
        { role: "close" },
      ],
    },
    {
      label: "Edit",
      submenu: [{ role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" }],
    },
    {
      label: "View",
      submenu: [
        { label: "Toggle Theme", accelerator: "CmdOrCtrl+Shift+T", click: send("theme") },
        { label: "Toggle Claude Panel", accelerator: "CmdOrCtrl+J", click: send("agent") },
        { label: "Toggle Build Log", accelerator: "CmdOrCtrl+L", click: send("log") },
        { type: "separator" },
        { role: "reload" },
        { role: "toggleDevTools" },
        { role: "togglefullscreen" },
      ],
    },
    { role: "windowMenu" },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(tpl));
}

async function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 560,
    titleBarStyle: "hiddenInset",
    backgroundColor: readPrefs().theme === "terminal" ? "#0e0f12" : "#e9e8e3",
    webPreferences: { preload: join(__dirname, "preload.cjs"), contextIsolation: true, sandbox: true },
  });
  // The renderer blocks unload while files are unsaved; ask instead of silently refusing.
  win.webContents.on("will-prevent-unload", (e) => {
    const choice = dialog.showMessageBoxSync(win!, {
      type: "warning",
      buttons: ["Discard changes", "Cancel"],
      defaultId: 1,
      cancelId: 1,
      message: "Some files have unsaved changes.",
      detail: "They are only in this window. Save with :w first to keep them on the server.",
    });
    if (choice === 0) e.preventDefault();
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  await win.loadFile(join(__dirname, "renderer", "index.html"));
}

app.whenReady().then(async () => {
  setupIpc();
  menu();
  await connect(process.env.TEXDOJO_URL && process.env.TEXDOJO_TOKEN ? { url: process.env.TEXDOJO_URL, token: process.env.TEXDOJO_TOKEN } : (savedLogin() ?? cliLogin()));
  await createWindow();
  app.on("activate", () => BrowserWindow.getAllWindows().length === 0 && createWindow());
});
app.on("window-all-closed", () => process.platform !== "darwin" && app.quit());
