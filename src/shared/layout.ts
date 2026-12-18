// Where every command and control sits in the app's chrome: the menu bar, the window's
// toolbar, the pane bars, the outline/files sidebar, the drawer and the status bar. The
// Electron app builds its menu and renders these bars from this file, and the native macOS
// app reads the same layout from docs/layout.json (written by `npm run layout`), so the two
// can't drift. Commands are named by id from commands.ts; a control's keys and its menu title
// come from there. The Claude chat pane is left out on purpose: the native app gives it its
// own feel. See docs/layout.md.

import { accelLabel, byId, COMMANDS, GROUPS, JUMP_KEYS, keysOf, shortLabel, WITH_SELECTION, type CommandDef } from "./commands.js";
import { EFFORTS, MODELS } from "./models.js";

/** Standard items both apps already know: Electron roles and their AppKit actions (docs/layout.md). */
export type Role =
  | "about" | "services" | "hide" | "hideOthers" | "unhide" | "quit"
  | "cut" | "copy" | "paste" | "selectAll"
  | "togglefullscreen" | "windowMenu";

/**
 * One menu item: a command id, "-" for a separator, a standard role, or an item the app
 * makes itself: "new-window", "close-window", "update" (Check for Updates… / Restart to
 * Update, which changes with the update state), "reload" and "devtools" (Electron only), "sign-in" (native only).
 */
export type MenuEntry = string | { role: Role } | { special: "new-window" | "close-window" | "update" | "reload" | "devtools" | "sign-in" };

export interface Menu {
  /** "App" is the menu named after the app. */
  title: "App" | "File" | "Edit" | "View" | "Go" | "Window";
  items: MenuEntry[];
}

/**
 * A control in a bar. Its id is the element id in the Electron app and the item identifier
 * in the native app. Kinds: a button (runs its command, or the pane action named by its
 * id), the document title button, a status text, a tab strip the app fills, and a flexible
 * space that may hold more items.
 */
export interface BarItem {
  id: string;
  kind: "button" | "title" | "status" | "tabs" | "flex";
  /** The command it runs; its keys go in the tooltip. */
  command?: string;
  /** Text on the control (status and buttons the app relabels set it at run time). */
  label?: string;
  /** Tooltip, before the keys. Defaults to the command's menu title or label. */
  tip?: string;
  /** A key that only works in that pane, for the tooltip: "-", "a". */
  key?: string;
  /** SF Symbol for the native toolbar. */
  symbol?: string;
  /** Shown only when the app turns it on. */
  hidden?: boolean;
  /** A status dot before the text (build state, Claude working). */
  dot?: boolean;
  /** A count the app fills in, after the label (problems, comments). */
  count?: string;
  /** Electron CSS classes. */
  class?: string;
  /** For flex: what it holds, laid out inside it. */
  items?: BarItem[];
}

export interface Layout {
  menus: Menu[];
  /** The window toolbar (Electron: the title bar; native: a unified NSToolbar). */
  toolbar: BarItem[];
  /** The bar over the source editor. */
  sourceBar: BarItem[];
  /** The bar over the PDF preview; tools hide while the build log shows. */
  pdfBar: BarItem[];
  pdfTools: BarItem[];
  /** The outline/files sidebar (␣o): its tabs, and the buttons under the file list. */
  sidebar: { tabs: BarItem[]; filesFooter: BarItem[] };
  /** The drawer under the panes. */
  drawer: BarItem[];
  /** The status bar along the bottom. */
  statusBar: BarItem[];
}

export const LAYOUT: Layout = {
  menus: [
    { title: "App", items: [{ role: "about" }, { special: "update" }, "-", "settings", { special: "sign-in" }, "-", { role: "services" }, "-", { role: "hide" }, { role: "hideOthers" }, { role: "unhide" }, "-", { role: "quit" }] },
    {
      title: "File",
      items: [
        { special: "new-window" }, "-",
        "home", "documents", "new-document", "new-snippets", "classes", "new-from-folder", "rename-document", "-",
        "export-pdf", "print", "export-zip", "export-folder", "-",
        "close", "-",
        "save-build", "pull", "find", "add-files", "new-file", "new-folder", "move-file", "delete-file", "attach", "new-class", "-",
        { special: "close-window" },
      ],
    },
    { title: "Edit", items: [{ role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" }, "-", "spell"] },
    {
      title: "View",
      items: [
        "claude", "comments", "sidebar", "latch", "log", "follow-claude", "history", "problems", "outline", "file-mode", "-",
        "theme", "-",
        { special: "reload" }, { special: "devtools" }, { role: "togglefullscreen" },
      ],
    },
    {
      title: "Go",
      items: [
        "focus-editor", "focus-pdf", "focus-chat", "normal-mode",
        "forward-sync", "pdf-back", "pdf-forward", "claude-page", "-",
        "next-problem", "prev-problem", "-",
        "files", "palette-commands", "palette-outline", "palette-ex",
      ],
    },
    { title: "Window", items: [{ role: "windowMenu" }] },
  ],

  toolbar: [
    { id: "brand-btn", kind: "button", command: "home", label: "TeX dojo", symbol: "house", class: "brand" },
    { id: "doc-btn", kind: "title", command: "documents", label: "No document", tip: "Documents", symbol: "doc.text", class: "title-doc" },
    { id: "class-badge", kind: "status", tip: "A document class: edit the .cls, try it on specimens in the preview", hidden: true, class: "class-badge mono" },
    { id: "commit", kind: "status", hidden: true, class: "chip mono" },
    { id: "class-chips", kind: "status", class: "class-chips" },
    { id: "dirty", kind: "status", label: "edited", hidden: true, class: "dirty" },
    { id: "toolbar-space", kind: "flex", class: "grow drag" },
    { id: "build-status", kind: "status", label: "Not built", dot: true, symbol: "circle.fill", class: "build-status" },
    { id: "theme-btn", kind: "button", command: "theme", label: "Dark", tip: "Theme", symbol: "circle.lefthalf.filled", class: "btn" },
    { id: "comments-btn", kind: "button", command: "comments", label: "Comments", tip: "Comments", symbol: "text.bubble", class: "btn" },
    { id: "claude-btn", kind: "button", command: "claude", label: "Claude", tip: "Claude", dot: true, symbol: "sparkles", class: "btn" },
  ],

  sourceBar: [
    { id: "file-tabs", kind: "tabs", tip: "Open files", class: "file-tabs" },
    { id: "source-space", kind: "flex", class: "grow" },
  ],

  pdfBar: [
    { id: "preview-tabs", kind: "tabs", tip: "Preview", class: "file-tabs" },
    { id: "pdf-info", kind: "status", class: "muted" },
    { id: "agent-pill", kind: "status", hidden: true, class: "agent-pill" },
    { id: "pdf-space", kind: "flex", class: "grow" },
  ],
  pdfTools: [
    { id: "zoom-out", kind: "button", label: "−", tip: "Zoom out", key: "-", symbol: "minus.magnifyingglass", class: "btn small" },
    { id: "zoom-fit", kind: "button", label: "Fit", tip: "Fit width", key: "0", symbol: "arrow.left.and.right", class: "btn small" },
    { id: "zoom-in", kind: "button", label: "+", tip: "Zoom in", key: "+", symbol: "plus.magnifyingglass", class: "btn small" },
    { id: "latch-btn", kind: "button", command: "latch", label: "Latched to source", tip: "Scroll latching", symbol: "link", class: "btn small" },
    { id: "export-pdf-btn", kind: "button", command: "export-pdf", label: "Export PDF", tip: "Export the PDF", symbol: "square.and.arrow.up", class: "btn small" },
    { id: "build-btn", kind: "button", command: "save-build", label: "Build", symbol: "hammer", class: "btn small" },
  ],

  sidebar: {
    tabs: [
      { id: "outline-tab", kind: "button", command: "outline", label: "Outline", symbol: "list.bullet.indent", class: "ol-tab" },
      { id: "files-tab", kind: "button", label: "Files", symbol: "folder", class: "ol-tab" },
    ],
    filesFooter: [
      { id: "add-files", kind: "button", command: "add-files", label: "Add files…", tip: "Add files to the document, or drop them on the window", key: "a", symbol: "doc.badge.plus", class: "btn small" },
      { id: "attach-folder", kind: "button", command: "attach", label: "Attach folder…", tip: "Attach a local folder read-only, at /volumes/<name>", key: "v", symbol: "externaldrive.badge.plus", class: "btn small" },
    ],
  },

  drawer: [
    { id: "problems-tab", kind: "button", command: "problems", label: "Problems", count: "problem-count", symbol: "exclamationmark.triangle", class: "tab" },
    { id: "history-tab", kind: "button", command: "history", label: "History", symbol: "clock.arrow.circlepath", class: "tab" },
    { id: "review-tab", kind: "button", label: "Review", hidden: true, symbol: "checkmark.circle", class: "tab" },
    { id: "drawer-hint", kind: "status", class: "muted drawer-hint" },
  ],

  statusBar: [
    { id: "mode", kind: "status", label: "NORMAL", class: "mode" },
    { id: "status-file", kind: "status", class: "mono" },
    { id: "status-pos", kind: "status", class: "mono muted" },
    { id: "showcmd", kind: "status", class: "mono muted" },
    {
      id: "status-space", kind: "flex", class: "status-flex",
      items: [
        { id: "cmdline", kind: "status", class: "mono cmdline" },
        { id: "message", kind: "status", class: "mono" },
      ],
    },
    { id: "status-latch", kind: "status", class: "mono muted" },
  ],
};

/** The command a menu entry or bar item runs, if any. */
export function commandOf(e: MenuEntry | BarItem): CommandDef | undefined {
  const id = typeof e === "string" ? e : "command" in e ? e.command : undefined;
  return id && id !== "-" ? byId.get(id) : undefined;
}

/** A command's ␣ key and ⌘ key, as a tooltip shows them: "␣ w, ⌘⇧H". */
export function keyHint(c: CommandDef | undefined, key?: string): string {
  const out: string[] = [];
  if (key) out.push(key);
  if (c?.leader) out.push(`␣ ${c.leader}`);
  if (c?.accel) out.push(accelLabel(c.accel));
  return out.join(", ");
}

/** A bar item's tooltip: its tip (or its command's name) and its keys. */
export function tooltip(item: BarItem): string {
  const c = commandOf(item);
  const base = item.tip ?? c?.title?.replace(/…$/, "") ?? c?.label ?? (item.kind === "button" ? item.label : undefined) ?? "";
  const keys = keyHint(c, item.key);
  return keys ? `${base} (${keys})` : base;
}

/** Every bar item, flex contents included. */
export function allBarItems(l: Layout = LAYOUT): BarItem[] {
  const flat = (xs: BarItem[]): BarItem[] => xs.flatMap((x) => [x, ...flat(x.items ?? [])]);
  return flat([...l.toolbar, ...l.sourceBar, ...l.pdfBar, ...l.pdfTools, ...l.sidebar.tabs, ...l.sidebar.filesFooter, ...l.drawer, ...l.statusBar]);
}

/** The layout with every command resolved (title, keys), for the native app: docs/layout.json. */
export function layoutJson(): string {
  const used = new Set<string>();
  for (const m of LAYOUT.menus) for (const e of m.items) if (typeof e === "string" && e !== "-") used.add(e);
  for (const i of allBarItems()) if (i.command) used.add(i.command);
  const commands = Object.fromEntries(
    [...used].sort().map((id) => {
      const c = byId.get(id)!;
      return [id, { title: c.title ?? c.label, label: c.label, leader: c.leader ?? null, key: c.accel ? accelLabel(c.accel) : null, accel: c.accel ?? null }];
    }),
  );
  const tips = Object.fromEntries(allBarItems().map((i) => [i.id, tooltip(i)]));
  return JSON.stringify({ commands, tooltips: tips, ...LAYOUT, leader: leaderTable(), palette: paletteTable(), chat: { models: MODELS, efforts: EFFORTS } }, null, 2) + "\n";
}

/** Every command, in table order, as the native command palette lists them. */
function paletteTable() {
  return COMMANDS.filter((c) => !c.hidden).map((c) => ({
    id: c.id,
    label: c.label,
    short: shortLabel(c),
    group: c.group,
    ex: (c.ex ?? []).map((n) => `:${n}`),
    args: c.args ?? null,
    keys: keysOf(c).map((k) => k.replace(/`/g, "")),
  }));
}

/** Every ␣ key with its overlay label, in table order: the native overlay and its panes' keys. */
function leaderTable() {
  const keys = COMMANDS.filter((c) => c.leader && !c.hidden).map((c) => ({
    id: c.id,
    key: c.leader,
    label: shortLabel(c),
    group: c.group,
    panes: c.panes ?? null,
    selection: !!c.visual || WITH_SELECTION.has(c.id),
  }));
  return { groups: GROUPS, keys, jumps: JUMP_KEYS.map(([key, label]) => ({ key, label })) };
}
