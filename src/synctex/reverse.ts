// PDF -> source ("reverse search").
//
// The measured method (Lab 08 study, 1,639 words): inside each line hbox, glue (word-space)
// records carry the correct input line, while kerns and most glyph records carry the line
// where TeX shipped out the page. So we pick the nearest glue record to the left of the
// click inside the innermost line box: 94% exact, 100% within 2 lines, worst case 11.
//
// When there is no glue to read (math, tables of numbers, TikZ) we fall back to the nearest
// record in the innermost box and flag the result as approximate.

import type { Box, Leaf, SyncTeX } from "./parse.js";

export type ReverseMethod = "glue" | "leaf" | "box" | "nearest";

export interface ReverseHit {
  tag: number;
  file: string;
  line: number;
  /** True when no word-space record could be used: the line may be off. */
  approximate: boolean;
  method: ReverseMethod;
  /** The box the click resolved to, for the debug overlay. */
  box: Box | null;
  /** The record whose line was used, for the debug overlay. */
  record: Leaf | null;
}

/** Vertical slack (points) when testing whether a click falls inside a line box. */
const V_SLACK = 1;

function contains(b: Box, x: number, y: number): boolean {
  return b.x <= x && x <= b.x + b.w && b.y - b.h - V_SLACK <= y && y <= b.y + b.d + V_SLACK;
}

const area = (b: Box) => b.w * (b.h + b.d);

/**
 * Resolves a click at (x, y) in PDF points (top-left origin) on a 1-based page.
 */
export function reverse(st: SyncTeX, page: number, x: number, y: number): ReverseHit | null {
  const pg = st.pages.get(page);
  if (!pg) return null;
  const hit = (tag: number, line: number, method: ReverseMethod, box: Box | null, record: Leaf | null): ReverseHit => ({
    tag,
    file: st.inputs.get(tag) ?? "",
    line,
    approximate: method !== "glue",
    method,
    box,
    record,
  });

  const cands = pg.boxes.filter((b) => b.kind === "hbox" && contains(b, x, y));
  if (cands.length) {
    let box = minBy(cands, area)!;
    // Line boxes nest (inline math, \qty, \textbf in some setups): climb to the smallest
    // enclosing box that has word spaces.
    if (!box.hasGlue) {
      const withGlue = cands.filter((b) => b !== box && b.hasGlue);
      if (withGlue.length) box = minBy(withGlue, area)!;
    }
    const glue = box.leaves.filter((l) => l.kind === "glue");
    if (glue.length) {
      const left = glue.filter((l) => l.x <= x);
      const pick = left.length ? maxBy(left, (l) => l.x)! : minBy(glue, (l) => l.x)!;
      return hit(pick.tag, pick.line, "glue", box, pick);
    }
    // No glue: nearest leaf to the left inside the innermost box.
    const inner = minBy(cands, area)!;
    const leaves = inner.leaves.filter((l) => l.kind !== "ref");
    if (leaves.length) {
      const left = leaves.filter((l) => l.x <= x);
      const pick = left.length ? maxBy(left, (l) => l.x)! : minBy(leaves, (l) => l.x)!;
      return hit(pick.tag, pick.line, "leaf", inner, pick);
    }
    return hit(inner.tag, inner.line, "box", inner, null);
  }

  // Not inside any line: the smallest vbox around the point, then the nearest line box.
  const vboxes = pg.boxes.filter((b) => b.kind === "vbox" && contains(b, x, y));
  const lineBoxes = pg.boxes.filter((b) => b.kind === "hbox" && b.hasGlue);
  const pool = vboxes.length ? lineBoxes.filter((b) => vboxes.some((v) => isInside(b, minBy(vboxes, area)!))) : lineBoxes;
  const near = minBy(pool.length ? pool : lineBoxes, (b) => boxDistance(b, x, y));
  if (near) {
    const glue = near.leaves.filter((l) => l.kind === "glue");
    const pick = glue.length ? minBy(glue, (l) => Math.abs(l.x - x))! : null;
    return hit(pick ? pick.tag : near.tag, pick ? pick.line : near.line, "nearest", near, pick);
  }
  const anyLeaf = minBy(pg.leaves, (l) => Math.hypot(l.x - x, l.y - y));
  if (anyLeaf) return hit(anyLeaf.tag, anyLeaf.line, "nearest", anyLeaf.parent, anyLeaf);
  return null;
}

function isInside(b: Box, outer: Box): boolean {
  for (let p = b.parent; p; p = p.parent) if (p === outer) return true;
  return false;
}

export function boxDistance(b: Box, x: number, y: number): number {
  const dx = x < b.x ? b.x - x : x > b.x + b.w ? x - (b.x + b.w) : 0;
  const top = b.y - b.h;
  const bot = b.y + b.d;
  const dy = y < top ? top - y : y > bot ? y - bot : 0;
  return Math.hypot(dx, dy);
}

export function minBy<T>(xs: T[], f: (x: T) => number): T | undefined {
  let best: T | undefined;
  let bv = Infinity;
  for (const x of xs) {
    const v = f(x);
    if (v < bv) {
      bv = v;
      best = x;
    }
  }
  return best;
}

export function maxBy<T>(xs: T[], f: (x: T) => number): T | undefined {
  return minBy(xs, (x) => -f(x));
}
