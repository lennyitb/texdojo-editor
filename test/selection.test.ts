import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { agreement, copyText, endColumn, endContext, findTag, parseSyncTeX, plainText, refineWithWords, reverse, wordAtCaret, type PdfWord, type SelRun } from "../src/synctex/index.js";

// A paragraph as the text layer gives it: one run per line, 12 pt apart, right edge at 400.
const line = (text: string, i: number, right = 400, page = 1): SelRun => ({ text, page, x: 72, y: 100 + i * 12, w: right - 72, h: 10 });

describe("copyText", () => {
  it("joins the lines of a paragraph and puts hyphenated words back together", () => {
    const runs = [line("The bridge is balanced when the de-", 0), line("tector reads zero, so the unknown", 1), line("resistance follows.", 2, 180)];
    expect(copyText(runs)).toBe("The bridge is balanced when the detector reads zero, so the unknown resistance follows.");
  });

  it("keeps a hyphen the source has", () => {
    const runs = [line("a well-", 0), line("known result", 1, 200)];
    expect(copyText(runs, (a, b) => a === "well" && b === "known")).toBe("a well-known result");
  });

  it("starts a new paragraph after a short line or a bigger gap", () => {
    const short = [line("First paragraph ends here.", 0, 220), line("Second one starts.", 1)];
    expect(copyText(short)).toBe("First paragraph ends here.\n\nSecond one starts.");
    const gap = [line("One line of text that runs on", 0), line("to the right margin.", 1), { ...line("Next.", 4), y: 100 + 2 * 12 + 18 }];
    expect(copyText(gap)).toBe("One line of text that runs on to the right margin.\n\nNext.");
  });

  it("puts runs on the same line together, with a space only across a gap", () => {
    const runs: SelRun[] = [
      { text: "Ohm", page: 1, x: 72, y: 100, w: 20, h: 10 },
      { text: "’s", page: 1, x: 92, y: 100, w: 6, h: 10 },
      { text: "law", page: 1, x: 102, y: 100, w: 16, h: 10 },
    ];
    expect(copyText(runs)).toBe("Ohm’s law");
  });

  it("expands ligatures and drops soft hyphens", () => {
    expect(plainText("eﬃcient ﬁeld ﬂow of­ten")).toBe("efficient field flow often");
    expect(copyText([line("the ﬁrst ﬁgure", 0, 200)])).toBe("the first figure");
  });
});

describe("selection ends", () => {
  const words: PdfWord[] = ["(see", "Figure", "3),", "the", "gain"].map((text, i) => ({ text, x: 72 + i * 40, y: 100, w: 30, h: 10, run: 0 }));
  const boxes = words.map(({ x, y, w, h }) => ({ x, y, w, h }));

  it("finds the word and the characters before the caret", () => {
    expect(wordAtCaret(words, boxes, 72 + 40 + 15, 105, "start")).toEqual({ idx: 1, offset: 3 });
    expect(wordAtCaret(words, boxes, 72 + 40 * 4 + 30, 105, "end")).toEqual({ idx: 4, offset: 4 });
  });

  it("gives a caret in a gap to the next word for a start, the previous for an end", () => {
    expect(wordAtCaret(words, boxes, 72 + 35, 105, "start")).toEqual({ idx: 1, offset: 0 });
    expect(wordAtCaret(words, boxes, 72 + 35, 105, "end")).toEqual({ idx: 0, offset: 4 });
  });

  it("takes punctuation the source has around a word", () => {
    const src = ["as shown (see \\cref{fig:gain}), the gain"];
    const tok = { line: 1, col: 10, len: 3 }; // "see"
    expect(endColumn(src, tok, "(see", 0, "start")).toBe(9);
    expect(endColumn(src, { line: 1, col: 36, len: 4 }, "gain", 4, "end")).toBe(40);
    // "3)," in the PDF ends a word whose source is a \cref: no token to extend
    expect(endColumn(["the gain), then"], { line: 1, col: 4, len: 4 }, "gain),", 6, "end")).toBe(10);
  });

  it("checks the words between the ends", () => {
    const src = ["The bridge is balanced when the detector", "reads zero. % a note", "Next paragraph."];
    expect(agreement(src, { line: 1, col: 4 }, { line: 2, col: 11 }, "bridge is balanced when the de- tector reads zero.")).toBeGreaterThan(0.8);
    expect(agreement(src, { line: 3, col: 0 }, { line: 3, col: 15 }, "bridge is balanced when the detector")).toBeLessThan(0.3);
  });
});

// Lab 08: random selections made from the ground-truth words (each a run of 2 to 40 words on
// one page), each end mapped the way the preview maps it. Both lines must be right.
describe("selections on Lab 08", () => {
  const dir = new URL("./fixtures/lab08/", import.meta.url);
  const st = parseSyncTeX(gunzipSync(readFileSync(new URL("lab08.synctex.gz", dir))).toString("utf8"));
  const src = readFileSync(new URL("lab08.tex", dir), "utf8").split("\n");
  interface Sample {
    page: number;
    x: number;
    y: number;
    word: string;
    true_line: number;
    before: string[];
    after: string[];
  }
  const samples: Sample[] = JSON.parse(readFileSync(new URL("truth.json", dir), "utf8"));
  expect(findTag(st, "lab08.tex")).toBeDefined();

  const end = (s: Sample) => {
    const hit = reverse(st, s.page, s.x, s.y);
    if (!hit) return null;
    const m = refineWithWords(src, hit.line, { before: s.before, word: s.word, after: s.after });
    return m && m.confident ? m.line : null;
  };

  it("places both ends on the right line for most selections", () => {
    let seed = 7;
    const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    let exact = 0;
    let placed = 0;
    const n = 400;
    for (let k = 0; k < n; k++) {
      const i = Math.floor(rand() * (samples.length - 41));
      const j = i + 1 + Math.floor(rand() * 39);
      const a = samples[i];
      const b = samples[j];
      if (a.page !== b.page) {
        k--;
        continue;
      }
      const la = end(a);
      const lb = end(b);
      if (la != null && lb != null) placed++;
      if (la === a.true_line && lb === b.true_line) exact++;
    }
    // eslint-disable-next-line no-console
    console.log(`Lab 08 selections: ${exact}/${n} both ends exact, ${placed}/${n} placed by words`);
    expect(exact / n).toBeGreaterThan(0.85);
  });

  it("builds the context for an end from its neighbours", () => {
    const ws: PdfWord[] = ["a", "b", "c", "d", "e"].map((text, i) => ({ text, x: i, y: 0, w: 1, h: 1, run: 0 }));
    expect(endContext(ws, 0)).toEqual({ before: [], word: "a", after: ["b", "c", "d"] });
  });
});
