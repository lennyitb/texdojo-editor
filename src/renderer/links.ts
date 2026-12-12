// Links in the PDF: hyperref's \ref, \cite and table of contents entries (internal
// destinations), \url and \href (external), and the few named actions. Pure functions over
// pdf.js annotation data, so they can be tested without a page.

/** pdf.js's Link annotation fields that matter here. */
export interface LinkAnnotation {
  subtype: string;
  rect: number[];
  url?: string;
  unsafeUrl?: string;
  dest?: unknown;
  action?: string;
}

export type LinkTarget = { kind: "url"; url: string } | { kind: "dest"; dest: unknown } | { kind: "action"; action: string };

export interface PageLink {
  /** In page points from the page's top-left corner. */
  x: number;
  y: number;
  w: number;
  h: number;
  target: LinkTarget;
}

/** A page's visible box in PDF user space: [x0, y0, x1, y1] (pdf.js `page.view`). */
export type PageBox = number[];

/** Schemes opened outside the app; anything else (javascript:, file:) is ignored. */
export function isExternal(url: string): boolean {
  return /^(https?|mailto):/i.test(url);
}

/** The links on a page, in page points from its top-left corner. */
export function pageLinks(annots: LinkAnnotation[], view: PageBox): PageLink[] {
  const [x0, , , y1] = view;
  const out: PageLink[] = [];
  for (const a of annots) {
    if (a.subtype !== "Link" || !a.rect || a.rect.length < 4) continue;
    let target: LinkTarget | null = null;
    const url = a.url ?? a.unsafeUrl;
    if (url) target = isExternal(url) ? { kind: "url", url } : null;
    else if (a.dest != null) target = { kind: "dest", dest: a.dest };
    else if (a.action) target = { kind: "action", action: a.action };
    if (!target) continue;
    const [ax0, ay0, ax1, ay1] = a.rect;
    const left = Math.min(ax0, ax1);
    const top = Math.max(ay0, ay1);
    out.push({ x: left - x0, y: y1 - top, w: Math.abs(ax1 - ax0), h: Math.abs(ay1 - ay0), target });
  }
  return out;
}

/**
 * Where an explicit destination ([page, /XYZ left top zoom], /FitH top, /FitR ...) points on
 * its page, in page points from the top-left corner. `y` is null when the destination names
 * only the page (/Fit, or /XYZ with a null top), meaning its top.
 */
export function destPoint(dest: unknown[], view: PageBox): { x: number | null; y: number | null } {
  const [x0, , , y1] = view;
  const kind = (dest[1] as { name?: string } | undefined)?.name ?? "";
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  let left: number | null = null;
  let top: number | null = null;
  switch (kind) {
    case "XYZ":
      left = num(dest[2]);
      top = num(dest[3]);
      break;
    case "FitH":
    case "FitBH":
      top = num(dest[2]);
      break;
    case "FitV":
    case "FitBV":
      left = num(dest[2]);
      break;
    case "FitR":
      left = num(dest[2]);
      top = num(dest[5]);
      break;
  }
  return { x: left == null ? null : left - x0, y: top == null ? null : Math.max(0, y1 - top) };
}

/** The page a named action goes to, or null ("GoBack" and friends are handled by the caller). */
export function actionPage(action: string, current: number, count: number): number | null {
  switch (action) {
    case "NextPage":
      return Math.min(count, current + 1);
    case "PrevPage":
      return Math.max(1, current - 1);
    case "FirstPage":
      return 1;
    case "LastPage":
      return count;
  }
  return null;
}

/** Back and forward through places a link jumped from, like a browser. */
export class JumpList<T> {
  private back: T[] = [];
  private fwd: T[] = [];
  constructor(private max = 100) {}

  /** Records `from` before a jump; forward history is dropped, as in a browser. */
  push(from: T) {
    this.back.push(from);
    if (this.back.length > this.max) this.back.shift();
    this.fwd = [];
  }
  /** The place to go back to, given where we are now; null when there is none. */
  goBack(now: T): T | null {
    const p = this.back.pop();
    if (p === undefined) return null;
    this.fwd.push(now);
    return p;
  }
  goForward(now: T): T | null {
    const p = this.fwd.pop();
    if (p === undefined) return null;
    this.back.push(now);
    return p;
  }
  get canBack() {
    return this.back.length > 0;
  }
  get canForward() {
    return this.fwd.length > 0;
  }
  clear() {
    this.back = [];
    this.fwd = [];
  }
}
