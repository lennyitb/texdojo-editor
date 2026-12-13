import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  AnchorMap,
  buildIndex,
  findTag,
  forward,
  lineMap,
  longestIncreasing,
  parseSyncTeX,
  refineWithWords,
  reverse,
} from "../src/synctex/index.js";

const dir = new URL("./fixtures/lab08/", import.meta.url);
const text = gunzipSync(readFileSync(new URL("phelan-lab08.synctex.gz", dir))).toString("utf8");
const src = readFileSync(new URL("phelan-lab08.tex", dir), "utf8").split("\n");
interface Sample {
  page: number;
  x: number;
  y: number;
  word: string;
  true_line: number;
  before: string[];
  after: string[];
}
// Ground truth: 1,639 PDF words whose source line is known from a unique four-word match
// (scripts/synctex-truth.py on Lenny's ELT-1031 Lab 08 report).
const samples: Sample[] = JSON.parse(readFileSync(new URL("truth.json", dir), "utf8"));

const st = parseSyncTeX(text);
const main = findTag(st, "phelan-lab08.tex")!;

function stats(errs: (number | null)[]) {
  const n = errs.length;
  const ok = errs.filter((e): e is number => e !== null);
  return {
    exact: ok.filter((e) => e === 0).length / n,
    within2: ok.filter((e) => e <= 2).length / n,
    over10: ok.filter((e) => e > 10).length / n,
    max: Math.max(...ok),
    none: (n - ok.length) / n,
  };
}

describe("parser", () => {
  it("reads inputs and pages", () => {
    expect(st.pages.size).toBe(14);
    expect(main).toBe(1);
    expect(st.inputs.get(1)).toMatch(/phelan-lab08\.tex$/);
  });

  it("maps /work/ paths from TeX dojo builds", () => {
    const s = parseSyncTeX("SyncTeX Version:1\nInput:1:/work/./report.tex\nInput:2:/work/sec/intro.tex\nContent:\n");
    expect(findTag(s, "sec/intro.tex")).toBe(2);
    expect(s.inputs.get(1)).toBe("report.tex");
  });
});

describe("reverse search on Lab 08 (1,639 words)", () => {
  const plain = samples.map((s) => {
    const h = reverse(st, s.page, s.x, s.y);
    return h && h.tag === main ? Math.abs(h.line - s.true_line) : null;
  });

  it("matches the study: 93.8% exact, 99.5% within 2 lines, worst 11", () => {
    const r = stats(plain);
    console.log("glue method", r);
    expect(r.exact).toBeGreaterThanOrEqual(0.937);
    expect(r.max).toBeLessThanOrEqual(11);
    expect(r.within2).toBeGreaterThanOrEqual(0.995);
    expect(r.over10).toBeLessThanOrEqual(0.001);
  });

  it("word check lands on the exact line", () => {
    const refined = samples.map((s) => {
      const h = reverse(st, s.page, s.x, s.y);
      if (!h || h.tag !== main) return null;
      const w = refineWithWords(src, h.line, { before: s.before, word: s.word, after: s.after });
      const line = w && w.confident ? w.line : h.line;
      return Math.abs(line - s.true_line);
    });
    const r = stats(refined);
    console.log("glue + word check", r);
    expect(r.exact).toBeGreaterThanOrEqual(0.99);
    expect(r.max).toBeLessThanOrEqual(3);
  });
});

describe("forward search", () => {
  const idx = buildIndex(st);

  it("round-trips: forward then reverse gives the same line", () => {
    let ok = 0;
    let total = 0;
    const lines = [...new Set(samples.map((s) => s.true_line))];
    for (const line of lines) {
      const f = forward(idx, main, line, 0);
      if (!f) continue;
      total++;
      const r = f.rects[0];
      const back = reverse(st, r.page, r.x + 2, r.y + r.h / 2);
      if (back && back.line === line) ok++;
    }
    console.log("round trip", ok, "/", total);
    expect(total).toBeGreaterThan(60);
    expect(ok / total).toBeGreaterThan(0.85);
  });

  it("puts every known word's line on the right page", () => {
    let good = 0;
    for (const s of samples) {
      const f = forward(idx, main, s.true_line);
      if (f && f.rects.some((r) => r.page === s.page)) good++;
    }
    expect(good / samples.length).toBeGreaterThan(0.97);
  });
});

describe("scroll anchors", () => {
  const idx = buildIndex(st);
  const map = AnchorMap.build(idx, main, () => 792);

  it("is monotonic and covers the document", () => {
    const a = map.anchors;
    expect(a.length).toBeGreaterThan(100);
    expect(a[0].line).toBeLessThan(70);
    expect(a[a.length - 1].line).toBeGreaterThan(330);
    for (let i = 1; i < a.length; i++) {
      expect(a[i].line).toBeGreaterThan(a[i - 1].line);
      expect(a[i].page * 1e5 + a[i].y).toBeGreaterThan(a[i - 1].page * 1e5 + a[i - 1].y);
    }
  });

  it("interpolates both ways consistently", () => {
    const a = map.anchors;
    for (const line of [a[1].line + 0.5, 120.5, 200, 290.25, a[a.length - 2].line]) {
      const p = map.toPdf(line)!;
      const back = map.toLine(p)!;
      expect(Math.abs(back - line)).toBeLessThan(0.01);
    }
  });
});

describe("helpers", () => {
  it("longestIncreasing", () => {
    expect(longestIncreasing([1, 5, 2, 3, 9, 4, 5], (x) => x)).toEqual([1, 2, 3, 4, 5]);
  });

  it("lineMap follows inserted and deleted lines", () => {
    const m = lineMap("a\nb\nc\nd\ne", "a\nx\ny\nb\nc\ne");
    expect(m.toNew(2)).toBe(4);
    expect(m.toNew(5)).toBe(6);
    expect(m.toOld(4)).toBe(2);
    expect(m.toOld(1)).toBe(1);
  });
});

describe("shiftPages", () => {
  it("moves a cropped page's records by its offset", async () => {
    const { parseSyncTeX, shiftPages } = await import("../src/synctex/index.js");
    const text = "SyncTeX Version:1\nInput:1:/work/snippets.tex\nOutput:pdf\nMagnification:1000\nUnit:1\nX Offset:0\nY Offset:0\nContent:\n!1\n{1\n[1,4:657818,657818:1000000,100000,0\n(1,4:657818,1315636:500000,50000,0\ng1,4:1315636,1315636\n)\n]\n}1\nPostamble:\n";
    const st = parseSyncTeX(text);
    const b = st.pages.get(1)!.boxes[0];
    const x = b.x, y = b.y;
    const leaf = st.pages.get(1)!.leaves[0];
    const lx = leaf.x;
    shiftPages(st, new Map([[1, [5, 7] as [number, number]]]));
    expect(b.x).toBeCloseTo(x - 5);
    expect(b.y).toBeCloseTo(y - 7);
    expect(leaf.x).toBeCloseTo(lx - 5);
  });
});
