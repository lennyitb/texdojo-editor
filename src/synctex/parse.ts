// SyncTeX file parser. Pure TypeScript, no DOM or Node APIs, so it runs next to PDF.js
// in the renderer and in tests. Input is the decompressed text of a .synctex(.gz) file.
//
// Coordinates are converted to PDF points measured from the top-left of the page,
// the same space PDF.js uses after its viewport flip, so a click can be compared directly.

export type BoxKind = "vbox" | "hbox" | "void-vbox" | "void-hbox";
export type LeafKind = "glue" | "kern" | "char" | "math" | "rule" | "ref";

export interface Rect {
  x: number; // left
  y: number; // baseline (top-left origin, grows downward)
  w: number;
  h: number; // height above baseline
  d: number; // depth below baseline
}

export interface Leaf {
  kind: LeafKind;
  tag: number;
  line: number;
  x: number;
  y: number;
  w: number | null;
  parent: Box;
}

export interface Box extends Rect {
  kind: BoxKind;
  tag: number;
  line: number;
  page: number;
  parent: Box | null;
  boxes: Box[];
  leaves: Leaf[];
  /** True when at least one direct leaf is a glue (word-space) record. */
  hasGlue: boolean;
}

export interface Page {
  number: number;
  /** All boxes on the page, in file order (parents before children). */
  boxes: Box[];
  /** All leaves on the page, in file order. */
  leaves: Leaf[];
  /** Top-level boxes. */
  roots: Box[];
}

export interface SyncTeX {
  version: number;
  /** Input tag -> path, after path mapping. */
  inputs: Map<number, string>;
  /** Raw path as written in the file. */
  rawInputs: Map<number, string>;
  pages: Map<number, Page>;
  magnification: number;
  unit: number;
  xOffset: number;
  yOffset: number;
}

export interface ParseOptions {
  /**
   * Rewrites input paths. TeX dojo builds see the document at /work, so the default
   * strips a leading "/work/" to give paths relative to the document root.
   */
  mapPath?: (raw: string) => string;
}

/** sp per big point: 65536 * 72.27 / 72. */
export const SP_PER_BP = 65781.76;

export function defaultMapPath(raw: string): string {
  let p = raw.startsWith("/work/") ? raw.slice("/work/".length) : raw;
  while (p.startsWith("./")) p = p.slice(2);
  return p.replace(/\/\.\//g, "/");
}

const BOX_KINDS: Record<string, BoxKind> = { "[": "vbox", "(": "hbox", v: "void-vbox", h: "void-hbox" };
const LEAF_KINDS: Record<string, LeafKind> = { g: "glue", k: "kern", x: "char", $: "math", r: "rule", f: "ref" };

export function parseSyncTeX(text: string, opts: ParseOptions = {}): SyncTeX {
  const mapPath = opts.mapPath ?? defaultMapPath;
  const out: SyncTeX = {
    version: 1,
    inputs: new Map(),
    rawInputs: new Map(),
    pages: new Map(),
    magnification: 1000,
    unit: 1,
    xOffset: 0,
    yOffset: 0,
  };

  let page: Page | null = null;
  let stack: Box[] = [];
  let inContent = false;
  let start = 0;
  const n = text.length;

  // Coordinate conversion; offsets are in sp*unit like the records themselves.
  let scale = 1 / SP_PER_BP;
  const cx = (v: number) => (v * out.unit + out.xOffset) * scale;
  const cy = (v: number) => (v * out.unit + out.yOffset) * scale;
  const cl = (v: number) => v * out.unit * scale;

  while (start < n) {
    let end = text.indexOf("\n", start);
    if (end < 0) end = n;
    const ln = text.slice(start, end);
    start = end + 1;
    if (ln.length === 0) continue;
    const c = ln[0];

    if (!inContent) {
      if (ln.startsWith("Input:")) {
        addInput(ln);
      } else if (ln.startsWith("SyncTeX Version:")) {
        out.version = parseInt(ln.slice(16), 10) || 1;
      } else if (ln.startsWith("Magnification:")) {
        out.magnification = parseFloat(ln.slice(14)) || 1000;
      } else if (ln.startsWith("Unit:")) {
        out.unit = parseFloat(ln.slice(5)) || 1;
      } else if (ln.startsWith("X Offset:")) {
        out.xOffset = parseFloat(ln.slice(9)) || 0;
      } else if (ln.startsWith("Y Offset:")) {
        out.yOffset = parseFloat(ln.slice(9)) || 0;
      } else if (ln.startsWith("Content:")) {
        inContent = true;
        scale = (out.magnification / 1000) / SP_PER_BP;
      }
      continue;
    }

    if (c === "{") {
      const num = parseInt(ln.slice(1), 10);
      page = { number: num, boxes: [], leaves: [], roots: [] };
      out.pages.set(num, page);
      stack = [];
      continue;
    }
    if (c === "}") {
      page = null;
      stack = [];
      continue;
    }
    if (c === "]" || c === ")") {
      stack.pop();
      continue;
    }
    if (c === "!") continue; // byte offset bookkeeping
    if (c === "I" && ln.startsWith("Input:")) {
      addInput(ln);
      continue;
    }
    if (ln.startsWith("Postamble:")) {
      inContent = false;
      continue;
    }
    if (!page) continue;

    const boxKind = BOX_KINDS[c];
    if (boxKind !== undefined) {
      const f = fields(ln);
      if (!f || f.length < 7) continue;
      const parent = stack.length ? stack[stack.length - 1] : null;
      const box: Box = {
        kind: boxKind,
        tag: f[0],
        line: f[1],
        x: cx(f[2]),
        y: cy(f[3]),
        w: cl(f[4]),
        h: cl(f[5]),
        d: cl(f[6]),
        page: page.number,
        parent,
        boxes: [],
        leaves: [],
        hasGlue: false,
      };
      page.boxes.push(box);
      if (parent) parent.boxes.push(box);
      else page.roots.push(box);
      if (boxKind === "vbox" || boxKind === "hbox") stack.push(box);
      continue;
    }

    const leafKind = LEAF_KINDS[c];
    if (leafKind !== undefined) {
      const f = fields(ln);
      if (!f || f.length < 4) continue;
      const parent = stack.length ? stack[stack.length - 1] : null;
      if (!parent) continue;
      const leaf: Leaf = {
        kind: leafKind,
        tag: f[0],
        line: f[1],
        x: cx(f[2]),
        y: cy(f[3]),
        w: f.length > 4 ? cl(f[4]) : null,
        parent,
      };
      page.leaves.push(leaf);
      parent.leaves.push(leaf);
      if (leafKind === "glue") parent.hasGlue = true;
    }
  }
  return out;

  function addInput(ln: string) {
    const rest = ln.slice(6);
    const colon = rest.indexOf(":");
    if (colon < 0) return;
    const tag = parseInt(rest.slice(0, colon), 10);
    const raw = rest.slice(colon + 1);
    out.rawInputs.set(tag, raw);
    out.inputs.set(tag, mapPath(raw));
  }
}

// Parses "Xtag,line[,col]:x,y[:w[,h,d]]" into [tag, line, x, y, w?, h?, d?].
// The optional column after the line is dropped. Returns null when malformed.
function fields(ln: string): number[] | null {
  const res: number[] = [];
  let i = 1;
  const n = ln.length;
  let group = 0; // 0: tag,line[,col]  1: x,y  2: w,h,d
  let inGroup = 0;
  while (i <= n) {
    let j = i;
    while (j < n && ln[j] !== "," && ln[j] !== ":") j++;
    const tok = ln.slice(i, j);
    if (tok.length === 0) return null;
    const v = Number(tok);
    if (!Number.isFinite(v)) return null;
    if (!(group === 0 && inGroup === 2)) res.push(v); // skip column
    inGroup++;
    if (j >= n) break;
    if (ln[j] === ":") {
      group++;
      inGroup = 0;
    }
    i = j + 1;
  }
  return res;
}

/** Finds an input tag by path (exact, then by suffix). */
export function findTag(st: SyncTeX, path: string): number | undefined {
  for (const [tag, p] of st.inputs) if (p === path) return tag;
  for (const [tag, p] of st.inputs) if (p.endsWith("/" + path) || path.endsWith("/" + p)) return tag;
  return undefined;
}

/**
 * Moves every record on the given pages by (-dx, -dy) points: for a PDF whose pages were
 * cropped after the build (snippet documents), so SyncTeX positions match the cropped page.
 * Changes `st` in place and returns it.
 */
export function shiftPages(st: SyncTeX, offsets: Map<number, [number, number]>): SyncTeX {
  for (const [n, [dx, dy]] of offsets) {
    const pg = st.pages.get(n);
    if (!pg || (dx === 0 && dy === 0)) continue;
    for (const b of pg.boxes) {
      b.x -= dx;
      b.y -= dy;
    }
    for (const l of pg.leaves) {
      l.x -= dx;
      l.y -= dy;
    }
  }
  return st;
}
