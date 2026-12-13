import { describe, expect, it } from "vitest";
import { fromView, rectFromView, rectToView, toView } from "../src/renderer/pagebox.js";

const letter = { pw: 612, ph: 792 };

describe("page rotation", () => {
  it("leaves unrotated pages alone", () => {
    expect(toView({ ...letter, rot: 0 }, 72, 100)).toEqual({ x: 72, y: 100 });
  });

  it("turns /Rotate 90 clockwise: the page's top edge becomes the right edge", () => {
    const v = { ...letter, rot: 90 };
    expect(toView(v, 0, 0)).toEqual({ x: 792, y: 0 });
    expect(toView(v, 612, 792)).toEqual({ x: 0, y: 612 });
  });

  it("turns /Rotate 270 the other way: the page's top edge becomes the left edge", () => {
    const v = { ...letter, rot: 270 };
    expect(toView(v, 0, 0)).toEqual({ x: 0, y: 612 });
  });

  it("round-trips every rotation", () => {
    for (const rot of [0, 90, 180, 270]) {
      const v = { ...letter, rot };
      const p = toView(v, 123, 456);
      expect(fromView(v, p.x, p.y)).toEqual({ x: 123, y: 456 });
    }
  });

  it("turns rectangles and keeps them positive", () => {
    const r = rectToView({ ...letter, rot: 90 }, { x: 72, y: 100, w: 200, h: 12 });
    expect(r).toEqual({ x: 792 - 112, y: 72, w: 12, h: 200 });
  });

  it("turns rectangles back", () => {
    for (const rot of [0, 90, 180, 270]) {
      const v = { ...letter, rot };
      const r = { x: 72, y: 100, w: 200, h: 12 };
      expect(rectFromView(v, rectToView(v, r))).toEqual(r);
    }
  });
});
