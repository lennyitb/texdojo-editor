// Scroll latching: a smooth, monotonic map between source lines and PDF positions.
//
// Forward-sync every line of the main file, keep the longest run of anchors that moves
// steadily down the document (floats, margin notes and footnotes jump and fall out), then
// interpolate linearly between anchors in both directions.

import type { LineIndex } from "./forward.js";
import { forward } from "./forward.js";

export interface Anchor {
  line: number;
  page: number;
  /** Top of the line's first box, PDF points from the top of the page. */
  y: number;
}

/** A position along the whole document: page index plus fraction of page height. */
export interface DocPos {
  page: number;
  y: number;
}

export class AnchorMap {
  readonly anchors: Anchor[];

  constructor(anchors: Anchor[], private pageHeight: (page: number) => number) {
    this.anchors = anchors;
  }

  static build(idx: LineIndex, tag: number, pageHeight: (page: number) => number): AnchorMap {
    const max = idx.maxLine.get(tag) ?? 0;
    const raw: Anchor[] = [];
    for (let line = 1; line <= max; line++) {
      const hit = forward(idx, tag, line, 0);
      if (!hit || hit.approximate) continue;
      const r = hit.rects[0];
      raw.push({ line, page: r.page, y: r.y });
    }
    const pos = (a: Anchor) => a.page * 1e5 + a.y;
    return new AnchorMap(longestIncreasing(raw, pos), pageHeight);
  }

  private flat(p: DocPos): number {
    // page + fraction keeps pages of different heights comparable
    return p.page + p.y / this.pageHeight(p.page);
  }

  private unflat(v: number): DocPos {
    const page = Math.max(1, Math.floor(v));
    return { page, y: (v - page) * this.pageHeight(page) };
  }

  /** Source line (fractional allowed) -> PDF position. */
  toPdf(line: number): DocPos | null {
    const a = this.anchors;
    if (!a.length) return null;
    if (line <= a[0].line) return { page: a[0].page, y: a[0].y };
    if (line >= a[a.length - 1].line) return { page: a[a.length - 1].page, y: a[a.length - 1].y };
    let lo = 0;
    let hi = a.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (a[mid].line <= line) lo = mid;
      else hi = mid;
    }
    const t = (line - a[lo].line) / (a[hi].line - a[lo].line);
    const v0 = this.flat(a[lo]);
    const v1 = this.flat(a[hi]);
    return this.unflat(v0 + t * (v1 - v0));
  }

  /** PDF position -> fractional source line. */
  toLine(p: DocPos): number | null {
    const a = this.anchors;
    if (!a.length) return null;
    const v = this.flat(p);
    const fs = a.map((x) => this.flat(x));
    if (v <= fs[0]) return a[0].line;
    if (v >= fs[fs.length - 1]) return a[a.length - 1].line;
    let lo = 0;
    let hi = a.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (fs[mid] <= v) lo = mid;
      else hi = mid;
    }
    const t = fs[hi] === fs[lo] ? 0 : (v - fs[lo]) / (fs[hi] - fs[lo]);
    return a[lo].line + t * (a[hi].line - a[lo].line);
  }
}

/** Longest strictly increasing subsequence by `key`, O(n log n). Input order is kept. */
export function longestIncreasing<T>(xs: T[], key: (x: T) => number): T[] {
  const tails: number[] = []; // index into xs of the smallest tail for each length
  const prev: number[] = new Array(xs.length).fill(-1);
  for (let i = 0; i < xs.length; i++) {
    const v = key(xs[i]);
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (key(xs[tails[mid]]) < v) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prev[i] = tails[lo - 1];
    tails[lo] = i;
  }
  const out: T[] = [];
  for (let i = tails.length ? tails[tails.length - 1] : -1; i >= 0; i = prev[i]) out.push(xs[i]);
  return out.reverse();
}
