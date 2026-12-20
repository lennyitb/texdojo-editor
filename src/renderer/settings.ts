// The settings view (⌘, or ␣,): full window, like the welcome screen. j/k move between
// settings, h/l (or ←/→) change a choice, Enter edits a text setting, Esc goes back.

import type { Prefs, ThemePref, UpdateState } from "../shared/types.js";

export interface SettingsHost {
  prefs(): Prefs;
  set(p: Partial<Prefs>): Promise<void>;
  close(): void;
  update(): UpdateState;
  hasUpdateToken(): boolean;
  setUpdateToken(token: string): Promise<void>;
  checkForUpdates(): void;
  installUpdate(): void;
}

/** Where to make the read-only token, prefilled as far as GitHub's form allows. */
export const TOKEN_URL =
  "https://github.com/settings/personal-access-tokens/new?name=TeX%20dojo%20updates&description=Lets%20the%20TeX%20dojo%20editor%20download%20its%20releases&target_name=lennyitb&expires_in=none&contents=read";

/** One line on where updates stand. */
export function updateLine(u: UpdateState): string {
  switch (u.phase) {
    case "disabled":
      return u.message ?? "Updates only run in the packaged app.";
    case "no-token":
      return `Version ${u.current}. Paste a GitHub token below to turn on updates.`;
    case "idle":
      return `Version ${u.current}. Not checked yet.`;
    case "checking":
      return `Version ${u.current}. Checking…`;
    case "none":
      return `Version ${u.current} is the latest.${u.checkedAt ? ` Checked ${new Date(u.checkedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.` : ""}`;
    case "downloading":
      return `Downloading ${u.version ?? "an update"}${u.percent ? ` (${u.percent}%)` : ""}…`;
    case "ready":
      return `Version ${u.version} is downloaded. It installs when you quit, or restart now.`;
    case "error":
      return `Version ${u.current}. ${u.message ?? "The update check failed."}`;
  }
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
  key: "vimrc" | "labelKeys";
  /** One line (an input) rather than a box. */
  line?: boolean;
  placeholder?: string;
  /** Cleans what was typed before saving; null rejects it. */
  clean?: (v: string) => string | null;
  label: string;
  help: string;
}
interface Updates {
  kind: "updates";
  label: string;
  help: string;
}
type Setting = { section: string } & (Choice<ThemePref> | Choice<boolean> | Choice<number> | Choice<Prefs["updateChannel"]> | Text | Updates);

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
    kind: "choice",
    key: "autosave",
    label: "Autosave",
    help: "Saves a second after you pause (two while typing, at least every 15 s), and at once when you leave the text, switch files, send Claude a message or build. Saves fold into one rolling commit. :set noautosave turns it off for one document; :w still saves and builds.",
    options: [
      { value: true, label: "On" },
      { value: false, label: "Off" },
    ],
  },
  {
    section: "Editor",
    kind: "choice",
    key: "leaderDelay",
    label: "Key overlay",
    help: "Press ␣ and wait: a panel lists every key that can follow, for the pane you are in. Type the keys quickly and it never shows.",
    options: [
      { value: 300, label: "0.3 s" },
      { value: 600, label: "0.6 s" },
      { value: 1000, label: "1 s" },
      { value: 1500, label: "1.5 s" },
      { value: 2000, label: "2 s" },
      { value: 0, label: "Never" },
    ],
  },
  {
    section: "Editor",
    kind: "choice",
    key: "displayJk",
    label: "j, k and the arrow keys",
    help: "Screen lines: j, k and the up and down arrows move by the lines you see when a long line wraps, and gj and gk move by lines of the file. A count (5j) or an operator (dj) still moves by file lines. File lines: as in vim.",
    options: [
      { value: true, label: "Screen lines" },
      { value: false, label: "File lines" },
    ],
  },
  {
    section: "Editor",
    kind: "choice",
    key: "scrolloff",
    label: "Scroll margin",
    help: "Like vim's scrolloff: the cursor stays this many screen lines away from the top and bottom of the editor, when it moves and when the text scrolls under it (the wheel, or the PDF while latched).",
    options: [
      { value: 0, label: "None" },
      { value: 3, label: "3 lines" },
      { value: 5, label: "5 lines" },
      { value: 7, label: "7 lines" },
      { value: 10, label: "10 lines" },
      { value: 15, label: "15 lines" },
    ],
  },
  {
    section: "Editor",
    kind: "choice",
    key: "spellComments",
    label: "Check comments",
    help: "Spelling is checked in the text a reader sees. On: the words of % comments get red underlines too.",
    options: [
      { value: false, label: "Off" },
      { value: true, label: "On" },
    ],
  },
  {
    section: "Editor",
    kind: "text",
    key: "vimrc",
    label: "vimrc",
    help: "Ex commands run in every editor and the chat box, one per line (map, noremap, set…). Lines starting with \" are comments. Applies to documents opened after this.",
    placeholder: '" e.g.\nnnoremap Y y$\ninoremap jk <Esc>',
  },
  {
    section: "Editor",
    kind: "text",
    key: "labelKeys",
    line: true,
    label: "Jump label letters",
    help: "The letters easymotion (␣␣w, ␣␣f…) labels targets with, best first: the nearest targets get the first letters, and two-letter labels start from the end of the list. Each letter once; at least two.",
    placeholder: "aoeuidhtnspyfgcrlqjkxbmwvz",
    clean: (v) => {
      const keys = [...new Set([...v.replace(/\s+/g, "")])].join("");
      return keys.length >= 2 ? keys : null;
    },
  },
  {
    section: "Updates",
    kind: "updates",
    label: "Auto updates",
    help: "Checks on launch and every 4 hours, downloads in the background and installs when you quit. :Update checks now. The releases are private, so this needs a GitHub token that can only read this repository's contents; it is stored with the system keychain.",
  },
  {
    section: "Updates",
    kind: "choice",
    key: "updateChannel",
    label: "Release channel",
    help: "Stable installs full releases only. Test also installs test builds (prereleases such as 0.3.0-beta.1) and still moves on to a stable release when it is newer. Going back to stable keeps the test build until a newer full release comes out.",
    options: [
      { value: "stable", label: "Stable" },
      { value: "test", label: "Test" },
    ],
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
  private editing: HTMLTextAreaElement | HTMLInputElement | null = null;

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
      } else if (s.kind === "updates") {
        row.append(this.updatesControl(i));
      } else {
        const ta = (s.line
          ? h("input", { class: "setting-line mono", spellcheck: "false", placeholder: s.placeholder })
          : h("textarea", { class: "setting-text mono", spellcheck: "false", rows: "8", placeholder: s.placeholder })) as HTMLTextAreaElement;
        ta.dataset.key = s.key;
        ta.value = prefs[s.key];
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

  /** Status line, token box and buttons for the Updates setting. */
  private updatesControl(i: number): HTMLElement {
    const u = this.host.update();
    const box = h("div", { class: "update-setting" });
    box.append(h("div", { class: "update-line" + (u.phase === "error" ? " error" : ""), text: updateLine(u) }));
    const has = this.host.hasUpdateToken();
    const input = h("input", { class: "setting-input mono", type: "password", spellcheck: "false", autocomplete: "off", placeholder: has ? "Saved · paste a new token to replace it" : "github_pat_…" }) as HTMLInputElement;
    const save = async () => {
      const t = input.value.trim();
      if (!t) return;
      input.value = "";
      await this.host.setUpdateToken(t);
      this.render();
    };
    input.addEventListener("focus", () => {
      this.sel = i;
      this.editing = input;
      this.markSel();
    });
    input.addEventListener("blur", () => {
      if (this.editing === input) this.editing = null;
    });
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        save();
      }
    });
    const busy = u.phase === "checking" || u.phase === "downloading";
    const buttons = h(
      "div",
      { class: "row" },
      input,
      h("button", { class: "btn small", text: "Save token", onclick: () => save() }),
      u.phase === "ready"
        ? h("button", { class: "btn small primary", text: "Restart to update", onclick: () => this.host.installUpdate() })
        : h("button", { class: "btn small", text: "Check now", disabled: busy || u.phase === "disabled" || !has, onclick: () => this.host.checkForUpdates() }),
      has ? h("button", { class: "btn small danger", text: "Forget token", onclick: async () => (await this.host.setUpdateToken(""), this.render()) }) : null,
    );
    box.append(buttons);
    box.append(
      h(
        "div",
        { class: "setting-help muted" },
        "Make the token at ",
        h("a", { href: TOKEN_URL, target: "_blank", text: "github.com › Fine-grained tokens" }),
        ": Resource owner lennyitb, Only select repositories › texdojo-editor, Permissions › Contents: Read-only, nothing else.",
      ),
    );
    return box;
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
    if (s.kind !== "choice") return;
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

  private commitText(ta: HTMLTextAreaElement | HTMLInputElement) {
    if (this.editing === ta) this.editing = null;
    const s = SETTINGS.find((x) => x.kind === "text" && x.key === ta.dataset.key) as Text | undefined;
    if (!s) return;
    const v = s.clean ? s.clean(ta.value) : ta.value;
    if (v === null) {
      ta.value = this.host.prefs()[s.key];
      return;
    }
    ta.value = v;
    if (v !== this.host.prefs()[s.key]) this.host.set({ [s.key]: v });
  }

  private onKey(e: KeyboardEvent) {
    if (e.metaKey) return;
    if (this.editing) {
      if (e.key === "Escape" || (e.key === "Enter" && this.editing instanceof HTMLInputElement)) {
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
      const ta = this.el.querySelectorAll(".setting")[this.sel]?.querySelector<HTMLElement>("textarea, input");
      if (ta) ta.focus();
      else this.step(1);
    } else if (k === "g") this.select(0);
    else if (k === "G") this.select(SETTINGS.length - 1);
    else return;
    e.preventDefault();
  }
}
