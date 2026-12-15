// Renders the window's bars from LAYOUT (src/shared/layout.ts): the title bar, the source and
// PDF pane bars, the drawer tabs and the status bar. It runs when app.ts imports it, before
// app.ts looks anything up (through chrome-init.ts, its first import), so every element keeps
// the id app.ts expects. The outline/files sidebar builds LAYOUT.sidebar itself (outline.ts).

import { LAYOUT, tooltip, type BarItem } from "../shared/layout.js";

/** One bar item as an element. */
export function barElement(item: BarItem): HTMLElement {
  const tag = item.kind === "button" || item.kind === "title" ? "button" : item.kind === "tabs" || item.kind === "flex" ? "div" : "span";
  const el = document.createElement(tag);
  el.id = item.id;
  if (item.class) el.className = item.class;
  if (item.hidden) el.hidden = true;
  const tip = tooltip(item);
  if (item.kind === "tabs") {
    el.setAttribute("role", "tablist");
    if (tip) el.setAttribute("aria-label", tip);
  } else if (tip) el.title = tip;
  const span = (cls: string, text = "", id?: string) => {
    const s = document.createElement("span");
    s.className = cls;
    s.textContent = text;
    if (id) s.id = id;
    return s;
  };
  if (item.kind === "title") el.append(span("", item.label ?? "", "doc-title"), span("chev", "⌄"));
  else if (item.kind === "status" && item.dot) el.append(span("dot"), span("txt", item.label ?? ""));
  else {
    if (item.dot) el.append(span("dot"));
    if (item.label) el.append(item.label);
    if (item.count) el.append(" ", span("", "", item.count));
  }
  for (const child of item.items ?? []) el.append(barElement(child));
  if (item.id.endsWith("-tab")) el.dataset.tab = item.id.slice(0, -4);
  return el;
}

function fill(host: Element | null, items: BarItem[]) {
  if (!host) throw new Error("chrome: missing bar host");
  host.append(...items.map(barElement));
}

/** Builds every bar into its host in index.html. */
export function renderChrome(doc: Document = document) {
  fill(doc.querySelector("#titlebar"), LAYOUT.toolbar);
  fill(doc.querySelector("#source-pane .pane-head"), LAYOUT.sourceBar);
  const pdfBar = doc.querySelector("#pdf-pane .pane-head");
  fill(pdfBar, LAYOUT.pdfBar);
  const tools = doc.createElement("span");
  tools.id = "pdf-tools";
  tools.className = "pdf-tools";
  fill(tools, LAYOUT.pdfTools);
  pdfBar!.append(tools);
  fill(doc.querySelector("#drawer .drawer-tabs"), LAYOUT.drawer);
  fill(doc.querySelector("#status"), LAYOUT.statusBar);
}
