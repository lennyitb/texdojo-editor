import { describe, expect, it } from "vitest";
import { actionPage, destPoint, isExternal, JumpList, pageLinks } from "../src/renderer/links";

const letter = [0, 0, 612, 792];

describe("pageLinks", () => {
  it("turns hyperref link annotations into top-left page boxes", () => {
    const ls = pageLinks(
      [
        { subtype: "Link", rect: [100, 700, 120, 712], dest: "figure.3" },
        { subtype: "Link", rect: [72, 600, 200, 612], url: "https://example.org/x" },
        { subtype: "Link", rect: [72, 500, 90, 512], action: "NextPage" },
        { subtype: "Text", rect: [0, 0, 1, 1] },
        { subtype: "Link", rect: [0, 0, 1, 1], url: "javascript:alert(1)" },
      ],
      letter,
    );
    expect(ls).toEqual([
      { x: 100, y: 80, w: 20, h: 12, target: { kind: "dest", dest: "figure.3" } },
      { x: 72, y: 180, w: 128, h: 12, target: { kind: "url", url: "https://example.org/x" } },
      { x: 72, y: 280, w: 18, h: 12, target: { kind: "action", action: "NextPage" } },
    ]);
  });

  it("respects a page box that doesn't start at the origin", () => {
    const [l] = pageLinks([{ subtype: "Link", rect: [110, 710, 130, 722], dest: "x" }], [10, 10, 622, 802]);
    expect(l).toMatchObject({ x: 100, y: 80 });
  });

  it("opens only http(s) and mailto outside", () => {
    expect(isExternal("https://a.b")).toBe(true);
    expect(isExternal("mailto:a@b.c")).toBe(true);
    expect(isExternal("file:///etc/passwd")).toBe(false);
    expect(isExternal("javascript:void 0")).toBe(false);
  });
});

describe("destPoint", () => {
  const ref = { num: 5, gen: 0 };
  it("reads XYZ, FitH, FitR and Fit destinations", () => {
    expect(destPoint([ref, { name: "XYZ" }, 133.77, 668.33, null], letter)).toEqual({ x: 133.77, y: 792 - 668.33 });
    expect(destPoint([ref, { name: "XYZ" }, null, null, null], letter)).toEqual({ x: null, y: null });
    expect(destPoint([ref, { name: "FitH" }, 500], letter)).toEqual({ x: null, y: 292 });
    expect(destPoint([ref, { name: "FitR" }, 72, 100, 300, 400], letter)).toEqual({ x: 72, y: 392 });
    expect(destPoint([ref, { name: "Fit" }], letter)).toEqual({ x: null, y: null });
  });
});

describe("actionPage", () => {
  it("moves between pages within the document", () => {
    expect(actionPage("NextPage", 3, 3)).toBe(3);
    expect(actionPage("PrevPage", 1, 3)).toBe(1);
    expect(actionPage("LastPage", 1, 9)).toBe(9);
    expect(actionPage("Print", 1, 9)).toBe(null);
  });
});

describe("JumpList", () => {
  it("goes back and forward like a browser", () => {
    const j = new JumpList<number>();
    expect(j.goBack(1)).toBe(null);
    j.push(1); // at 1, followed a link to 5
    j.push(5); // at 5, followed a link to 9
    expect(j.goBack(9)).toBe(5);
    expect(j.goBack(5)).toBe(1);
    expect(j.goBack(1)).toBe(null);
    expect(j.goForward(1)).toBe(5);
    j.push(5); // a new link drops the forward history
    expect(j.canForward).toBe(false);
    expect(j.goBack(7)).toBe(5);
  });
});
