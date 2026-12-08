// The settings view (⌘, or ␣,): full window, like the welcome screen. j/k move between
// settings, h/l (or ←/→) change a choice, Enter edits a text setting, Esc goes back.

import type { Prefs, ThemePref } from "../shared/types.js";

export interface SettingsHost {
  prefs(): Prefs;
  set(p: Partial<Prefs>): Promise<void>;
  close(): void;
}

interface Choice<T> {
  kind: "choice";
  key: keyof Prefs;
  label: string;
  help: string;
  options: { value: T; label: string }[];
}
interface Text {
  kind: "text";
  key: "vimrc";
  label: string;
  help: string;
}
type Setting = { section: string } & (Choice<ThemePref> | Choice<boolean> | Text);

const SETTINGS: Setting[] = [
  {
    section: "Appearance",
    kind: "choice",
    key: "theme",
    label: "Theme",
    help: "Light is the paper theme, dark the terminal one. Match system follows macOS. ␣t flips between light and dark.",
    options: [
      { value: "light", label: "Light" },
      { value: "dark", label: "Dark" },
      { value: "system", label: "Match system" },
    ],
  },
  {
    section: "PDF",
    kind: "choice",
    key: "latch",
    label: "Scroll latching",
    help: "The PDF follows the source as you scroll. ␣L switches it for now; this is where it starts.",
    options: [
      { value: true, label: "On" },
      { value: false, label: "Off" },
    ],
  },
  {
    section: "Editor",
    kind: "text",
    key: "vimrc",
    label: "vimrc",
    help: "Ex commands run in every editor and the chat box, one per line (map, noremap, set…). Lines starting with \" are comments. Applies to documents opened after this.",
  },
];

const h = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...kids: (Node | string | null | undefined | false)[]) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    else if (k === "class") el.className = String(v);
    else if (k === "text") el.textContent = String(v);
    else el.setAttribute(k, String(v));
  }
  for (const c of kids) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
};

export class SettingsView {
  readonly el: HTMLElement;
  visible = false;
  private sel = 0;
  private editing: HTMLTextAreaElement | null = null;

  constructor(
    parent: HTMLElement,
    private host: SettingsHost,
  ) {
    this.el = h("section", { id: "settings", hidden: true, tabindex: "-1" });
    parent.appendChild(this.el);
    this.el.addEventListener("keydown", (e) => this.onKey(e));
  }

  show() {
    this.visible = true;
    this.el.hidden = false;
    this.render();
    this.el.focus();
  }

  hide() {
    if (this.editing) this.commitText(this.editing);
    this.visible = false;
    this.el.hidden = true;
  }

  render() {
    if (!this.visible) return;
    const prefs = this.host.prefs();
    const bar = h(
      "header",
      { class: "home-bar" },
      h("div", { class: "traffic-space" }),
      h("span", { class: "home-brand", text: "Settings" }),
      h("div", { class: "grow drag" }),
      h("button", { class: "btn small", text: "Done  ⎋", onclick: () => this.host.close() }),
    );
    const body = h("div", { class: "settings-body" });
    let section = "";
    SETTINGS.forEach((s, i) => {
      if (s.section !== section) {
        section = s.section;
        body.append(h("div", { class: "section-title", text: section }));
      }
      const row = h("div", { class: "setting" + (i === this.sel ? " sel" : ""), onmousedown: () => this.select(i) });
      row.append(h("div", { class: "setting-label", text: s.label }));
      if (s.kind === "choice") {
        const cur = prefs[s.key];
        const seg = h("div", { class: "seg", role: "radiogroup", "aria-label": s.label });
        for (const o of s.options as { value: unknown; label: string }[])
          seg.append(h("button", { class: "seg-opt" + (o.value === cur ? " on" : ""), role: "radio", "aria-checked": String(o.value === cur), text: o.label, onclick: () => this.choose(i, o.value) }));
        row.append(seg);
      } else {
        const ta = h("textarea", { class: "setting-text mono", spellcheck: "false", rows: "8", placeholder: '" e.g.\nnnoremap j gj\nnnoremap k gk' }) as HTMLTextAreaElement;
        ta.value = prefs.vimrc;
        ta.addEventListener("focus", () => {
          this.sel = i;
          this.editing = ta;
          this.markSel();
        });
        ta.addEventListener("blur", () => this.commitText(ta));
        row.append(ta);
      }
      row.append(h("div", { class: "setting-help muted", text: s.help }));
      body.append(row);
    });
    this.el.replaceChildren(bar, body);
  }

  private select(i: number) {
    this.sel = i;
    this.markSel();
  }

  private markSel() {
    this.el.querySelectorAll(".setting").forEach((r, i) => r.classList.toggle("sel", i === this.sel));
    this.el.querySelectorAll(".setting")[this.sel]?.scrollIntoView({ block: "nearest" });
  }

  private async choose(i: number, value: unknown) {
    const s = SETTINGS[i];
    this.sel = i;
    await this.host.set({ [s.key]: value } as Partial<Prefs>);
    this.render();
    if (!this.editing) this.el.focus();
  }

  private step(dir: 1 | -1) {
    const s = SETTINGS[this.sel];
    if (s.kind !== "choice") return;
    const opts = s.options as { value: unknown }[];
    const at = opts.findIndex((o) => o.value === this.host.prefs()[s.key]);
    const next = opts[(Math.max(0, at) + dir + opts.length) % opts.length];
    this.choose(this.sel, next.value);
  }

  private commitText(ta: HTMLTextAreaElement) {
    if (this.editing === ta) this.editing = null;
    if (ta.value !== this.host.prefs().vimrc) this.host.set({ vimrc: ta.value });
  }

  private onKey(e: KeyboardEvent) {
    if (e.metaKey) return;
    if (this.editing) {
      if (e.key === "Escape") {
        e.preventDefault();
        this.editing.blur();
        this.el.focus();
      }
      return;
    }
    const k = e.key;
    if (k === "Escape" || k === "q") this.host.close();
    else if (k === "j" || k === "ArrowDown") this.select(Math.min(SETTINGS.length - 1, this.sel + 1));
    else if (k === "k" || k === "ArrowUp") this.select(Math.max(0, this.sel - 1));
    else if (k === "l" || k === "ArrowRight" || k === " ") this.step(1);
    else if (k === "h" || k === "ArrowLeft") this.step(-1);
    else if (k === "Enter" || k === "i") {
      const ta = this.el.querySelectorAll(".setting")[this.sel]?.querySelector("textarea");
      if (ta) ta.focus();
      else this.step(1);
    } else if (k === "g") this.select(0);
    else if (k === "G") this.select(SETTINGS.length - 1);
    else return;
    e.preventDefault();
  }
}
