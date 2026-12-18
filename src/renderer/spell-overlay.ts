// Spell mode's panel in the Electron app: over the PDF preview, the word, its fixes by number,
// Claude's pick and the keys. (The native app draws the same SpellView with SwiftUI.)

import type { SpellView } from "./spell.js";

const h = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string) => {
  const el = document.createElement(tag);
  el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
};

export class SpellOverlay {
  readonly el: HTMLDivElement;

  /** `over`: the element the panel covers (the preview pane); the window when it's hidden. */
  constructor(
    parent: HTMLElement,
    private over: () => HTMLElement | null,
  ) {
    this.el = h("div", "spell-overlay") as HTMLDivElement;
    this.el.hidden = true;
    this.el.setAttribute("role", "status");
    this.el.setAttribute("aria-live", "polite");
    parent.appendChild(this.el);
    window.addEventListener("resize", () => this.place());
  }

  private place() {
    if (this.el.hidden) return;
    const o = this.over();
    const r = o && o.offsetWidth > 120 ? o.getBoundingClientRect() : null;
    const s = this.el.style;
    if (r) {
      s.left = `${r.left + 14}px`;
      s.width = `${Math.max(220, r.width - 28)}px`;
      s.top = `${r.top + 14}px`;
      s.right = "auto";
    } else {
      s.left = s.top = "auto";
      s.right = "18px";
      s.width = "300px";
    }
  }

  show(v: SpellView | null) {
    this.el.hidden = !v;
    if (!v) return;
    const el = this.el;
    el.replaceChildren();
    const head = h("div", "so-head");
    head.append(h("span", "so-title", "Spelling"), h("span", "so-count", `${v.index} of ${v.count}`), h("span", "so-file", v.file));
    const word = h("div", "so-word", v.word);
    const why = h("div", "so-why", v.kind === "british" ? `British spelling: American is “${v.british ?? v.suggestions[0] ?? "?"}”` : "Not in the dictionary");
    el.append(head, word, why);

    const list = h("div", "so-list");
    if (!v.suggestions.length) list.append(h("div", "so-none", "No guesses: press c to ask Claude, or e to fix it by hand"));
    v.suggestions.forEach((s, i) => {
      const row = h("div", "so-row");
      row.append(h("span", "so-key", String(i + 1)), h("span", "so-sugg", s));
      list.append(row);
    });
    if (v.claude) {
      const row = h("div", "so-row so-claude");
      if (v.claude.state === "asking") row.append(h("span", "so-key", "…"), h("span", "so-sugg muted", "Asking Claude…"));
      else if (v.claude.word) row.append(h("span", "so-key", "0"), h("span", "so-sugg", `${v.claude.word}`), h("span", "so-note", "Claude"));
      else row.append(h("span", "so-key", "–"), h("span", "so-sugg muted", "Claude has no better word"));
      list.append(row);
    }
    el.append(list);

    const keys = h("div", "so-keys");
    for (const k of v.keys) {
      if (k.key === "1–9") continue;
      const row = h("div", "so-krow");
      row.append(h("span", "so-key", k.key), h("span", "so-klabel", k.label));
      keys.append(row);
    }
    el.append(keys);
    this.place();
  }
}
