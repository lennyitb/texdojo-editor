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

pdfjs.GlobalWorkerOptions.workerSrc = new URL("./pdf.worker.min.mjs", import.meta.url).toString();

export interface ReverseTarget {
  file: string;
  /** 1-based. */
  line: number;
  col: number | null;
  approximate: boolean;
}

export interface PdfCallbacks {
  /** Source text of a file as it is now, for word checks. */
  sourceOf(file: string): string | null;
  onReverse(t: ReverseTarget): void;
  /** PDF scrolled by the user while latched: the source should follow. */
  onLatchScroll(file: string, line: number): void;
  onStatus(): void;
  /** A button on a snippet board: on a variant's page (sn), or on the board bar (sn null). */
  onSnippetAction?(action: SnippetAction, sn: SnippetInfo | null, arg?: string): void;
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
  /** Clickable link boxes, above the canvas. */
  links: HTMLDivElement;
  linksLoaded: boolean;
}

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
    this.scroller.addEventListener("dblclick", (e) => this.onClick(e));
    this.scroller.addEventListener("click", (e) => (e.metaKey || e.ctrlKey) && this.onClick(e));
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
    const task = pdfjs.getDocument({ data: pdf });
    const doc = await task.promise;
    const views: PageView[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const p = await doc.getPage(n);
      const [x0, y0, x1, y1] = p.view;
      const pw = x1 - x0;
      const ph = y1 - y0;
      const rot = (((p.rotate ?? 0) % 360) + 360) % 360;
      const turned = rot === 90 || rot === 270;
      views.push({ n, div: null as unknown as HTMLDivElement, canvas: null, overlay: null as unknown as HTMLDivElement, width: turned ? ph : pw, height: turned ? pw : ph, pw, ph, rot, rendered: 0, words: null, links: null as unknown as HTMLDivElement, linksLoaded: false });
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
    this.zoomAt(Math.exp(-Math.max(-50, Math.min(50, d)) / 100), e.clientX, e.clientY);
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
    const top = v.div.offsetTop + d.y * this.scale - this.scroller.clientHeight * frac;
    this.scroller.scrollTo({ top, behavior: smooth ? "smooth" : "auto" });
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
    if (p) this.scrollToPoint(p.page, null, p.y, 0.3);
  }

  private lineAtView(file: string): number | null {
    const a = this.anchorMap(file);
    if (!a) return null;
    const top = this.scroller.scrollTop + this.scroller.clientHeight * 0.3;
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
  async forwardSync(file: string, line: number, col: number): Promise<boolean> {
    if (!this.st || !this.idx) return false;
    const tag = findTag(this.st, file);
    if (tag === undefined) {
      this.message = `${file} is not in this PDF`;
      this.cb.onStatus();
      return false;
    }
    const built = this.toBuilt(file, line);
    const hit = forward(this.idx, tag, built);
    if (!hit || !hit.rects.length) {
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
    if (this.pending === "g" && k === "g") s.scrollTop = 0;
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
