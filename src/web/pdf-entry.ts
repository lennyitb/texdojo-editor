// The native macOS app's PDF page: the pages and SyncTeX, nothing else. The bar over it (zoom,
// page, latch), the build log and the menus are native. Bytes come from texdojo://app/build/…,
// never over the bridge. The Electron app does not load this file.

import { PdfPane } from "../renderer/pdf.js";
import { byLeader } from "../shared/commands.js";
import type { SnippetBuild } from "../shared/types.js";
import { followSystemTheme, installPdfBridge, onPdf, type PdfEvents } from "./bridge.js";

const tell = installPdfBridge();
/** Every file's text at the build shown, under the texts the editor has sent since. */
let built: Record<string, string> = {};
const live = new Map<string, string>();
let leader = false;
let menuAt: MouseEvent | null = null;
let said = "";

const pdf = new PdfPane(document.getElementById("pdf-host")!, {
  sourceOf: (file) => live.get(file) ?? built[file] ?? null,
  onReverse: (t) => tell({ type: "goto", ...t }),
  onSelectSource: (selection, o) => tell({ type: "select-source", selection, focus: o.focus }),
  onSelectionCleared: () => tell({ type: "selection-cleared" }),
  onContextMenu: (m) => {
    menuAt = m.at;
    tell({ type: "menu", text: m.text });
  },
  clipboardWrite: (text) => tell({ type: "clipboard", text }),
  onLatchScroll: (file, line) => tell({ type: "latch-scroll", file, line }),
  onStatus: report,
  onSnippetAction: (action, snippet, arg) => tell({ type: "snippet-action", action, snippet, arg }),
});
pdf.onTab = () => tell({ type: "command", id: "preview-tab", args: "" });

let sent = "";
let sentAt = 0;
let sentLeader = false;
let stateTimer: ReturnType<typeof setTimeout> | undefined;
/**
 * The bar over the pages shows this, so a pinch or a scroll must not send it on every step:
 * each one redraws native views. A change goes at once, then at most every 50 ms.
 */
function sendState() {
  clearTimeout(stateTimer);
  stateTimer = undefined;
  const state = JSON.stringify({ page: pdf.currentPage, pages: pdf.pageCount, scale: pdf.scale, fit: pdf.fitWidth, leader });
  if (state === sent) return;
  const wait = sentAt + 50 - performance.now();
  // ␣ shows the overlay: that never waits
  if (wait > 0 && sentLeader === leader) return void (stateTimer = setTimeout(sendState, wait));
  sent = state;
  sentLeader = leader;
  sentAt = performance.now();
  tell({ type: "pdf-state", state: JSON.parse(state) });
}

function report() {
  sendState();
  if (pdf.message !== said) {
    said = pdf.message;
    if (said) tell({ type: "message", text: said, kind: "info" });
  }
}

/** Loads run one at a time, and only the newest one asked for. */
let wanted = "";
let loading: Promise<void> = Promise.resolve();
/** Where each view (the document, a board, a figure) was last read. */
const places = new Map<string, { page: number; y: number }>();
let view = "";
onPdf("show-build", (b) => {
  wanted = b.base;
  loading = loading.then(() => show(b)).catch((e) => {
    if (wanted === b.base) tell({ type: "message", text: `Could not show the PDF: ${(e as Error).message}`, kind: "error" });
  });
});

async function show(b: PdfEvents["show-build"]) {
  if (wanted !== b.base) return;
  const get = async (name: string) => {
    const r = await fetch(`./${b.base}/${name}`);
    if (!r.ok) throw new Error(`${name}: ${r.status}`);
    return r;
  };
  const [bytes, synctex, sources, snippets] = await Promise.all([
    get("pdf").then((r) => r.arrayBuffer()),
    b.synctex ? get("synctex").then((r) => r.text()) : null,
    get("sources").then((r) => r.json() as Promise<Record<string, string>>),
    b.snippets ? get("snippets").then((r) => r.json() as Promise<SnippetBuild>) : null,
  ]);
  if (wanted !== b.base) return;
  built = sources;
  if (view && b.view !== view) places.set(view, pdf.position());
  await pdf.load(new Uint8Array(bytes), synctex, sources, snippets && { build: snippets, file: b.main, board: b.board });
  if (b.view !== view) {
    const p = places.get(b.view);
    if (p) pdf.restorePosition(p);
    else if (b.view.startsWith("board:")) pdf.scroller.scrollTop = 0; // the bar and the Current tile
    view = b.view;
  }
  report();
}

onPdf("show-page", ({ page }) => pdf.showPage(page));
onPdf("clear", () => {
  wanted = view = "";
  places.clear();
  live.clear();
  built = {};
  pdf.clear();
  report();
});
onPdf("source", ({ path, text }) => void live.set(path, text));
onPdf("latch-file", ({ path }) => (pdf.latchFile = path));
onPdf("latch", ({ on }) => (pdf.latched = on));
onPdf("follow", ({ file, line }) => pdf.glideFollow(file, line));
onPdf("forward-sync", ({ file, line, col, quiet }) => void pdf.forwardSync(file, line, col, quiet));
let followFrom = 0;
onPdf("claude-build", () => {
  followFrom = performance.now();
  pdf.setClaudeMark(null);
});
onPdf("claude-page", ({ page, label, go }) => {
  pdf.setClaudeMark(page, label);
  if (go && pdf.inputAt <= followFrom) pdf.goToPage(page);
});
onPdf("focus", () => pdf.scroller.focus({ preventScroll: true }));

const RUN: Record<string, () => void> = {
  "zoom-in": () => pdf.zoom(1.15),
  "zoom-out": () => pdf.zoom(1 / 1.15),
  "zoom-fit": () => pdf.zoom("fit"),
  "pdf-back": () => pdf.back(),
  "pdf-forward": () => pdf.forward(),
  copy: () => void pdf.copySelection(),
  "show-in-editor": () => void (pdf.hasSelection() ? pdf.sendSelection() : menuAt && pdf.reverseAt(menuAt)),
  "ask-claude": () => void askClaude(),
  "copy-source": () => void copySource(),
  // with text selected, ␣e takes it along in visual mode
  "focus-editor": () => void (pdf.hasSelection() ? pdf.sendSelection() : tell({ type: "command", id: "focus-editor", args: "" })),
};
/** The selection quoted for the chat box, with where it is in the source. */
async function askClaude() {
  const text = pdf.selectedText();
  const t = await pdf.selectionToSource();
  const quote = text.split("\n").map((l) => (l.trim() ? `> ${l}` : ">")).join("\n");
  const lines = t && (t.to.line > t.from.line ? `lines ${t.from.line}–${t.to.line}` : `line ${t.from.line}`);
  tell({ type: "ask", text: `${quote}${t ? `\n(${t.file}, ${lines})` : ""}\n\n` });
}

/** Copy as LaTeX Source: what the selection was typeset from. */
async function copySource() {
  const t = await pdf.selectionToSource();
  const lines = t && (live.get(t.file) ?? built[t.file])?.split("\n").slice(t.from.line - 1, t.to.line);
  if (!t || !lines?.length) return tell({ type: "message", text: "Couldn't place the selection in the source", kind: "error" });
  if (t.mode !== "visual-line") {
    lines[lines.length - 1] = lines[lines.length - 1].slice(0, t.to.col + 1);
    lines[0] = lines[0].slice(t.from.col);
  }
  tell({ type: "clipboard", text: lines.join("\n") });
  tell({ type: "message", text: `Copied the LaTeX source ${t.approximate ? "(approximate) " : ""}from ${t.file}:${t.from.line}`, kind: "info" });
}

/** For Swift: the page a source line is on in the build shown, or null. */
Object.assign((window as unknown as { texdojo: object }).texdojo, { _pageOf: (file: string, line: number) => pdf.pageOf(file, line) });

function run(id: string) {
  if (RUN[id]) RUN[id]();
  else tell({ type: "command", id, args: "" });
}
onPdf("command", ({ id }) => run(id));

// ␣ and one more key, as in the editor's normal mode
window.addEventListener(
  "keydown",
  (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.key === "Shift") return;
    if (!leader && (e.key !== " " || e.shiftKey)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const second = leader;
    leader = !leader;
    report();
    if (!second || e.key === "Escape") return;
    const c = byLeader(e.key, "pdf");
    if (c) run(c.id);
    else tell({ type: "message", text: `␣${e.key === " " ? "␣" : e.key} does nothing in the PDF`, kind: "info" });
  },
  true,
);

followSystemTheme();
tell({ type: "ready" });
report();
