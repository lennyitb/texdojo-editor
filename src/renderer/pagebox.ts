// Page geometry for pages turned by /Rotate (pdflscape, \pdfpageattr, scanned pages).
// SyncTeX, the text layer and link boxes all live in the unrotated page box, measured from its
// top-left corner in points; the screen shows the page turned clockwise by /Rotate.

export interface PageBox {
  /** Unrotated width and height, in points. */
  pw: number;
  ph: number;
  /** /Rotate, clockwise: 0, 90, 180 or 270. */
  rot: number;
}

/** An unrotated page point (from the page box's top-left, in points) as shown on screen. */
export function toView(v: PageBox, x: number, y: number): { x: number; y: number } {
  switch (v.rot) {
    case 90:
      return { x: v.ph - y, y: x };
    case 180:
      return { x: v.pw - x, y: v.ph - y };
    case 270:
      return { x: y, y: v.pw - x };
    default:
      return { x, y };
  }
}

/** The inverse of `toView`: a point on the shown page back in unrotated page points. */
export function fromView(v: PageBox, x: number, y: number): { x: number; y: number } {
  switch (v.rot) {
    case 90:
      return { x: y, y: v.ph - x };
    case 180:
      return { x: v.pw - x, y: v.ph - y };
    case 270:
      return { x: v.pw - y, y: x };
    default:
      return { x, y };
  }
}

/** An unrotated page rectangle (top-left corner, size) as shown on screen. */
export function rectToView(v: PageBox, r: { x: number; y: number; w: number; h: number }) {
  const a = toView(v, r.x, r.y);
  const b = toView(v, r.x + r.w, r.y + r.h);
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) };
}

/** The inverse of `rectToView`. */
export function rectFromView(v: PageBox, r: { x: number; y: number; w: number; h: number }) {
  const a = fromView(v, r.x, r.y);
  const b = fromView(v, r.x + r.w, r.y + r.h);
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) };
}
