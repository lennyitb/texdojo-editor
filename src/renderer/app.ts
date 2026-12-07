// The app shell: documents from the server, the source and PDF panes, the build drawer,
// the Claude panel, palettes and the status line.

import type { Bridge, DocumentInfo, OpenedDocument, Prefs, Session, StreamEvent, Version } from "../shared/types.js";
import { SourceEditor } from "./editor.js";
import { parseLog, relPath, type Diagnostic } from "./log.js";
import { PdfPane } from "./pdf.js";

declare global {
  interface Window {
    texdojo: Bridge;
    texdojoCommands: { on(cb: (cmd: string) => void): void };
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
  drawerTab: "problems" as "problems" | "log" | "history" | "review",
  drawerOpen: false,
  message: "",
  messageKind: "info" as "info" | "error",
  agentOpen: false,
  agentAvailable: false,
  sessions: [] as Session[],
  session: null as Session | null,
  review: null as { session: Session; diff: string } | null,
};

/** One register set shared by every file's engine. */
const sharedRegisters = new Map();

let pdf: PdfPane;

// ------------------------------------------------------------------ boot

async function boot() {
  S.prefs = await td.getPrefs();
  applyTheme();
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
    onLatchScroll: (file, line) => {
      const f = S.current;
      if (!f || f.path !== file) return;
      latchFromPdf = performance.now() + 150;
      f.editor.scrollTo(Math.max(0, line - 1), "top");
    },
    onStatus: renderPdfInfo,
  });
  pdf.latched = S.prefs.latch;
  wireUi();
  const c = await td.connection();
  if (!c.connected) showLogin(c.error);
  else {
    message(`Connected to ${c.url} as ${c.name}`);
    if (S.prefs.lastDocument) openDocument(S.prefs.lastDocument).catch(() => showDocuments());
    else showDocuments();
  }
  td.agentAvailable().then((a) => {
    S.agentAvailable = a;
    renderAgent();
  });
  render();
}

function showLogin(err?: string) {
  $("login").hidden = false;
  $("login-error").textContent = err ?? "";
  $<HTMLInputElement>("login-token").focus();
}

// ------------------------------------------------------------------ documents

async function openDocument(id: string) {
  if (dirtyFiles().length && S.doc && S.doc.id !== id && !confirm("Unsaved changes in this document will be lost. Open anyway?")) return;
  message("Opening…");
  const o = await td.open(id);
  loadOpened(o, true);
  S.prefs = await td.setPrefs({ lastDocument: o.doc.slug });
  message(`${o.doc.title} at ${o.commit.slice(0, 7)}`);
  refreshOutputs();
  loadHistory();
  loadSessions();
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
  // files already open: take the server text unless edited here
  for (const [p, f] of S.files) {
    const t = o.text[p];
    if (t === undefined) continue;
    if (f.editor.text === f.saved) {
      f.editor.replaceAll(t);
      f.saved = t;
    } else f.saved = t; // keep local edits; they now diff against the new base
  }
  const main = o.text[o.doc.main] !== undefined ? o.doc.main : Object.keys(o.text).find((p) => p.endsWith(".tex")) ?? Object.keys(o.text)[0];
  const target = (!fresh && current && o.text[current] !== undefined ? current : main) ?? null;
  if (target) openFile(target, keepCursor.get(target));
  render();
}

async function openFile(path: string, cursor?: { line: number; ch: number }) {
  path = relPath(path);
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
    f = { path, saved: text, editor, el };
    S.files.set(path, f);
    installLeaderKeys(f);
  }
  if (S.current && S.current !== f) S.current.el.hidden = true;
  f.el.hidden = false;
  S.current = f;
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
    onState: () => renderStatus(),
    onChange: () => {
      renderDirty();
    },
    onCursor: () => {
      if (S.current === file()) renderStatus();
    },
    clipboardRead: () => td.clipboardRead(),
    clipboardWrite: (t: string) => td.clipboardWrite(t),
  };
}

function dirtyFiles(): OpenFile[] {
  return [...S.files.values()].filter((f) => f.editor.text !== f.saved);
}

// ------------------------------------------------------------------ save & build

async function save(): Promise<boolean> {
  if (!S.doc) return false;
  const dirty = dirtyFiles();
  if (!dirty.length) return true;
  const files: Record<string, string> = {};
  for (const f of dirty) files[f.path] = f.editor.text;
  try {
    message("Saving…");
    const r = await td.save(S.doc.id, files, [], `Edit ${dirty.map((f) => f.path).join(", ")}`);
    for (const f of dirty) {
      f.saved = files[f.path];
      S.texts[f.path] = files[f.path];
    }
    S.commit = r.commit;
    message(r.committed ? `Saved ${dirty.length} file${dirty.length > 1 ? "s" : ""} as ${r.commit.slice(0, 7)}` : "Nothing to save");
    loadHistory();
    render();
    return true;
  } catch (e) {
    const msg = String((e as Error).message ?? e);
    if (/409|head|base|pull/i.test(msg)) message("The server has newer changes. Pull first (⌘⇧P or :pull), your edits are kept.", "error");
    else message(`Save failed: ${msg}`, "error");
    return false;
  }
}

let streamSeq = 0;
const streams = new Map<string, (ev: StreamEvent) => void>();
td.onStream((id, ev) => streams.get(id)?.(ev));

async function saveAndBuild() {
  if (!S.doc || S.building) return;
  if (!(await save())) return;
  build();
}

async function build() {
  if (!S.doc) return;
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
      if (S.drawerOpen && S.drawerTab === "log") renderLogLive();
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
  if (S.buildState === "failed") openDrawer("problems");
  renderBuild();
}

function snapshotSources(): Record<string, string> {
  const out = { ...S.texts };
  for (const f of S.files.values()) out[f.path] = f.saved;
  return out;
}

async function refreshOutputs(sources = snapshotSources()) {
  if (!S.doc) return;
  try {
    const o = await td.outputs(S.doc.id, S.doc.main);
    if (o.log) {
      if (!S.building) S.log = o.log;
      S.diagnostics = parseLog(o.log);
      applyDiagnostics();
    }
    if (o.pdf) {
      await pdf.load(o.pdf, o.synctex, sources);
      if (S.buildState === "none") S.buildState = "ok";
    } else if (S.buildState === "none") message("No build yet: :w or ␣b builds");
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

async function pull() {
  if (!S.doc) return;
  const o = await td.pull(S.doc.id);
  loadOpened(o, false);
  message(`Pulled ${o.commit.slice(0, 7)}${dirtyFiles().length ? "; your unsaved edits are kept" : ""}`);
  refreshOutputs();
  loadHistory();
}

// ------------------------------------------------------------------ ex commands and leader keys

function exCommand(cmd: string, args: string, _bang: boolean): boolean {
  switch (cmd) {
    case "w":
    case "write":
    case "up":
    case "update":
    case "wa":
    case "wall":
      saveAndBuild();
      return true;
    case "x":
    case "wq":
      saveAndBuild();
      return true;
    case "make":
    case "Build":
      build();
      return true;
    case "e":
    case "edit":
      if (args) openFile(args.trim());
      else pull();
      return true;
    case "pull":
    case "Pull":
      pull();
      return true;
    case "q":
    case "quit":
      message("Close the window with ⌘W");
      return true;
    case "Docs":
    case "Documents":
      showDocuments();
      return true;
    case "Files":
      showFiles();
      return true;
    case "Outline":
      showOutline();
      return true;
    case "Theme":
      toggleTheme();
      return true;
    case "Claude":
      toggleAgent();
      return true;
    case "cn":
    case "cnext":
      nextProblem(1);
      return true;
    case "cp":
    case "cprevious":
      nextProblem(-1);
      return true;
    case "copen":
      openDrawer("problems");
      return true;
  }
  return false;
}

function installLeaderKeys(f: OpenFile) {
  const e = f.editor.vim;
  const act = (keys: string, fn: () => void) => e.defineAction(keys, () => fn());
  act("<leader>b", saveAndBuild);
  act("<leader>d", showDocuments);
  act("<leader>f", showFiles);
  act("<leader>o", showOutline);
  act("<leader>c", toggleAgent);
  act("<leader>l", () => toggleDrawer("log"));
  act("<leader>q", () => toggleDrawer("problems"));
  act("<leader>h", () => toggleDrawer("history"));
  act("<leader>t", toggleTheme);
  act("<leader>p", () => setFocus("pdf"));
  act("<leader>j", forwardSync);
  act("<leader>L", toggleLatch);
  act("]q", () => nextProblem(1));
  act("[q", () => nextProblem(-1));
  act("<C-w>l", () => setFocus("pdf"));
  act("<C-w><C-l>", () => setFocus("pdf"));
  act("<C-w>w", () => setFocus("pdf"));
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

let latchFromPdf = 0;
let followRaf = 0;
function onSourceScroll(f: OpenFile) {
  if (f !== S.current || !pdf.latched || performance.now() < latchFromPdf) return;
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

let palette: { items: PaletteItem[]; filter: (q: string) => PaletteItem[]; sel: number } | null = null;

function openPalette(title: string, hint: string, items: PaletteItem[] | ((q: string) => PaletteItem[]), foot = "", placeholder = "") {
  const all = typeof items === "function" ? null : items;
  const filter = typeof items === "function" ? items : (q: string) => fuzzy(all!, q);
  palette = { items: filter(""), filter, sel: 0 };
  $("overlay").hidden = false;
  $("palette-title").textContent = title;
  $("palette-hint").textContent = hint;
  $("palette-foot").textContent = foot;
  const input = $<HTMLInputElement>("palette-input");
  input.value = "";
  input.placeholder = placeholder;
  renderPalette();
  input.focus();
}

function closePalette() {
  palette = null;
  $("overlay").hidden = true;
  refocus();
}

function renderPalette() {
  if (!palette) return;
  const list = $("palette-list");
  list.replaceChildren(
    ...palette.items.map((it, i) =>
      h(
        "button",
        { class: "item" + (i === palette!.sel ? " sel" : ""), style: it.pad ? `padding-left:${8 + it.pad * 16}px` : undefined, onclick: () => pick(i) },
        it.num !== undefined ? h("span", { class: "num", text: it.num }) : null,
        h("span", { class: "label" }, it.label, it.sub ? h("span", { class: "sub", text: it.sub }) : null),
        it.badge ? h("span", { class: "badge " + (it.badge.cls ?? ""), text: it.badge.text }) : null,
        it.meta ? h("span", { class: "meta", text: it.meta }) : null,
      ),
    ),
  );
  (list.children[palette.sel] as HTMLElement | undefined)?.scrollIntoView({ block: "nearest" });
}

function pick(i: number) {
  const it = palette?.items[i];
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

async function showDocuments() {
  let docs: DocumentInfo[] = [];
  try {
    docs = await td.listDocuments();
  } catch (e) {
    message(`Could not list documents: ${(e as Error).message}`, "error");
    return;
  }
  const status = (d: DocumentInfo) => d.last_build?.status;
  const items: PaletteItem[] = docs
    .filter((d) => !d.archived)
    .sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1))
    .map((d) => ({
      label: d.title,
      sub: `${d.slug}${d.tags.length ? " · " + d.tags.join(", ") : ""}`,
      meta: ago(d.updated_at) + (d.last_editor ? ` · ${d.last_editor}` : ""),
      badge: status(d) ? { text: status(d) === "ok" ? "built" : status(d)!, cls: status(d) === "ok" ? "ok" : status(d) === "running" ? "" : "bad" } : undefined,
      run: () => openDocument(d.id).catch((e) => message(`Open failed: ${e.message}`, "error")),
    }));
  const create: PaletteItem = {
    label: "New document…",
    sub: "From the article template",
    run: async () => {
      const title = prompt("Title of the new document");
      if (!title) return;
      try {
        const d = await td.createDocument(title);
        openDocument(d.id);
      } catch (e) {
        message(`Create failed: ${(e as Error).message}`, "error");
      }
    },
  };
  openPalette("Documents", "↑↓ or ⌃n ⌃p · ⏎ open · ⎋ close", (q) => [...fuzzy(items, q), create], `${docs.length} on the server`, "Filter by title, slug or tag");
}

function showFiles() {
  if (!S.doc) return showDocuments();
  const paths = Object.keys(S.texts).sort((a, b) => (a === S.doc!.main ? -1 : b === S.doc!.main ? 1 : a.localeCompare(b)));
  const items = paths.map((p) => ({
    label: p,
    meta: S.files.get(p) && S.files.get(p)!.editor.text !== S.files.get(p)!.saved ? "edited" : "",
    run: () => openFile(p),
  }));
  openPalette("Files", "⏎ open · ⎋ close", items, S.binary.length ? `${S.binary.length} other files (images, PDFs) stay on the server` : "");
}

function showOutline() {
  if (!S.doc) return;
  const items: PaletteItem[] = [];
  const counters = [0, 0, 0];
  const visit = (path: string, seen: Set<string>) => {
    if (seen.has(path)) return;
    seen.add(path);
    const text = S.files.get(path)?.editor.text ?? S.texts[path];
    if (text === undefined) return;
    text.split("\n").forEach((line, i) => {
      const code = line.replace(/(^|[^\\])%.*$/, "$1");
      const sec = /\\(section|subsection|subsubsection|chapter)\*?\s*(?:\[[^\]]*\])?\{(.*)\}/.exec(code);
      if (sec) {
        const depth = { chapter: 0, section: 0, subsection: 1, subsubsection: 2 }[sec[1]] ?? 0;
        counters[depth]++;
        for (let k = depth + 1; k < 3; k++) counters[k] = 0;
        const num = counters.slice(0, depth + 1).join(".");
        items.push({ label: sec[2].replace(/\\[a-zA-Z]+\{?|[{}]/g, ""), num, pad: depth, meta: `${path}:${i + 1}`, run: () => openFile(path).then(() => S.current?.editor.goto(i, 0, true)) });
      }
      const lab = /\\label\{([^}]*)\}/.exec(code);
      if (lab && !sec) items.push({ label: lab[1], num: "label", pad: 1, meta: `${path}:${i + 1}`, run: () => openFile(path).then(() => S.current?.editor.goto(i, 0, true)) });
      const inc = /\\(?:input|include|subfile)\{([^}]*)\}/.exec(code);
      if (inc) {
        let p = inc[1];
        if (!/\.tex$/.test(p)) p += ".tex";
        visit(relPath(p), seen);
      }
    });
  };
  visit(S.doc.main, new Set());
  openPalette("Outline", "⏎ jump · ⎋ close", items, "", "Filter sections and labels");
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
  $("drawer-hint").textContent = S.drawerOpen ? "␣l log · ␣q problems · ␣h history" : buildSummary();
  if (!S.drawerOpen) return;
  const body = $("drawer-body");
  if (S.drawerTab === "log") {
    body.replaceChildren(h("pre", { class: "log", id: "log-pre" }));
    renderLogLive();
  } else if (S.drawerTab === "problems") {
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
    body.replaceChildren(
      ...history.map((v) =>
        h(
          "div",
          { class: "hist" },
          h("span", { class: "sha", text: v.commit.slice(0, 7) }),
          h("span", { text: v.agent ? `${v.author} · ${v.agent}` : v.author, style: v.agent ? "color:var(--cmt)" : undefined }),
          h("span", { text: v.message }),
          h("span", { class: "muted", text: ago(v.time) }),
          h("span", { class: "tag", text: v.tags.map((t) => "tag: " + t).join(" ") }),
        ),
      ),
    );
  } else if (S.drawerTab === "review" && S.review) {
    body.replaceChildren(diffView(S.review.diff));
  }
}

function renderLogLive() {
  const pre = document.getElementById("log-pre");
  if (!pre) return;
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
  S.agentOpen = !S.agentOpen;
  if (S.agentOpen) loadSessions();
  renderAgent();
  if (S.agentOpen) setFocus("agent");
  else refocus();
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

const chat: { role: "user" | "agent" | "tool"; text: string }[] = [];

function renderAgent() {
  $("agent").hidden = !S.agentOpen;
  $("claude-btn").classList.toggle("on", S.agentOpen);
  if (!S.agentOpen) return;
  const body = $("agent-body");
  const kids: HTMLElement[] = [];
  if (!S.agentAvailable)
    kids.push(
      h(
        "div",
        { class: "notice" },
        "Chat needs the agent endpoint on the server (Claude Agent SDK running beside the session container), which is the next server change. Sessions that Claude Code or other agents opened with an agent token show up below for review.",
      ),
    );
  for (const m of chat) kids.push(h("div", { class: m.role === "user" ? "msg-user" : m.role === "tool" ? "msg-tool" : "msg-agent", text: m.text }));
  const live = S.sessions.filter((s) => s.status === "active" || s.status === "review");
  if (live.length) kids.push(h("div", { class: "muted", text: "Sessions" }));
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
  const done = S.sessions.filter((s) => s.status === "merged" || s.status === "closed").slice(0, 5);
  if (done.length) {
    kids.push(h("div", { class: "muted", text: "Recent" }));
    for (const s of done) kids.push(h("div", { class: "muted", text: `${s.identity} · ${s.status} · ${ago(s.ended_at ?? s.last_active_at)}` }));
  }
  if (!live.length && !done.length && S.agentAvailable && !chat.length) kids.push(h("div", { class: "muted", text: "Ask for a change. Claude works on its own branch in a session container and hands back a diff." }));
  body.replaceChildren(...kids);
  body.scrollTop = body.scrollHeight;
  const input = $<HTMLTextAreaElement>("agent-input");
  input.disabled = !S.agentAvailable;
  input.placeholder = S.agentAvailable ? "Ask Claude to change the document" : "Waiting on the server's agent endpoint";
  $("agent-state").textContent = S.session ? `session/${S.session.id.slice(0, 6)}` : "";
}

async function reviewSession(s: Session) {
  if (!S.doc || !s.last_commit) return message("Nothing committed in that session yet");
  try {
    const diff = await td.diff(S.doc.id, s.base, s.last_commit);
    S.review = { session: s, diff };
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
    if (S.review?.session.id === s.id) S.review = null;
    await loadSessions();
    if (what !== "discard") pull();
  } catch (e) {
    message(`${what} failed: ${(e as Error).message}`, "error");
  }
}

async function sendToAgent(text: string) {
  if (!S.doc || !S.agentAvailable) return;
  chat.push({ role: "user", text });
  renderAgent();
  if (!S.session) S.session = await td.openSession(S.doc.id);
  const id = `a${++streamSeq}`;
  let cur = { role: "agent" as const, text: "" };
  chat.push(cur);
  streams.set(id, (ev) => {
    if (ev.type === "log") {
      cur.text += ev.text;
      renderAgent();
    } else if (ev.type === "error") {
      chat.push({ role: "tool", text: `error: ${ev.message}` });
      renderAgent();
    }
  });
  try {
    await td.agentSend(S.session.id, text, id);
  } finally {
    streams.delete(id);
  }
  loadSessions();
}

// ------------------------------------------------------------------ focus, theme, rendering

function setFocus(p: typeof S.focus, move = true) {
  S.focus = p;
  $("source-pane").classList.toggle("focused", p === "source");
  $("pdf-pane").classList.toggle("focused", p === "pdf");
  if (move) {
    if (p === "source") S.current?.editor.focus();
    else if (p === "pdf") pdf.scroller.focus();
    else if (p === "agent") $("agent-input").focus();
  }
  renderStatus();
}

function refocus() {
  setFocus(S.focus === "agent" && !S.agentOpen ? "source" : S.focus);
}

function applyTheme() {
  document.body.dataset.theme = S.prefs.theme;
  $("theme-btn").textContent = S.prefs.theme === "paper" ? "Terminal" : "Paper";
}

async function toggleTheme() {
  S.prefs = await td.setPrefs({ theme: S.prefs.theme === "paper" ? "terminal" : "paper" });
  applyTheme();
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
  renderTabs();
  renderDirty();
  renderBuild();
  renderStatus();
  renderPdfInfo();
  renderDrawer();
}

function renderTabs() {
  const tabs = $("file-tabs");
  const list = [...S.files.keys()];
  tabs.replaceChildren(
    ...list.map((p) => {
      const f = S.files.get(p)!;
      return h("button", { class: "file-tab" + (f === S.current ? " active" : ""), onclick: () => openFile(p) }, p, f.editor.text !== f.saved ? h("span", { class: "mod", text: " ●" }) : null);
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
  const d = $("dirty");
  d.hidden = !n;
  d.textContent = n ? `${n} edited · :w saves and builds` : "";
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
  const b = $("build-status");
  b.className = "build-status " + S.buildState;
  b.querySelector(".txt")!.textContent = buildSummary();
  if (!S.drawerOpen) $("drawer-hint").textContent = buildSummary();
}

function renderStatus() {
  const f = S.current;
  const mode = $("mode");
  const v = f?.editor.vim;
  if (S.focus === "pdf") {
    mode.textContent = "PDF";
    mode.className = "mode";
  } else if (S.focus === "agent") {
    mode.textContent = "CLAUDE";
    mode.className = "mode";
  } else if (v) {
    const m = v.mode;
    mode.textContent = m === "visual-line" ? "V-LINE" : m === "visual-block" ? "V-BLOCK" : m === "operator-pending" ? "NORMAL" : m.toUpperCase();
    mode.className = "mode " + (m.startsWith("visual") ? "visual" : m === "insert" ? "insert" : m === "replace" ? "replace" : "");
  }
  const cl = $("cmdline");
  if (v?.cmdline) {
    cl.replaceChildren(v.cmdline.prefix + v.cmdline.text, h("span", { class: "cur", text: " " }));
  } else cl.replaceChildren();
  $("status-file").textContent = S.focus === "pdf" ? `PDF · page ${pdf.currentPage} of ${pdf.pageCount}` : f ? f.path : "";
  $("status-pos").textContent = v && S.focus === "source" ? `${v.cursor.line + 1}:${v.cursor.ch + 1}${v.recording ? `  recording @${v.recording.reg}` : ""}` : "";
  $("showcmd").textContent = v?.showcmd ?? "";
  if (v && v.message && v.message !== S.message) message(v.message);
}

function renderPdfInfo() {
  if (!pdf) return;
  $("pdf-info").textContent = pdf.pageCount ? `page ${pdf.currentPage} of ${pdf.pageCount} · ${pdf.fitWidth ? "fit width" : Math.round(pdf.scale * 100) + "%"}` : "";
  const l = $("latch-btn");
  l.textContent = pdf.latched ? "Latched to source" : "Free scroll";
  l.classList.toggle("on", pdf.latched);
  $("status-latch").textContent = pdf.latched ? "synctex: latched" : "synctex: free";
  $("pdf-note").textContent = pdf.message || (pdf.pageCount ? "double-click or ⌘-click the page to jump to the source · ␣j shows the cursor here" : "");
  if (S.focus === "pdf") renderStatus();
}

// ------------------------------------------------------------------ wiring

function wireUi() {
  $("doc-btn").onclick = showDocuments;
  $("open-docs").onclick = showDocuments;
  $("theme-btn").onclick = toggleTheme;
  $("claude-btn").onclick = toggleAgent;
  $("agent-refresh").onclick = loadSessions;
  $("latch-btn").onclick = toggleLatch;
  $("zoom-in").onclick = () => pdf.zoom(1.15);
  $("zoom-out").onclick = () => pdf.zoom(1 / 1.15);
  $("zoom-fit").onclick = () => pdf.zoom("fit");
  $("pdf-focus").onclick = () => setFocus("pdf");
  pdf.scroller.addEventListener("focus", () => setFocus("pdf", false));
  for (const b of document.querySelectorAll<HTMLButtonElement>("#drawer .tab")) b.onclick = () => toggleDrawer(b.dataset.tab as typeof S.drawerTab);

  // panes: Ctrl-w h/l from the PDF and the agent box, Escape back to the source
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

  const input = $<HTMLTextAreaElement>("agent-input");
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      const t = input.value.trim();
      if (t) {
        input.value = "";
        sendToAgent(t).catch((err) => message(`Claude: ${err.message}`, "error"));
      }
    } else if (e.key === "Escape") setFocus("source");
  });
  input.addEventListener("focus", () => setFocus("agent", false));

  // palette keys
  const pin = $<HTMLInputElement>("palette-input");
  pin.addEventListener("input", () => {
    if (!palette) return;
    palette.items = palette.filter(pin.value);
    palette.sel = 0;
    renderPalette();
  });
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

  // login
  $("login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const c = await td.login($<HTMLInputElement>("login-url").value.trim(), $<HTMLInputElement>("login-token").value.trim());
    if (!c.connected) $("login-error").textContent = c.error ?? "Could not connect";
    else {
      $("login").hidden = true;
      showDocuments();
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
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  });

  window.texdojoCommands.on((cmd) => {
    if (cmd === "documents") showDocuments();
    else if (cmd === "save") saveAndBuild();
    else if (cmd === "pull") pull();
    else if (cmd === "theme") toggleTheme();
    else if (cmd === "agent") toggleAgent();
    else if (cmd === "log") toggleDrawer("log");
  });

  window.addEventListener("beforeunload", (e) => {
    if (dirtyFiles().length) e.returnValue = "unsaved";
  });
  setInterval(renderBuild, 30_000);
}
let wPending = false;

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
boot().catch((e) => message(String(e?.message ?? e), "error"));
