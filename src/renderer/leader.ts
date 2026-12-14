// The leader overlay: press ␣ and wait, and a panel near the bottom of the window lists every
// key that can follow, grouped, with a short label. Typing more narrows it (␣␣ shows the jump
// keys); finishing a command or Esc closes it. It reads the command table, so a command added
// there shows here too. Only what works in the pane with focus is listed.

import { COMMANDS, type CommandDef, type Group, type Pane } from "../shared/commands.js";

export interface LeaderEntry {
  key: string;
  label: string;
  group: string;
}

/** The jump keys after ␣␣ (easymotion), in the order the plugin defines them. */
export const JUMP_KEYS: [string, string][] = [
  ["w", "word forward"],
  ["b", "word back"],
  ["e", "word end"],
  ["ge", "word end back"],
  ["W", "WORD forward"],
  ["B", "WORD back"],
  ["E", "WORD end"],
  ["gE", "WORD end back"],
  ["j", "line down"],
  ["k", "line up"],
  ["f", "char forward"],
  ["F", "char back"],
  ["t", "till char"],
  ["T", "till char back"],
  ["s", "char anywhere"],
  ["n", "search match"],
  ["N", "search match back"],
];

const GROUPS: Group[] = ["Panes", "Build", "Claude", "Files", "Comments", "Problems", "Documents", "Snippets", "Classes", "View"];

/** Commands that take a visual selection along, so ␣ in visual mode lists them. */
const WITH_SELECTION = new Set(["claude", "new-chat"]);

/** A command's name in a few words, for the overlay. */
export function shortLabel(c: CommandDef): string {
  if (c.short) return c.short;
  const base = c.title ?? c.label;
  return base.replace(/…$/, "").split(/ \(|: |, /)[0];
}

/** What can follow ␣ + `prefix` in `pane`. `prefix` is what was typed after the first ␣. */
export function leaderEntries(prefix: string, pane: Pane, visual = false): LeaderEntry[] {
  if (prefix === " ") return pane === "source" ? JUMP_KEYS.map(([key, label]) => ({ key: "␣" + key, label, group: "Jump" })) : [];
  if (prefix.startsWith(" ") && pane === "source") {
    const rest = prefix.slice(1);
    return JUMP_KEYS.filter(([k]) => k.startsWith(rest) && k !== rest).map(([key, label]) => ({ key: key.slice(rest.length), label, group: "Jump" }));
  }
  if (prefix) return [];
  const out: LeaderEntry[] = [];
  for (const g of GROUPS)
    for (const c of COMMANDS) {
      if (c.group !== g || !c.leader || c.hidden) continue;
      if (c.panes && !c.panes.includes(pane)) continue;
      if (visual && !c.visual && !WITH_SELECTION.has(c.id)) continue;
      out.push({ key: c.leader, label: shortLabel(c), group: g });
    }
  if (pane === "source" && !visual) out.push({ key: "␣", label: "Jump (easymotion)…", group: "Jump" });
  return out;
}

const h = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string) => {
  const el = document.createElement(tag);
  el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
};

export class LeaderOverlay {
  readonly el: HTMLDivElement;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** The state shown (or waiting to be): prefix, pane, visual. */
  private key = "";
  /** Milliseconds to wait after ␣; 0 never shows it. */
  delay = 1000;

  constructor(parent: HTMLElement) {
    this.el = h("div", "leader-overlay") as HTMLDivElement;
    this.el.hidden = true;
    this.el.setAttribute("role", "status");
    this.el.setAttribute("aria-live", "polite");
    parent.appendChild(this.el);
  }

  get open() {
    return !this.el.hidden;
  }

  /**
   * Called on every key: `prefix` is what follows a pending ␣ (null when no ␣ is pending).
   * The panel appears after the delay and follows the prefix while it is up.
   */
  update(prefix: string | null, pane: Pane, visual = false) {
    if (prefix === null || !this.delay) return this.hide();
    const key = `${prefix}\u0000${pane}\u0000${visual}`;
    if (key === this.key) return;
    this.key = key;
    if (this.open) return this.render(prefix, pane, visual);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.render(prefix, pane, visual), this.delay);
  }

  hide() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.key = "";
    this.el.hidden = true;
  }

  private render(prefix: string, pane: Pane, visual: boolean) {
    const entries = leaderEntries(prefix, pane, visual);
    if (!entries.length) return this.hide();
    const groups = new Map<string, LeaderEntry[]>();
    for (const e of entries) (groups.get(e.group) ?? groups.set(e.group, []).get(e.group)!).push(e);
    const head = h("div", "lo-head");
    head.append(h("span", "lo-prefix mono", "␣" + prefix.replace(/ /g, "␣")), h("span", "lo-where muted", { source: "Editor", pdf: "PDF", agent: "Sidebar", empty: "Document" }[pane] + (visual ? " · selection" : "")), h("span", "grow"), h("span", "muted", "esc closes"));
    const cols = h("div", "lo-cols");
    for (const [g, list] of groups) {
      const col = h("div", "lo-group");
      col.append(h("div", "lo-title", g));
      for (const e of list) {
        const row = h("div", "lo-row");
        row.append(h("span", "lo-key mono", e.key), h("span", "lo-label", e.label));
        col.append(row);
      }
      cols.append(col);
    }
    this.el.replaceChildren(head, cols);
    this.el.hidden = false;
  }
}
