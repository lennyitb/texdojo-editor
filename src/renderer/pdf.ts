// The PDF pane: pdf.js pages, SyncTeX both ways with the word check, scroll latching and
// reloads that swap pages only once the new ones are drawn.

import * as pdfjs from "pdfjs-dist";
import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import type { PrintPage } from "../shared/types.js";
import { AnchorMap, buildIndex, findTag, forward, lineMap, parseSyncTeX, reverse, shiftPages, type LineIndex, type LineMap, type SyncTeX } from "../synctex/index.js";
import type { SnippetBuild, SnippetInfo } from "../shared/types.js";
import { fromView, rectFromView, rectToView, toView } from "./pagebox.js";
import { actionPage, destPoint, JumpList, pageLinks, type LinkAnnotation, type LinkTarget } from "./links.js";
import { contextAt, locateWord, refineWithWords, runsToWords, sourceContextAt, type PdfWord, type TextRun } from "../synctex/words.js";
import { agreement, copyText, endColumn, endContext, wordAtCaret, type SelRun } from "../synctex/selection.js";

/**
 * Where latching holds the PDF: this far down the view. The editor holds its line a third of the
 * way down; the PDF's spot is near the top, where people keep what they are reading.
 */
const LATCH_FRAC = 0.1;

pdfjs.GlobalWorkerOptions.workerSrc = new URL("./pdf.worker.min.mjs", import.meta.url).toString();

export interface ReverseTarget {
  file: string;
  /** 1-based. */
  line: number;
  col: number | null;
  approximate: boolean;
}

/** A range of the source picked from a selection in the PDF (lines 1-based, columns 0-based). */
export interface SourceSelection {
  file: string;
  from: { line: number; col: number };
  /** Inclusive, as vim's visual mode holds it. */
  to: { line: number; col: number };
  mode: "visual" | "visual-line";
  approximate: boolean;
  /** Why it is approximate, for the status line. */
  note: string;
  /** The text selected in the PDF, as it would be copied. */
  pdfText?: string;
}

/** A right-click in the preview: what is selected there, and where. */
export interface PdfContextMenu {
  /** The selection as it would be copied ("" when nothing is selected). */
  text: string;
  /** The click, for a jump to the source when nothing is selected. */
  at: MouseEvent;
}

/** A double click that comes up within this many ms jumps to the source; held longer, it selects. */
export const DOUBLE_CLICK_HOLD_MS = 250;

export interface PdfCallbacks {
  /** Source text of a file as it is now, for word checks. */
  sourceOf(file: string): string | null;
  onReverse(t: ReverseTarget): void;
  /**
   * A selection in the PDF, for the editor in visual mode. With focus false it was just made
   * (mouse up), and the editor shows it without taking focus, so the chat can send it; with
   * focus true it was clicked (or ␣e, Show in Editor), and the editor takes focus.
   */
  onSelectSource?(t: SourceSelection, o: { focus: boolean }): void;
  /** The selection given to onSelectSource is gone from the PDF (a click off it, ⎋). */
  onSelectionCleared?(): void;
  /** Right-click on the pages. */
  onContextMenu?(m: PdfContextMenu): void;
  /** PDF scrolled by the user while latched: the source should follow. */
  onLatchScroll(file: string, line: number): void;
  onStatus(): void;
  /** A button on a snippet board: on a variant's page (sn), or on the board bar (sn null). */
  onSnippetAction?(action: SnippetAction, sn: SnippetInfo | null, arg?: string): void;
  /** Writes text to the system clipboard (y on a selection). */
  clipboardWrite?(text: string): void;
}

/** What the buttons over a board's pages and on its bar do. */
export type SnippetAction = "promote" | "duplicate" | "variants" | "copy" | "delete" | "back" | "open-board" | "new-board" | "delete-board";

/** A board's bar over its pages. */
export interface BoardView {
  name: string;
  /** "fig:sweep in main.tex", or null for a board linked to nothing. */
  linkText: string | null;
  /** The variant last promoted into the figure. */
  promoted: string | null;
  /** Every board of the document, for the switcher. */
  boards: string[];
}

interface PageView {
  n: number;
  div: HTMLDivElement;
  canvas: HTMLCanvasElement | null;
  overlay: HTMLDivElement;
  /** Size as shown, in points: the page box turned by the page's /Rotate. */
  width: number;
  height: number;
  /**
   * The page box before /Rotate, in points. SyncTeX, the text layer and links all work in
   * this unrotated space, measured from its top-left corner; `toView` and `fromView` turn it.
   */
  pw: number;
  ph: number;
  /** /Rotate, clockwise: 0, 90, 180 or 270. */
  rot: number;
  rendered: number; // scale it was rendered at, 0 when not
  words: PdfWord[] | null;
  /** Selectable text (pdf.js TextLayer), above the canvas and below the links. */
  text: HTMLDivElement;
  textLoaded: boolean;
  /** Clickable link boxes, above the canvas. */
  links: HTMLDivElement;
  linksLoaded: boolean;
}

/**
 * The native macOS app's engine. Its software canvases, pdf.js's default, are copied to the GPU
 * as they scroll into view and stutter; and it reports a pinch as gesture events.
 */
const WEBKIT = typeof window !== "undefined" && "GestureEvent" in window;

const MIN_SCALE = 0.4;
const MAX_SCALE = 4;
/** Snippet documents start at this zoom: fit-to-width would blow a one-line equation up to the pane. */
export const SNIPPET_SCALE = 1.5;

/** A snippet document's build, as the PDF pane shows it. */
export interface SnippetView {
  build: SnippetBuild;
  /** The snippets file, for jumps from a label. */
  file: string;
  /** Set for a snippet board: a bar on top, a Current tile, buttons over each page. */
  board?: BoardView;
}

export class PdfPane {
  readonly scroller: HTMLDivElement;
  private pagesEl: HTMLDivElement;
  private doc: PDFDocumentProxy | null = null;
  private task: ReturnType<typeof pdfjs.getDocument> | null = null;
  private pages: PageView[] = [];
  private st: SyncTeX | null = null;
  private idx: LineIndex | null = null;
  private anchors = new Map<number, AnchorMap>();
  /** Source text of each file when the PDF was built, for mapping lines after edits. */
  private builtText = new Map<string, string>();
  private maps = new Map<string, { text: string; map: LineMap }>();
  scale = 1;
  fitWidth = true;
  latched = true;
  private quietUntil = 0;
  private renderQueue = new Set<number>();
  private observer: IntersectionObserver;
  currentPage = 1;
  /** Set while a snippet document's build is shown: labels and error cards around its pages. */
  snippets: SnippetView | null = null;
  /** Last wheel, pointer or key input here: only those scrolls drive the source. */
  inputAt = 0;
  message = "";

  constructor(
    parent: HTMLElement,
    private cb: PdfCallbacks,
  ) {
    this.scroller = document.createElement("div");
    this.scroller.className = "pdf-scroll";
    this.scroller.tabIndex = 0;
    this.pagesEl = document.createElement("div");
    this.pagesEl.className = "pdf-pages";
    this.scroller.appendChild(this.pagesEl);
    parent.appendChild(this.scroller);
    this.observer = new IntersectionObserver((es) => es.forEach((e) => e.isIntersecting && this.queue(Number((e.target as HTMLElement).dataset.page))), {
      root: this.scroller,
      rootMargin: "800px 0px",
    });
    this.scroller.addEventListener("scroll", () => this.onScroll());
    const mark = () => (this.inputAt = performance.now());
    // A trackpad pinch arrives as wheel events with ctrlKey set; those zoom, they don't scroll.
    this.scroller.addEventListener("wheel", (e) => (e.ctrlKey ? this.onPinch(e) : mark()), { passive: false });
    if (WEBKIT) {
      let last = 1;
      const pinch = (e: Event) => {
        e.preventDefault();
        const g = e as MouseEvent & { scale: number };
        if (e.type === "gesturestart") last = 1;
        if (this.doc && g.scale > 0) this.pinchBy(g.scale / last, g.clientX, g.clientY);
        last = g.scale || last;
      };
      for (const t of ["gesturestart", "gesturechange", "gestureend"]) this.scroller.addEventListener(t, pinch, { passive: false });
    }
    this.scroller.addEventListener("pointerdown", mark);
    this.scroller.addEventListener("keydown", mark);
    // Mouse back and forward buttons walk the link history.
    this.scroller.addEventListener("mouseup", (e) => {
      if (e.button === 3 || e.button === 4) {
        e.preventDefault();
        if (e.button === 3) this.back();
        else this.forward();
      }
    });
    // Text selection: a double click that comes straight back up jumps to the source as it
    // always has; one held down (or dragged) keeps the word selected, as in any Mac app.
    this.scroller.addEventListener("mousedown", (e) => this.onDown(e), true);
    this.scroller.addEventListener("mouseup", (e) => this.onUp(e));
    this.scroller.addEventListener("click", (e) => this.onClickUp(e));
    this.scroller.addEventListener("dragstart", (e) => this.downOnSelection && e.preventDefault());
    this.scroller.addEventListener("contextmenu", (e) => this.onContextMenu(e));
    window.addEventListener("mouseup", () => {
      for (const l of this.pagesEl.querySelectorAll(".textLayer.selecting")) l.classList.remove("selecting");
      // a press in the pages that may have made, changed or dropped the selection: once it settles,
      // the editor shows the same range (after this event, so the selection is final)
      if (!this.pressed) return;
      this.pressed = false;
      setTimeout(() => void this.settle(), 0);
    });
    this.scroller.addEventListener("copy", (e) => this.onCopy(e));
    this.scroller.addEventListener("keydown", (e) => this.onKey(e));
    new ResizeObserver(() => this.fitWidth && this.doc && this.relayout()).observe(this.scroller);
  }

  get pageCount() {
    return this.pages.length;
  }

  // ------------------------------------------------------------------ loading

  /**
   * Shows a new build. The old pages stay up until the new ones around the current view are
   * drawn, then everything swaps in one frame at the same reading position.
   */
  async load(pdf: Uint8Array, synctex: string | null, sources: Record<string, string>, snippets: SnippetView | null = null) {
    // Snippet documents open at a fixed zoom; others fit the width, as before.
    if (snippets && !this.snippets) {
      this.fitWidth = false;
      this.scale = SNIPPET_SCALE;
    } else if (!snippets && this.snippets) this.fitWidth = true;
    this.snippets = snippets;
    const keep = this.position();
    const task = pdfjs.getDocument({ data: pdf, enableHWA: WEBKIT });
    const doc = await task.promise;
    const views: PageView[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const p = await doc.getPage(n);
      const [x0, y0, x1, y1] = p.view;
      const pw = x1 - x0;
      const ph = y1 - y0;
      const rot = (((p.rotate ?? 0) % 360) + 360) % 360;
      const turned = rot === 90 || rot === 270;
      views.push({ n, div: null as unknown as HTMLDivElement, canvas: null, overlay: null as unknown as HTMLDivElement, width: turned ? ph : pw, height: turned ? pw : ph, pw, ph, rot, rendered: 0, words: null, text: null as unknown as HTMLDivElement, textLoaded: false, links: null as unknown as HTMLDivElement, linksLoaded: false });
    }
    const scale = this.fitWidth ? this.fitScale(views) : this.scale;
    // draw the pages that will be visible before swapping
    const visible = this.pagesNear(keep, views, scale);
    const fresh = new Map<number, HTMLCanvasElement>();
    await Promise.all(visible.map(async (n) => fresh.set(n, await this.draw(await doc.getPage(n), scale))));

    const old = this.task;
    this.task = task;
    this.doc = doc;
    this.scale = scale;
    this.pages = views;
    this.observer.disconnect();
    const divs = views.map((v) => this.pageDiv(v));
    this.pagesEl.replaceChildren(...(snippets ? this.snippetLayout(snippets, divs) : divs));
    for (const [n, c] of fresh) this.attachCanvas(views[n - 1], c, scale);
    this.restore(keep);
    for (const v of views) this.observer.observe(v.div);
    old?.destroy();

    this.st = synctex ? parseSyncTeX(synctex) : null;
    if (this.st && snippets) {
      const offsets = new Map<number, [number, number]>();
      for (const sn of snippets.build.snippets) if (sn.page && sn.offset) offsets.set(sn.page, sn.offset);
      shiftPages(this.st, offsets);
    }
    this.idx = this.st ? buildIndex(this.st) : null;
    this.anchors.clear();
    this.maps.clear();
    this.builtText = new Map(Object.entries(sources));
    this.message = this.st ? "" : "No SyncTeX in this build";
    this.cb.onStatus();
  }

  /** The bytes of the PDF on screen, or null when none is. */
  async data(): Promise<Uint8Array | null> {
    return this.doc ? await this.doc.getData() : null;
  }

  clear() {
    this.jumps.clear();
    this.task?.destroy();
    this.task = null;
    this.doc = null;
    this.pages = [];
    this.pagesEl.replaceChildren();
    this.st = null;
    this.idx = null;
    if (this.snippets) {
      this.snippets = null;
      this.fitWidth = true;
    }
  }

  /**
   * The pages of a snippet build in source order, each under a label with its title, with its
   * errors under it. A snippet that made no page gets a card in its place.
   */
  private snippetLayout(sv: SnippetView, divs: HTMLDivElement[]): HTMLElement[] {
    const out: HTMLElement[] = [];
    const jump = (line: number) => () => this.cb.onReverse({ file: sv.file, line, col: null, approximate: false });
    const el = (cls: string, text: string, line?: number) => {
      const d = document.createElement("div");
      d.className = cls;
      d.textContent = text;
      if (line) {
        d.title = `Line ${line}: click to go there`;
        d.addEventListener("click", jump(line));
      }
      return d;
    };
    const errs = (list: { file: string; line: number; message: string }[], whole: boolean) => {
      const d = document.createElement("div");
      d.className = whole ? "pdf-snip-card" : "pdf-snip-errors";
      for (const e of list) {
        const row = el("pdf-snip-error", `${e.file}:${e.line}  ${e.message}`, e.file === sv.file ? e.line : undefined);
        d.appendChild(row);
      }
      return d;
    };
    const board = sv.board;
    if (board) out.push(this.boardBar(board));
    for (const n of sv.build.notes ?? []) out.push(el("pdf-snip-note", n));
    if (sv.build.errors.length) out.push(el("pdf-snip-label", "Setup"), errs(sv.build.errors, true));
    const used = new Set<number>();
    const ordered: SnippetInfo[] = [...sv.build.snippets].sort((a, b) => a.line - b.line);
    let k = 0;
    ordered.forEach((sn) => {
      let lab: HTMLElement;
      if (sn.current) {
        lab = el("pdf-snip-label current", "Current: the figure as it is in the document");
        lab.title = "Click to go to the figure";
        lab.addEventListener("click", () => this.cb.onSnippetAction?.("back", sn));
      } else {
        k++;
        const promoted = board && board.promoted && board.promoted === sn.title ? "  ·  in the document" : "";
        lab = el("pdf-snip-label", (sn.title || `Snippet ${k}`) + promoted, sn.line);
      }
      const div = sn.page ? divs[sn.page - 1] : undefined;
      if (div && sn.page && !used.has(sn.page)) {
        used.add(sn.page);
        // a title bar above the page, as wide as it: the label, and on a board its buttons,
        // so nothing sits over the snippet itself
        const head = document.createElement("div");
        head.className = "pdf-snip-head";
        head.appendChild(lab);
        if (board) head.appendChild(this.tileBar(sn));
        const tile = document.createElement("div");
        tile.className = "pdf-snip-tile";
        tile.append(head, div);
        out.push(tile);
        if (sn.errors.length) out.push(errs(sn.errors, false));
      } else out.push(lab, sn.errors.length ? errs(sn.errors, true) : el("pdf-snip-card", "Nothing to show", sn.line));
    });
    divs.forEach((d, i) => used.has(i + 1) || out.push(d));
    return out;
  }

  /** A board's bar: its name and figure, a switcher, new and delete. */
  private boardBar(b: BoardView): HTMLElement {
    const bar = document.createElement("div");
    bar.className = "pdf-board-bar";
    const btn = (text: string, title: string, fn: () => void) => {
      const x = document.createElement("button");
      x.textContent = text;
      x.title = title;
      x.addEventListener("click", (e) => {
        e.stopPropagation();
        fn();
      });
      return x;
    };
    const name = document.createElement("span");
    name.className = "name";
    name.textContent = `Board ${b.name}`;
    bar.appendChild(name);
    if (b.linkText) bar.appendChild(btn(`for ${b.linkText}`, "Back to the figure (␣S)", () => this.cb.onSnippetAction?.("back", null)));
    else {
      const s = document.createElement("span");
      s.className = "muted";
      s.textContent = "not linked to a figure";
      bar.appendChild(s);
    }
    const sp = document.createElement("span");
    sp.className = "grow";
    bar.appendChild(sp);
    if (b.boards.length > 1) {
      const sel = document.createElement("select");
      sel.title = "Open another board";
      for (const n of b.boards) {
        const o = document.createElement("option");
        o.value = n;
        o.textContent = n;
        o.selected = n === b.name;
        sel.appendChild(o);
      }
      sel.addEventListener("change", () => this.cb.onSnippetAction?.("open-board", null, sel.value));
      bar.appendChild(sel);
    }
    bar.appendChild(btn("Variants…", "Ask Claude for more variants (:Variants)", () => this.cb.onSnippetAction?.("variants", null)));
    bar.appendChild(btn("New board", "A new empty board (␣S on a figure makes one for it)", () => this.cb.onSnippetAction?.("new-board", null)));
    bar.appendChild(btn("Delete board", "Delete this board (its history keeps it)", () => this.cb.onSnippetAction?.("delete-board", null)));
    return bar;
  }

  /** A board page's buttons, in its title bar. */
  private tileBar(sn: SnippetInfo): HTMLElement {
    const bar = document.createElement("div");
    bar.className = "pdf-tile-bar";
    const acts: [SnippetAction, string, string][] = sn.current
      ? [
          ["variants", "Variants…", "Ask Claude for variants of this figure"],
          ["back", "Go to figure", "Back to the figure in the document"],
        ]
      : [
          ["promote", "Promote", "Put this variant into the document's figure (:Promote)"],
          ["duplicate", "Duplicate", "A copy of this variant after it, to change (:Dup)"],
          ["variants", "Variants…", "Ask Claude for variants of this one"],
          ["copy", "Copy", "Copy this variant's LaTeX"],
          ["delete", "Delete", "Delete this variant from the board"],
        ];
    for (const [a, text, title] of acts) {
      const x = document.createElement("button");
      x.textContent = text;
      x.title = title;
      if (a === "delete") x.className = "danger";
      x.addEventListener("click", (e) => {
        e.stopPropagation();
        this.cb.onSnippetAction?.(a, sn);
      });
      x.addEventListener("dblclick", (e) => e.stopPropagation());
      bar.appendChild(x);
    }
    return bar;
  }

  /** The snippet whose page is `n`, in a snippet build. */
  snippetOfPage(n: number): SnippetInfo | null {
    return this.snippets?.build.snippets.find((s) => s.page === n) ?? null;
  }

  /** The snippet holding source line `line` (1-based), in a snippet build. */
  snippetAt(line: number): SnippetInfo | null {
    return this.snippets?.build.snippets.find((s) => s.line <= line && line <= s.end_line) ?? null;
  }

  /** Draws page `n` at `scale` (2 = twice its size in points) as a PNG. */
  async pagePng(n: number, scale = 2): Promise<Uint8Array | null> {
    if (!this.doc) return null;
    const page = await this.doc.getPage(n);
    const vp = page.getViewport({ scale });
    const c = document.createElement("canvas");
    c.width = Math.ceil(vp.width);
    c.height = Math.ceil(vp.height);
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, c.width, c.height);
    await page.render({ canvas: c, viewport: vp }).promise;
    const blob = await new Promise<Blob | null>((r) => c.toBlob(r, "image/png"));
    return blob ? new Uint8Array(await blob.arrayBuffer()) : null;
  }

  /** Scrolls a page into view (its label too). */
  showPage(n: number) {
    const v = this.pages[n - 1];
    if (!v) return;
    this.quiet();
    this.scroller.scrollTop = Math.max(0, v.div.offsetTop - 40);
  }

  private fitScale(views: PageView[]) {
    const w = Math.max(...views.map((v) => v.width), 1);
    return Math.max(MIN_SCALE, Math.min(MAX_SCALE, (this.scroller.clientWidth - 36) / w));
  }

  private pageDiv(v: PageView) {
    const d = document.createElement("div");
    d.className = "pdf-page";
    d.dataset.page = String(v.n);
    d.style.width = `${v.width * this.scale}px`;
    d.style.height = `${v.height * this.scale}px`;
    d.style.setProperty("--total-scale-factor", String(this.scale));
    const t = document.createElement("div");
    t.className = "textLayer";
    d.appendChild(t);
    v.text = t;
    const l = document.createElement("div");
    l.className = "pdf-links";
    d.appendChild(l);
    const o = document.createElement("div");
    o.className = "pdf-overlay";
    d.appendChild(o);
    v.div = d;
    v.links = l;
    v.overlay = o;
    if (this.claudeMark && this.claudeMark.page === v.n) d.appendChild(this.markEl(this.claudeMark.label));
    return d;
  }

  /** The page Claude last looked at: a small mark on its corner (null clears it). */
  claudeMark: { page: number; label: string } | null = null;
  setClaudeMark(page: number | null, label = "Claude") {
    for (const el of this.pagesEl.querySelectorAll(".claude-mark")) el.remove();
    this.claudeMark = page ? { page, label } : null;
    const v = page ? this.pages[page - 1] : null;
    if (v) v.div.appendChild(this.markEl(label));
  }
  private markEl(label: string) {
    const m = document.createElement("div");
    m.className = "claude-mark";
    m.textContent = label;
    m.title = `${label} looked at this page`;
    return m;
  }

  /** Scrolls to the top of a page. */
  goToPage(n: number, smooth = true) {
    if (n >= 1 && n <= this.pages.length) this.scrollToPoint(n, null, 0, 0.02, smooth);
  }

  private async draw(page: PDFPageProxy, scale: number): Promise<HTMLCanvasElement> {
    const dpr = window.devicePixelRatio || 1;
    const vp = page.getViewport({ scale: scale * dpr });
    const c = document.createElement("canvas");
    c.width = Math.ceil(vp.width);
    c.height = Math.ceil(vp.height);
    await page.render({ canvas: c, viewport: vp }).promise;
    return c;
  }

  private attachCanvas(v: PageView, c: HTMLCanvasElement, scale: number) {
    c.style.width = `${v.width * scale}px`;
    c.style.height = `${v.height * scale}px`;
    if (v.canvas) v.canvas.replaceWith(c);
    else v.div.insertBefore(c, v.overlay);
    v.canvas = c;
    v.rendered = scale;
    if (!v.linksLoaded) this.loadLinks(v);
    if (!v.textLoaded) this.loadText(v);
  }

  private queue(n: number) {
    const v = this.pages[n - 1];
    if (this.pinchTimer) return; // the stretched canvases stand in until the pinch settles
    if (!v || v.rendered === this.scale || this.renderQueue.has(n) || !this.doc) return;
    this.renderQueue.add(n);
    const doc = this.doc;
    const scale = this.scale;
    doc
      .getPage(n)
      .then((p) => this.draw(p, scale))
      .then((c) => {
        if (this.doc === doc && this.scale === scale) this.attachCanvas(v, c, scale);
      })
      .catch(() => {})
      .finally(() => this.renderQueue.delete(n));
  }

  private relayout() {
    const keep = this.position();
    if (this.fitWidth) this.scale = this.fitScale(this.pages);
    this.size();
    this.restore(keep);
    for (const v of this.pages) if (this.isNear(v)) this.queue(v.n);
    this.cb.onStatus();
  }

  /** Sets every page's box to the current scale; canvases stretch until they are redrawn. */
  private size() {
    for (const v of this.pages) {
      v.div.style.width = `${v.width * this.scale}px`;
      v.div.style.height = `${v.height * this.scale}px`;
      v.div.style.setProperty("--total-scale-factor", String(this.scale));
      if (v.canvas) {
        v.canvas.style.width = v.div.style.width;
        v.canvas.style.height = v.div.style.height;
      }
    }
  }

  zoom(f: number | "fit") {
    if (f === "fit") this.fitWidth = true;
    else {
      this.fitWidth = false;
      this.scale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, this.scale * f));
    }
    this.relayout();
  }

  // ------------------------------------------------------------------ pinch zoom

  private pinchTimer = 0;

  private onPinch(e: WheelEvent) {
    e.preventDefault();
    if (!this.doc) return;
    // Trackpad pinches send small pixel deltas; a ctrl+mouse wheel sends big ones, so cap a step.
    const d = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    this.pinchBy(Math.exp(-Math.max(-50, Math.min(50, d)) / 100), e.clientX, e.clientY);
  }

  private pinch: { f: number; cx: number; cy: number } | null = null;

  /**
   * Gathers a pinch's steps into one zoom a frame. WebKit sends a gesture event for every
   * trackpad report, often several a frame, and each zoom lays out every page again.
   */
  private pinchBy(f: number, cx: number, cy: number) {
    if (this.pinch) {
      this.pinch.f *= f;
      this.pinch.cx = cx;
      this.pinch.cy = cy;
      return;
    }
    const p = { f, cx, cy };
    this.pinch = p;
    requestAnimationFrame(() => {
      this.pinch = null;
      this.zoomAt(p.f, p.cx, p.cy);
    });
  }

  /**
   * Zooms by `f` keeping the document point under (cx, cy) fixed on screen. Pages are only
   * resized while the gesture runs; they are redrawn sharp once it has been still for a moment.
   */
  zoomAt(f: number, cx: number, cy: number) {
    const next = Math.max(MIN_SCALE, Math.min(MAX_SCALE, this.scale * f));
    if (next === this.scale) return;
    const at = this.pointAt(cx, cy);
    this.fitWidth = false;
    this.scale = next;
    this.size();
    if (at) {
      const r = at.v.div.getBoundingClientRect();
      this.quiet();
      this.scroller.scrollLeft += r.left + at.x * this.scale - cx;
      this.scroller.scrollTop += r.top + at.y * this.scale - cy;
    }
    clearTimeout(this.pinchTimer);
    this.pinchTimer = window.setTimeout(() => {
      this.pinchTimer = 0;
      for (const v of this.pages) if (this.isNear(v)) this.queue(v.n);
    }, 160);
    this.cb.onStatus();
  }

  /** The page nearest (cx, cy) on screen and that point in page points (may lie off the page). */
  private pointAt(cx: number, cy: number): { v: PageView; x: number; y: number } | null {
    let best: { v: PageView; r: DOMRect; d: number } | null = null;
    for (const v of this.pages) {
      const r = v.div.getBoundingClientRect();
      const d = cy < r.top ? r.top - cy : cy > r.bottom ? cy - r.bottom : 0;
      if (!best || d < best.d) best = { v, r, d };
      if (d === 0 || r.top > cy) break;
    }
    if (!best) return null;
    return { v: best.v, x: (cx - best.r.left) / this.scale, y: (cy - best.r.top) / this.scale };
  }

  private isNear(v: PageView) {
    const top = v.div.offsetTop;
    const s = this.scroller;
    return top + v.div.offsetHeight > s.scrollTop - 800 && top < s.scrollTop + s.clientHeight + 800;
  }

  // ------------------------------------------------------------------ positions

  /** The reading position: page and point offset at the top of the view. */
  position(): { page: number; y: number } {
    if (!this.pages.length) return { page: 1, y: 0 };
    const top = this.scroller.scrollTop;
    for (const v of this.pages) {
      if (v.div.offsetTop + v.div.offsetHeight > top) return { page: v.n, y: Math.max(0, (top - v.div.offsetTop) / this.scale) };
    }
    return { page: this.pages.length, y: 0 };
  }

  /** Scrolls back to a position from `position()`. */
  restorePosition(p: { page: number; y: number }) {
    this.restore(p);
  }

  private restore(p: { page: number; y: number }) {
    const v = this.pages[Math.min(p.page, this.pages.length) - 1];
    if (!v) return;
    this.quiet();
    this.scroller.scrollTop = v.div.offsetTop + p.y * this.scale;
  }

  private pagesNear(p: { page: number; y: number }, views: PageView[], scale: number): number[] {
    const h = this.scroller.clientHeight / scale;
    const out: number[] = [];
    let acc = -p.y;
    for (let n = p.page; n <= views.length && acc < h + 100; n++) {
      out.push(n);
      acc += views[n - 1].height + 12 / scale;
    }
    return out.length ? out : views.length ? [1] : [];
  }

  /**
   * Scrolls so that the page point (x, y), in unrotated page points, sits `frac` of the way
   * down the view. A null x stands for the middle of the line, which only matters on a page
   * turned by /Rotate, where the page's y runs across the screen.
   */
  scrollToPoint(page: number, x: number | null, y: number, frac = 0.3, smooth = false) {
    const v = this.pages[page - 1];
    if (!v) return;
    this.quiet();
    const d = toView(v, x ?? v.pw / 2, y);
    const s = this.scroller;
    const top = v.div.offsetTop + d.y * this.scale - s.clientHeight * frac;
    // zoomed in past the width: bring the point into view sideways too, when it is off screen
    let left: number | undefined;
    if (x != null && s.scrollWidth > s.clientWidth) {
      const px = v.div.getBoundingClientRect().left - s.getBoundingClientRect().left + s.scrollLeft + d.x * this.scale;
      if (px < s.scrollLeft + 24 || px > s.scrollLeft + s.clientWidth - 24) left = px - s.clientWidth / 2;
    }
    s.scrollTo({ top, left, behavior: smooth ? "smooth" : "auto" });
  }

  private quiet(ms = 120) {
    this.quietUntil = performance.now() + ms;
  }

  private onScroll() {
    const p = this.position();
    if (p.page !== this.currentPage) {
      this.currentPage = p.page;
      this.cb.onStatus();
    }
    if (performance.now() < this.quietUntil || !this.latched || !this.latchFile) return;
    if (performance.now() - this.inputAt > 400) return;
    const line = this.lineAtView(this.latchFile);
    if (line != null) this.cb.onLatchScroll(this.latchFile, line);
  }

  // ------------------------------------------------------------------ SyncTeX

  /** The file the latch follows: the one open in the source pane. */
  latchFile: string | null = null;

  private map(file: string): LineMap | null {
    const now = this.cb.sourceOf(file);
    const then = this.builtText.get(file);
    if (now == null || then == null || now === then) return null;
    const m = this.maps.get(file);
    if (m && m.text === now) return m.map;
    const map = lineMap(then, now);
    this.maps.set(file, { text: now, map });
    return map;
  }
  /** Current 1-based line -> line in the build. */
  private toBuilt(file: string, line: number): number {
    const m = this.map(file);
    if (!m) return line;
    return m.toOld(line);
  }
  /** Line in the build -> current 1-based line. */
  private fromBuilt(file: string, line: number): number {
    const m = this.map(file);
    if (!m) return line;
    return m.toNew(line);
  }

  private anchorMap(file: string): AnchorMap | null {
    if (!this.st || !this.idx) return null;
    const tag = findTag(this.st, file);
    if (tag === undefined) return null;
    let a = this.anchors.get(tag);
    if (!a) {
      a = AnchorMap.build(this.idx, tag, (page) => this.pages[page - 1]?.ph ?? 792);
      this.anchors.set(tag, a);
    }
    return a;
  }

  /** Latching: show the PDF position of a (fractional, current) source line at the top third. */
  follow(file: string, line: number) {
    if (!this.latched) return;
    const a = this.anchorMap(file);
    if (!a) return;
    const p = a.toPdf(this.toBuilt(file, Math.floor(line)) + (line % 1));
    if (p) this.scrollToPoint(p.page, null, p.y, LATCH_FRAC);
  }

  /** The scrollTop that latching wants for a source line, or null when it has no place. */
  private followTop(file: string, line: number): number | null {
    const a = this.anchorMap(file);
    const p = a?.toPdf(this.toBuilt(file, Math.floor(line)) + (line % 1));
    const v = p && this.pages[p.page - 1];
    if (!p || !v) return null;
    const s = this.scroller;
    const top = v.div.offsetTop + toView(v, v.pw / 2, p.y).y * this.scale - s.clientHeight * LATCH_FRAC;
    return Math.max(0, Math.min(s.scrollHeight - s.clientHeight, top));
  }

  private glide: { file: string; line: number } | null = null;
  private glideFrame = 0;

  /**
   * Latching when the source is in another process (the native app): its targets come over two
   * process hops, unevenly, two in one frame and none in the next. Jumping to each one stutters,
   * so the pages ease toward the newest target once a frame, as the editor does for the PDF.
   */
  glideFollow(file: string, line: number) {
    if (!this.latched) return;
    this.glide = { file, line };
    if (this.glideFrame) return;
    const step = () => {
      this.glideFrame = 0;
      const g = this.glide;
      const target = g && performance.now() - this.inputAt > 400 ? this.followTop(g.file, g.line) : null;
      if (target == null) return void (this.glide = null);
      const s = this.scroller;
      const diff = target - s.scrollTop;
      this.quiet();
      // close enough, or too far to ease through: go there
      if (Math.abs(diff) < 2 || Math.abs(diff) > s.clientHeight * 2) {
        s.scrollTop = target;
        this.glide = null;
        return;
      }
      s.scrollTop += diff * 0.5;
      this.glideFrame = requestAnimationFrame(step);
    };
    this.glideFrame = requestAnimationFrame(step);
  }

  private lineAtView(file: string): number | null {
    const a = this.anchorMap(file);
    if (!a) return null;
    const top = this.scroller.scrollTop + this.scroller.clientHeight * LATCH_FRAC;
    const v = this.pages.find((pv) => pv.div.offsetTop + pv.div.offsetHeight > top);
    if (!v) return null;
    const l = a.toLine({ page: v.n, y: fromView(v, v.width / 2, (top - v.div.offsetTop) / this.scale).y });
    return l == null ? null : this.fromBuilt(file, Math.floor(l)) + (l % 1);
  }

  /** The page a (current, 1-based) source line typesets on, or null. */
  pageOf(file: string, line: number): number | null {
    if (!this.st || !this.idx) return null;
    const tag = findTag(this.st, file);
    if (tag === undefined) return null;
    return forward(this.idx, tag, this.toBuilt(file, line))?.rects[0]?.page ?? null;
  }

  /** Forward search: highlight the word at (line, col) of file and bring it into view. */
  /** `quiet`: a search step asked, so a line with nothing typeset says nothing. */
  async forwardSync(file: string, line: number, col: number, quiet = false): Promise<boolean> {
    if (!this.st || !this.idx) return false;
    const tag = findTag(this.st, file);
    if (tag === undefined) {
      if (quiet) return false;
      this.message = `${file} is not in this PDF`;
      this.cb.onStatus();
      return false;
    }
    const built = this.toBuilt(file, line);
    const hit = forward(this.idx, tag, built);
    if (!hit || !hit.rects.length) {
      if (quiet) return false;
      this.message = "Nothing on the page for this line";
      this.cb.onStatus();
      return false;
    }
    const src = this.cb.sourceOf(file);
    const ctx = src ? sourceContextAt(src.split("\n"), line, col) : null;
    let word: { page: number; x: number; y: number; w: number; h: number } | null = null;
    if (ctx) {
      for (const r of hit.rects) {
        const words = await this.wordsOf(r.page);
        const w = locateWord(words, r, ctx);
        if (w) {
          word = { page: r.page, x: w.x, y: w.y, w: w.w, h: w.h };
          break;
        }
      }
    }
    const first = hit.rects[0];
    const target = word ?? first;
    this.scrollToPoint(target.page, target.x + target.w / 2, target.y, 0.35, true);
    this.highlight(word ? [word] : hit.rects, word ? "word" : "line");
    this.message = word ? "" : hit.approximate ? "Nearest typeset line" : "";
    this.cb.onStatus();
    return true;
  }

  private highlight(rects: { page: number; x: number; y: number; w: number; h: number }[], kind: "word" | "line") {
    for (const v of this.pages) v.overlay.replaceChildren();
    for (const r of rects) {
      const v = this.pages[r.page - 1];
      if (!v) continue;
      const d = document.createElement("div");
      d.className = `pdf-hl pdf-hl-${kind}`;
      const pad = kind === "word" ? 2 : 3;
      const b = rectToView(v, r);
      d.style.left = `${(b.x - pad) * this.scale}px`;
      d.style.top = `${(b.y - pad) * this.scale}px`;
      d.style.width = `${(b.w + 2 * pad) * this.scale}px`;
      d.style.height = `${(b.h + 2 * pad) * this.scale}px`;
      v.overlay.appendChild(d);
      setTimeout(() => d.classList.add("fade"), 1400);
      setTimeout(() => d.remove(), 2600);
    }
  }

  private async wordsOf(n: number): Promise<PdfWord[]> {
    const v = this.pages[n - 1];
    if (!v || !this.doc) return [];
    if (v.words) return v.words;
    const page = await this.doc.getPage(n);
    const tc = await page.getTextContent();
    const [x0, , , y1] = page.view;
    // Words are put together on the page as shown, where the lines of a page turned by /Rotate
    // (pdflscape) run left to right, then stored in unrotated page points like SyncTeX's.
    const runs: TextRun[] = [];
    for (const it of tc.items) {
      if (!("str" in it) || !it.str) continue;
      const [, , c, d, e, f] = it.transform as number[];
      const h = it.height || Math.hypot(c, d);
      const o = toView(v, e - x0, y1 - f);
      runs.push({ str: it.str, x: o.x, y: o.y - h * 0.8, w: it.width, h });
    }
    v.words = runsToWords(runs).map((w) => ({ ...w, ...rectFromView(v, w) }));
    return v.words;
  }

  private async onClick(e: MouseEvent) {
    const div = (e.target as HTMLElement).closest(".pdf-page") as HTMLDivElement | null;
    if (!div || !this.st) return;
    e.preventDefault();
    const n = Number(div.dataset.page);
    const r = div.getBoundingClientRect();
    const v = this.pages[n - 1];
    if (!v) return;
    const { x, y } = fromView(v, (e.clientX - r.left) / this.scale, (e.clientY - r.top) / this.scale);
    const hit = reverse(this.st, n, x, y);
    if (!hit) return;
    let line = hit.line;
    let col: number | null = null;
    const src = this.cb.sourceOf(hit.file);
    if (src) {
      const ctx = contextAt(await this.wordsOf(n), x, y);
      if (ctx) {
        const lines = src.split("\n");
        const cur = this.fromBuilt(hit.file, line);
        const w = refineWithWords(lines, cur, ctx);
        if (w && w.confident) {
          this.cb.onReverse({ file: hit.file, line: w.line, col: w.col, approximate: false });
          this.mark(n, x, y);
          return;
        }
      }
      line = this.fromBuilt(hit.file, line);
    }
    this.cb.onReverse({ file: hit.file, line, col, approximate: hit.approximate });
    this.mark(n, x, y);
  }

  private mark(n: number, x: number, y: number) {
    const v = this.pages[n - 1];
    if (!v) return;
    const d = document.createElement("div");
    d.className = "pdf-click";
    const p = toView(v, x, y);
    d.style.left = `${p.x * this.scale - 6}px`;
    d.style.top = `${p.y * this.scale - 6}px`;
    v.overlay.appendChild(d);
    setTimeout(() => d.remove(), 700);
  }

  /** Reverse search at a mouse position, as a ⌘-click does (the menu's Show in Editor). */
  reverseAt(e: MouseEvent) {
    void this.onClick(e);
  }

  // ------------------------------------------------------------------ text selection

  /** Draws a page's selectable text: transparent spans over the glyphs, scaled by CSS on zoom. */
  private async loadText(v: PageView) {
    const doc = this.doc;
    if (!doc) return;
    v.textLoaded = true;
    try {
      const page = await doc.getPage(v.n);
      if (this.doc !== doc) return;
      const layer = new pdfjs.TextLayer({ textContentSource: page.streamTextContent(), container: v.text, viewport: page.getViewport({ scale: 1 }) });
      await layer.render();
      if (this.doc !== doc) return;
      // pdf.js's trick for smooth drags: while selecting, this covers the page so a drag over
      // a gap between lines doesn't jump to the end of the page
      const end = document.createElement("div");
      end.className = "endOfContent";
      v.text.appendChild(end);
    } catch {
      v.textLoaded = false;
    }
  }

  /** The selection, when it lies in the pages. */
  private selRange(): Range | null {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
    const r = sel.getRangeAt(0);
    return this.pagesEl.contains(r.commonAncestorContainer) ? r : null;
  }

  hasSelection(): boolean {
    const r = this.selRange();
    return !!r && !!r.toString().trim();
  }

  clearSelection() {
    if (this.selRange()) window.getSelection()?.removeAllRanges();
  }

  /** The selected pieces of text with their boxes on the page as shown, in points. */
  private selectedRuns(r: Range): SelRun[] {
    const out: SelRun[] = [];
    for (const v of this.pages) {
      if (!v.textLoaded || !r.intersectsNode(v.div)) continue;
      const pr = v.div.getBoundingClientRect();
      const s = this.scale;
      for (const sp of v.text.querySelectorAll<HTMLElement>("span:not(.markedContent)")) {
        const node = sp.firstChild;
        if (!node || node.nodeType !== Node.TEXT_NODE || !r.intersectsNode(node)) continue;
        const str = node.textContent ?? "";
        const a = node === r.startContainer ? r.startOffset : 0;
        const b = node === r.endContainer ? r.endOffset : str.length;
        if (b <= a || !str.length) continue;
        const br = sp.getBoundingClientRect();
        out.push({
          text: str.slice(a, b),
          page: v.n,
          x: (br.left - pr.left + (br.width * a) / str.length) / s,
          y: (br.top - pr.top) / s,
          w: (br.width * (b - a)) / str.length / s,
          h: br.height / s,
        });
      }
    }
    return out;
  }

  /** The selection as text to paste ("" when nothing is selected here). */
  selectedText(): string {
    const r = this.selRange();
    return r ? copyText(this.selectedRuns(r), (a, b) => this.hyphenInSource(a, b)) : "";
  }

  /** Whether "a-b" is written with its hyphen in the source, so a line-end hyphen stays. */
  private hyphenInSource(a: string, b: string): boolean {
    const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`(^|[^\\p{L}])${esc(a)}-${esc(b)}`, "iu");
    for (const t of this.builtText.values()) if (re.test(t)) return true;
    return false;
  }

  private onCopy(e: ClipboardEvent) {
    const t = this.selectedText();
    if (!t || !e.clipboardData) return;
    e.clipboardData.setData("text/plain", t);
    e.preventDefault();
  }

  /** Copies the selection (y, and the menu's Copy). */
  copySelection(): boolean {
    const t = this.selectedText();
    if (!t) return false;
    this.cb.clipboardWrite?.(t);
    const n = t.split(/\s+/).filter(Boolean).length;
    this.message = `Copied ${n} word${n === 1 ? "" : "s"}`;
    this.cb.onStatus();
    return true;
  }

  private dbl: { t: number; x: number; y: number } | null = null;
  /** A mousedown (plain or ⌘) landed on the selection: the click that follows focuses the editor on it. */
  private downOnSelection: { x: number; y: number } | null = null;
  /** A press in the pages that can change the selection, until the mouse comes up. */
  private pressed = false;
  /** The editor shows the selection (onSelectSource), so dropping it here must say so. */
  private mirrored = false;
  private mirroredRange: Range | null = null;
  private settleSeq = 0;

  private onDown(e: MouseEvent) {
    if (e.button !== 0) return;
    this.downOnSelection = null;
    if (e.detail === 1 && !e.shiftKey && !e.altKey && this.inSelection(e.clientX, e.clientY)) {
      // keep the selection: no collapse, no drag
      this.downOnSelection = { x: e.clientX, y: e.clientY };
      e.preventDefault();
      this.scroller.focus({ preventScroll: true });
      return;
    }
    this.pressed = true;
    ((e.target as HTMLElement).closest?.(".textLayer") as HTMLElement | null)?.classList.add("selecting");
    this.dbl = e.detail === 2 ? { t: performance.now(), x: e.clientX, y: e.clientY } : null;
  }

  private onUp(e: MouseEvent) {
    const d = this.dbl;
    this.dbl = null;
    if (!d || e.button !== 0 || e.detail !== 2) return;
    if ((e.target as HTMLElement).closest(".pdf-link, button, select, .pdf-snip-head, .pdf-board-bar")) return;
    // held, or dragged by words: a selection, not a jump
    if (performance.now() - d.t >= DOUBLE_CLICK_HOLD_MS || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4) return;
    window.getSelection()?.removeAllRanges();
    void this.onClick(e);
  }

  private onClickUp(e: MouseEvent) {
    const d = this.downOnSelection;
    this.downOnSelection = null;
    if (d) {
      // a click on the selection (plain or ⌘): the editor takes focus with it selected
      e.preventDefault();
      if (Math.hypot(e.clientX - d.x, e.clientY - d.y) <= 4) void this.sendSelection();
      return;
    }
    if (e.metaKey || e.ctrlKey) this.onCmdClick(e);
  }

  private onCmdClick(e: MouseEvent) {
    this.clearSelection();
    void this.onClick(e);
  }

  /**
   * After a press in the pages: the selection there, if any, goes to the editor without focus;
   * if there is none now and the editor was showing one, it is told to drop it.
   */
  async settle() {
    const seq = ++this.settleSeq;
    if (!this.hasSelection()) {
      if (this.mirrored) {
        this.mirrored = false;
        this.cb.onSelectionCleared?.();
      }
      return;
    }
    // the same selection still (a click on the scroll bar, a press that changed nothing): shown already
    const r = this.selRange()!;
    const was = this.mirroredRange;
    if (this.mirrored && was && sameRange(r, was)) return;
    const t = await this.selectionToSource();
    // a newer selection, or the selection gone while this one was looked up
    if (seq !== this.settleSeq || !this.hasSelection()) return;
    if (!t) {
      this.message = this.st ? "Couldn't place the selection in the source" : "No SyncTeX in this build";
      this.cb.onStatus();
      if (this.mirrored) {
        this.mirrored = false;
        this.cb.onSelectionCleared?.();
      }
      return;
    }
    this.mirrored = true;
    this.mirroredRange = r.cloneRange();
    this.cb.onSelectSource?.(t, { focus: false });
  }

  private inSelection(x: number, y: number): boolean {
    const r = this.selRange();
    if (!r) return false;
    for (const q of r.getClientRects()) if (x >= q.left - 1 && x <= q.right + 1 && y >= q.top - 1 && y <= q.bottom + 1) return true;
    return false;
  }

  private onContextMenu(e: MouseEvent) {
    if (!(e.target as HTMLElement).closest(".pdf-page")) return;
    e.preventDefault();
    this.cb.onContextMenu?.({ text: this.selectedText(), at: e });
  }

  /**
   * Where a selection end sits, from its text node: one character's box beside the caret,
   * turned into page points as shown.
   */
  private caretAt(node: Node, offset: number, side: "start" | "end"): { v: PageView; x: number; y: number; inWord: number; word: string } | null {
    let text: Text | null = null;
    let off = offset;
    if (node.nodeType === Node.TEXT_NODE) text = node as Text;
    else {
      // between elements: the first text after the start, or the last before the end
      const walk = document.createTreeWalker(this.pagesEl, NodeFilter.SHOW_TEXT);
      const kid = side === "start" ? node.childNodes[offset] : node.childNodes[offset - 1];
      if (side === "start") {
        walk.currentNode = kid ?? node;
        text = (kid && kid.nodeType === Node.TEXT_NODE ? kid : walk.nextNode()) as Text | null;
        off = 0;
      } else {
        walk.currentNode = kid ?? node;
        if (kid) {
          let last: Node | null = null;
          const inner = document.createTreeWalker(kid, NodeFilter.SHOW_TEXT);
          for (let n = inner.nextNode(); n; n = inner.nextNode()) last = n;
          text = (last ?? (kid.nodeType === Node.TEXT_NODE ? kid : walk.previousNode())) as Text | null;
        } else text = walk.previousNode() as Text | null;
        off = text?.length ?? 0;
      }
    }
    if (!text || !text.length) return null;
    off = Math.max(0, Math.min(text.length, off));
    // a selection that starts on a space starts at the word after it (and an end, before it)
    if (side === "start") while (off < text.length - 1 && /\s/.test(text.data[off])) off++;
    else while (off > 1 && /\s/.test(text.data[off - 1])) off--;
    // the character after the caret (its left edge) or the one before it (its right edge)
    const after = side === "start" ? off < text.length : off === 0;
    const r = document.createRange();
    if (after) {
      r.setStart(text, off);
      r.setEnd(text, off + 1);
    } else {
      r.setStart(text, off - 1);
      r.setEnd(text, off);
    }
    const q = r.getBoundingClientRect();
    if (!q.height) return null;
    // the middle of that character finds the word; the text itself says how far into it the
    // caret is (glyph widths vary too much to tell from where it sits)
    let inWord = 0;
    const str = text.data;
    while (off - inWord > 0 && /\S/.test(str[off - inWord - 1])) inWord++;
    // the whole word the caret's character belongs to
    const c = after ? off : off - 1;
    let a = c;
    let b = c + 1;
    while (a > 0 && /\S/.test(str[a - 1])) a--;
    while (b < str.length && /\S/.test(str[b])) b++;
    const word = /\S/.test(str[c] ?? "") ? str.slice(a, b) : "";
    const at = this.pointAt((q.left + q.right) / 2, q.top + q.height / 2);
    return at ? { v: at.v, x: at.x, y: at.y, inWord, word } : null;
  }

  /** One end of a selection in the source: exact when its word was found there. */
  private async selectionEnd(p: { v: PageView; x: number; y: number; inWord: number; word: string }, side: "start" | "end") {
    if (!this.st) return null;
    const words = await this.wordsOf(p.v.n);
    const boxes = words.map((w) => rectToView(p.v, w));
    const at = wordAtCaret(words, boxes, p.x, p.y, side);
    if (!at) return null;
    // Word boxes are spread by character count, so near a word's edge the box can belong to
    // its neighbour: when the text says otherwise, take the nearest word with that text.
    if (p.word && words[at.idx].text !== p.word) {
      for (let d = 1; d <= 3; d++) {
        const k = [at.idx - d, at.idx + d].find((i) => words[i]?.text === p.word);
        if (k !== undefined) {
          at.idx = k;
          break;
        }
      }
    }
    // a start mid-word, or an end anywhere in a word: the count from the text is exact
    if (p.inWord > 0 || side === "start") at.offset = Math.min(p.inWord, words[at.idx].text.length);
    const w = words[at.idx];
    const hit = reverse(this.st, p.v.n, w.x + w.w / 2, w.y + w.h / 2);
    if (!hit) return null;
    const src = this.cb.sourceOf(hit.file);
    const line = this.fromBuilt(hit.file, hit.line);
    if (src == null) return { file: hit.file, line, col: null as number | null, lines: [] as string[] };
    const lines = src.split("\n");
    // a word hyphenated at a line end is one word in the source: measure the offset in it whole
    let whole = w.text;
    let offset = at.offset;
    const prev = words[at.idx - 1];
    const next = words[at.idx + 1];
    const split = (x: string, y: string) => /\p{L}-$/u.test(x) && /^\p{Ll}/u.test(y);
    if (prev && split(prev.text, w.text)) {
      whole = prev.text.slice(0, -1) + w.text;
      offset += prev.text.length - 1;
    } else if (next && split(w.text, next.text)) {
      whole = w.text.slice(0, -1) + next.text;
      offset = Math.min(offset, w.text.length - 1);
    }
    const m = refineWithWords(lines, line, endContext(words, at.idx));
    if (m && m.confident) return { file: hit.file, line: m.line, col: endColumn(lines, m, whole, offset, side) as number | null, lines };
    return { file: hit.file, line, col: null as number | null, lines };
  }

  /** The source range of the selection, for visual mode; null when it can't be placed. */
  async selectionToSource(): Promise<SourceSelection | null> {
    const r = this.selRange();
    if (!r || !this.st) return null;
    const text = r.toString();
    const ps = this.caretAt(r.startContainer, r.startOffset, "start");
    const pe = this.caretAt(r.endContainer, r.endOffset, "end");
    let a = ps ? await this.selectionEnd(ps, "start") : null;
    let b = pe ? await this.selectionEnd(pe, "end") : null;
    if (!a && !b) return null;
    a ??= { ...b!, col: null };
    b ??= { ...a, col: null };
    let note = "";
    if (b.file !== a.file) {
      note = `The selection runs out of ${a.file}: selected only its part there`;
      b = { ...a, col: null };
    }
    const lines = a.lines;
    const len = (l: number) => (lines[l - 1] ?? "").length;
    const swapped = b.line < a.line || (b.line === a.line && a.col != null && b.col != null && b.col <= a.col);
    if (swapped) [a, b] = [{ ...b, col: null }, { ...a, col: null }];
    let mode: SourceSelection["mode"] = "visual";
    let from: { line: number; col: number };
    let toEx: { line: number; col: number };
    let approximate = true;
    if (a.col != null && b.col != null) {
      from = { line: a.line, col: a.col };
      toEx = { line: b.line, col: b.col };
      approximate = agreement(lines, from, toEx, text) < 0.7;
      if (approximate && !note) note = "Approximate: the source between the ends doesn't match the selection well";
    } else if (a.col != null || b.col != null) {
      from = a.col != null ? { line: a.line, col: a.col } : { line: a.line, col: (lines[a.line - 1] ?? "").search(/\S|$/) };
      toEx = b.col != null ? { line: b.line, col: b.col } : { line: b.line, col: len(b.line) };
      note ||= "Approximate: one end couldn't be matched word for word (math, a table, a picture)";
    } else {
      mode = "visual-line";
      from = { line: a.line, col: 0 };
      toEx = { line: b.line, col: 0 };
      note ||= "Approximate: no words to match at either end of the selection";
    }
    // vim holds the last selected character, not the one after it
    let to = toEx;
    if (mode === "visual") {
      if (toEx.col > 0) to = { line: toEx.line, col: toEx.col - 1 };
      else if (toEx.line > from.line) to = { line: toEx.line - 1, col: Math.max(0, len(toEx.line - 1) - 1) };
      if (to.line < from.line || (to.line === from.line && to.col < from.col)) to = { ...from };
    }
    return { file: a.file, from, to, mode, approximate: approximate || !!note, note, pdfText: this.selectedText() };
  }

  /** A click on the selection, or ␣e with one: the range in the editor, in visual mode, focused. */
  async sendSelection(): Promise<boolean> {
    this.settleSeq++;
    const t = await this.selectionToSource();
    if (!t) {
      this.message = this.st ? "Couldn't place the selection in the source" : "No SyncTeX in this build";
      this.cb.onStatus();
      return false;
    }
    this.mirrored = true;
    this.mirroredRange = this.selRange()?.cloneRange() ?? null;
    this.cb.onSelectSource?.(t, { focus: true });
    return true;
  }

  // ------------------------------------------------------------------ links

  /** Places a link jumped from, for ⌃o / ␣[ (back) and ⌃i / ␣] (forward). */
  private jumps = new JumpList<{ page: number; y: number }>();

  private async loadLinks(v: PageView) {
    const doc = this.doc;
    if (!doc) return;
    v.linksLoaded = true;
    let annots: LinkAnnotation[];
    let view: number[];
    try {
      const page = await doc.getPage(v.n);
      view = page.view;
      annots = (await page.getAnnotations({ intent: "display" })) as LinkAnnotation[];
    } catch {
      return;
    }
    if (this.doc !== doc) return;
    const els = pageLinks(annots, view).map((l) => {
      const a = document.createElement("a");
      a.className = "pdf-link";
      // percentages, so zooming needs no redraw
      const b = rectToView(v, l);
      a.style.left = `${(b.x / v.width) * 100}%`;
      a.style.top = `${(b.y / v.height) * 100}%`;
      a.style.width = `${(b.w / v.width) * 100}%`;
      a.style.height = `${(b.h / v.height) * 100}%`;
      a.title = l.target.kind === "url" ? l.target.url : "";
      a.addEventListener("click", (e) => {
        // ⌘-click stays SyncTeX; a plain click follows the link
        if (e.metaKey || e.ctrlKey || e.detail > 1) return;
        e.preventDefault();
        e.stopPropagation();
        this.followLink(l.target);
      });
      // a double click on a link would follow it, then jump to the source at the target
      a.addEventListener("dblclick", (e) => e.stopPropagation());
      return a;
    });
    v.links.replaceChildren(...els);
  }

  private async followLink(t: LinkTarget) {
    if (t.kind === "url") {
      window.open(t.url, "_blank"); // the main process hands http(s) and mailto to the system
      this.message = `Opened ${t.url.replace(/^mailto:/, "")}`;
      this.cb.onStatus();
      return;
    }
    if (t.kind === "action") {
      if (t.action === "GoBack") return this.back();
      if (t.action === "GoForward") return this.forward();
      const n = actionPage(t.action, this.currentPage, this.pages.length);
      if (n != null) this.jumpTo(n, null, null);
      return;
    }
    const doc = this.doc;
    if (!doc) return;
    try {
      const dest = typeof t.dest === "string" ? await doc.getDestination(t.dest) : (t.dest as unknown[]);
      if (!Array.isArray(dest) || this.doc !== doc) throw new Error("no such destination");
      const ref = dest[0];
      const index = typeof ref === "number" ? ref : await doc.getPageIndex(ref as Parameters<typeof doc.getPageIndex>[0]);
      const page = await doc.getPage(index + 1);
      if (this.doc !== doc) return;
      const p = destPoint(dest, page.view);
      this.jumpTo(index + 1, p.x, p.y);
    } catch {
      this.message = "That link's target isn't in this PDF";
      this.cb.onStatus();
    }
  }

  /** Follows a link to (page, y in points; null means the page top), remembering where from. */
  private jumpTo(page: number, x: number | null, y: number | null) {
    const v = this.pages[page - 1];
    if (!v) return;
    this.jumps.push(this.position());
    // the target a little below the top edge, so the line above it gives context
    const top = y == null ? 0 : toView(v, x != null && x > 0 ? x : v.pw / 2, y).y;
    this.go({ page, y: Math.max(0, top - 24 / this.scale) });
    if (y != null) this.mark(page, x != null && x > 0 ? x : 36, y + 6);
    this.message = "␣[ or ⌃o goes back";
    this.cb.onStatus();
  }

  /** Back to where the last followed link was clicked. */
  back() {
    const p = this.jumps.goBack(this.position());
    if (!p) {
      this.message = "No link to go back from";
      this.cb.onStatus();
      return;
    }
    this.go(p);
    this.message = this.jumps.canBack ? "" : this.jumps.canForward ? "␣] or ⌃i goes forward again" : "";
    this.cb.onStatus();
  }

  forward() {
    const p = this.jumps.goForward(this.position());
    if (!p) {
      this.message = "Nothing to go forward to";
      this.cb.onStatus();
      return;
    }
    this.go(p);
    this.message = "";
    this.cb.onStatus();
  }

  /** Shows (page, y) at the top of the view; when latched the source follows, as for a scroll. */
  private go(p: { page: number; y: number }) {
    this.restore(p);
    this.onScroll();
    if (this.latched && this.latchFile) {
      const line = this.lineAtView(this.latchFile);
      if (line != null) this.cb.onLatchScroll(this.latchFile, line);
    }
  }

  // ------------------------------------------------------------------ keyboard

  private pending = "";
  /** gt / gT in the PDF: the preview's next or previous tab. */
  onTab?: (dir: 1 | -1) => void;
  private onKey(e: KeyboardEvent) {
    if (e.metaKey) {
      // ⌘[ and ⌘], as in a browser
      if (e.key === "[" || e.key === "]") {
        e.preventDefault();
        if (e.key === "[") this.back();
        else this.forward();
      }
      return;
    }
    const s = this.scroller;
    const step = 60;
    const k = e.key;
    const page = () => this.pages[this.position().page - 1]?.div.offsetHeight ?? s.clientHeight;
    const by = (dy: number) => s.scrollBy({ top: dy });
    let handled = true;
    if (k === "y" && !this.pending && this.hasSelection()) this.copySelection();
    else if (k === "Escape" && this.hasSelection()) {
      this.clearSelection();
      void this.settle();
    }
    else if (this.pending === "g" && k === "g") s.scrollTop = 0;
    else if (this.pending === "g" && (k === "t" || k === "T")) this.onTab?.(k === "t" ? 1 : -1);
    else if (k === "o" && e.ctrlKey) this.back();
    else if ((k === "i" || k === "Tab") && e.ctrlKey) this.forward();
    else if (k === "j" || k === "ArrowDown") by(step);
    else if (k === "k" || k === "ArrowUp") by(-step);
    else if (k === "d" && e.ctrlKey) by(s.clientHeight / 2);
    else if (k === "u" && e.ctrlKey) by(-s.clientHeight / 2);
    else if (k === "f" && e.ctrlKey) by(s.clientHeight - 40);
    else if (k === "b" && e.ctrlKey) by(-(s.clientHeight - 40));
    else if (k === " ") by(e.shiftKey ? -(s.clientHeight - 40) : s.clientHeight - 40);
    else if (k === "J") by(page() + 12);
    else if (k === "K") by(-(page() + 12));
    else if (k === "G") s.scrollTop = s.scrollHeight;
    else if (k === "+" || k === "=") this.zoom(1.15);
    else if (k === "-") this.zoom(1 / 1.15);
    else if (k === "0") this.zoom("fit");
    else if (k === "g") {
      this.pending = "g";
      e.preventDefault();
      return;
    } else handled = false;
    this.pending = "";
    if (handled) e.preventDefault();
  }
}

/**
 * Every page of a PDF drawn for printing at `dpi`, as PNGs with their sizes in points.
 * Pages go one at a time so a long document never holds more than one big canvas.
 */
export async function renderForPrint(data: Uint8Array, dpi: number, onPage?: (n: number, of: number) => void): Promise<PrintPage[]> {
  const task = pdfjs.getDocument({ data });
  const doc = await task.promise;
  try {
    const out: PrintPage[] = [];
    const c = document.createElement("canvas");
    for (let n = 1; n <= doc.numPages; n++) {
      onPage?.(n, doc.numPages);
      const page = await doc.getPage(n);
      const base = page.getViewport({ scale: 1 }); // points, with the page's rotation
      const vp = page.getViewport({ scale: dpi / 72 });
      c.width = Math.ceil(vp.width);
      c.height = Math.ceil(vp.height);
      const ctx = c.getContext("2d")!;
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, c.width, c.height);
      await page.render({ canvas: c, viewport: vp, intent: "print" }).promise;
      const blob = await new Promise<Blob | null>((r) => c.toBlob(r, "image/png"));
      if (!blob) throw new Error(`Could not draw page ${n}`);
      out.push({ png: new Uint8Array(await blob.arrayBuffer()), width: base.width, height: base.height });
      page.cleanup();
    }
    return out;
  } finally {
    task.destroy();
  }
}

/** Page 1 of a PDF as a canvas `width` CSS pixels wide, for document thumbnails. */
export async function renderThumb(data: Uint8Array, width: number): Promise<HTMLCanvasElement> {
  const task = pdfjs.getDocument({ data });
  const doc = await task.promise;
  try {
    const page = await doc.getPage(1);
    const base = page.getViewport({ scale: 1 });
    const scale = width / base.width;
    const dpr = window.devicePixelRatio || 1;
    const vp = page.getViewport({ scale: scale * dpr });
    const c = document.createElement("canvas");
    c.width = Math.ceil(vp.width);
    c.height = Math.ceil(vp.height);
    c.style.width = `${width}px`;
    c.style.height = `${base.height * scale}px`;
    await page.render({ canvas: c, viewport: vp }).promise;
    return c;
  } finally {
    task.destroy();
  }
}

/** Whether two ranges start and end at the same places (false once a page's text was redrawn). */
function sameRange(a: Range, b: Range): boolean {
  try {
    return a.compareBoundaryPoints(Range.START_TO_START, b) === 0 && a.compareBoundaryPoints(Range.END_TO_END, b) === 0;
  } catch {
    return false;
  }
}
