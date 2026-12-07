// Source -> PDF ("forward search") and the line index it needs.
//
// Glue records are the reliable carriers of input lines (see reverse.ts), so the index is
// built from them first. Each source line maps to the stretch of each line box between its
// first and last word space, which is close to the words that line produced.

import type { Box, SyncTeX } from "./parse.js";

export interface PdfRect {
  page: number;
  x: number;
  /** Top edge, top-left origin. */
  y: number;
  w: number;
  h: number;
}

export interface ForwardHit {
  tag: number;
  line: number;
  /** The line that actually matched (may differ from the asked line when we searched nearby). */
  matchedLine: number;
  /** One rect per line box the source line produced, in page order. */
  rects: PdfRect[];
  approximate: boolean;
}

interface Span {
  box: Box;
  x0: number;
  x1: number;
}

export interface LineIndex {
  /** key "tag:line" -> spans from glue records. */
  glue: Map<string, Span[]>;
  /** key "tag:line" -> boxes stamped with that line (less reliable). */
  boxes: Map<string, Box[]>;
  /** tag -> highest line seen. */
  maxLine: Map<number, number>;
}

const key = (tag: number, line: number) => `${tag}:${line}`;

export function buildIndex(st: SyncTeX): LineIndex {
  const glue = new Map<string, Span[]>();
  const boxes = new Map<string, Box[]>();
  const maxLine = new Map<number, number>();
  const pages = [...st.pages.keys()].sort((a, b) => a - b);
  for (const p of pages) {
    const pg = st.pages.get(p)!;
    for (const b of pg.boxes) {
      if (b.kind === "hbox" || b.kind === "vbox") {
        const k = key(b.tag, b.line);
        let arr = boxes.get(k);
        if (!arr) boxes.set(k, (arr = []));
        arr.push(b);
        bump(b.tag, b.line);
      }
      if (b.kind !== "hbox" || !b.hasGlue) continue;
      const byLine = new Map<string, Span>();
      for (const l of b.leaves) {
        if (l.kind !== "glue") continue;
        const k = key(l.tag, l.line);
        const s = byLine.get(k);
        if (s) {
          s.x0 = Math.min(s.x0, l.x);
          s.x1 = Math.max(s.x1, l.x);
        } else byLine.set(k, { box: b, x0: l.x, x1: l.x });
        bump(l.tag, l.line);
      }
      for (const [k, s] of byLine) {
        let arr = glue.get(k);
        if (!arr) glue.set(k, (arr = []));
        arr.push(s);
      }
    }
  }
  return { glue, boxes, maxLine };

  function bump(tag: number, line: number) {
    if ((maxLine.get(tag) ?? 0) < line) maxLine.set(tag, line);
  }
}

/** Words on the margins of a span: glue sits between words, so pad toward the box edges. */
function spanRect(s: Span, onlyLineInBox: boolean): PdfRect {
  const b = s.box;
  const x0 = onlyLineInBox ? b.x : Math.max(b.x, s.x0 - 60);
  const x1 = onlyLineInBox ? b.x + b.w : Math.min(b.x + b.w, s.x1 + 60);
  return { page: b.page, x: x0, y: b.y - b.h, w: x1 - x0, h: b.h + b.d };
}

function boxRect(b: Box): PdfRect {
  return { page: b.page, x: b.x, y: b.y - b.h, w: b.w, h: b.h + b.d };
}

/**
 * Forward search. Looks for the exact line first, then lines nearby (blank lines and
 * \begin lines produce no text), searching downward first since a command line usually
 * typesets what follows it.
 */
export function forward(idx: LineIndex, tag: number, line: number, maxDistance = 8): ForwardHit | null {
  for (let d = 0; d <= maxDistance; d++) {
    for (const cand of d === 0 ? [line] : [line + d, line - d]) {
      if (cand < 1) continue;
      const spans = idx.glue.get(key(tag, cand));
      if (spans && spans.length) {
        const rects = spans.map((s) => {
          const lines = new Set(s.box.leaves.filter((l) => l.kind === "glue").map((l) => key(l.tag, l.line)));
          return spanRect(s, lines.size === 1);
        });
        return { tag, line, matchedLine: cand, rects, approximate: d !== 0 };
      }
      const boxes = idx.boxes.get(key(tag, cand));
      if (boxes && boxes.length) {
        // Prefer the smallest boxes: big vboxes stamped with a line are page bodies.
        const sorted = [...boxes].sort((a, b) => a.w * (a.h + a.d) - b.w * (b.h + b.d));
        return { tag, line, matchedLine: cand, rects: [boxRect(sorted[0])], approximate: true };
      }
    }
  }
  return null;
}

/** Union of the rects on the first page they touch. */
export function firstPageRect(hit: ForwardHit): PdfRect {
  const page = hit.rects[0].page;
  const on = hit.rects.filter((r) => r.page === page);
  const x0 = Math.min(...on.map((r) => r.x));
  const y0 = Math.min(...on.map((r) => r.y));
  const x1 = Math.max(...on.map((r) => r.x + r.w));
  const y1 = Math.max(...on.map((r) => r.y + r.h));
  return { page, x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
