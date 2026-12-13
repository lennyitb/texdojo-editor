// The chat box: the same vim engine as the source pane, in a small editor. It opens in insert
// mode; Enter sends, Shift+Enter adds a line, Esc gives normal mode and a second Esc goes back
// to the source. ⌘. (or ⌃C while Claude works) interrupts; Escape never does. The arrow keys
// move by screen line, as in any text box, since a message is usually one long wrapped line.

import { SourceEditor } from "./editor.js";

export interface ChatBoxHost {
  send(text: string): void;
  /** Esc in normal mode. */
  leave(): void;
  /** ⌃C: returns true when it interrupted Claude (else vim gets the key). */
  interrupt(): boolean;
  onState(): void;
  message(text: string, kind: "info" | "error"): void;
  clipboardRead(): string;
  clipboardWrite(text: string): void;
  /** App ex commands (:w, :Theme…), as in the source editor. */
  exCommand?(cmd: string, args: string, bang: boolean): boolean;
}

export class ChatBox {
  readonly editor: SourceEditor;
  private hint: HTMLElement;
  private _disabled = false;

  constructor(
    private host: HTMLElement,
    private cb: ChatBoxHost,
    vimrc = "",
  ) {
    host.classList.add("chat-box");
    this.hint = document.createElement("div");
    this.hint.className = "chat-box-hint";
    host.append(this.hint);
    this.editor = new SourceEditor(
      host,
      {
        exCommand: (cmd, args, bang) => cb.exCommand?.(cmd, args, bang) ?? false,
        message: (t, k) => cb.message(t, k),
        onState: () => cb.onState(),
        onChange: () => this.showHint(),
        onCursor: () => {},
        clipboardRead: () => cb.clipboardRead(),
        clipboardWrite: (t) => cb.clipboardWrite(t),
      },
      vimrc,
    );
    this.screenLineArrows();
    // ahead of the editor's own key handling
    host.addEventListener("keydown", (e) => this.onKey(e), true);
    // a click in the box means typing: back to insert mode (vim keys stay one Esc away)
    host.addEventListener("mouseup", () => {
      if (!this._disabled && this.vim.mode === "normal" && !this.vim.cmdline) this.vim.feed(this.text ? "a" : "i");
    });
    this.editor.view.contentDOM.addEventListener("focus", () => {
      if (this.vim.mode === "normal" && !this.text.trim()) this.vim.feed("i");
      cb.onState();
    });
    this.showHint();
  }

  get vim() {
    return this.editor.vim;
  }
  get text() {
    return this.editor.text;
  }
  get mode() {
    return this.vim.mode;
  }

  set placeholder(t: string) {
    this.hint.textContent = t;
  }
  set disabled(d: boolean) {
    this._disabled = d;
    this.host.classList.toggle("disabled", d);
  }
  get disabled() {
    return this._disabled;
  }

  /** Sends what is in the box (Enter, or the Send button) and empties it. */
  submit() {
    const t = this.text.trim();
    if (!t || this._disabled) return;
    this.cb.send(t);
    this.clear();
  }

  focus() {
    if (this._disabled) return false;
    this.editor.focus();
    return true;
  }

  clear() {
    this.editor.setText("");
    this.vim.feed("i");
    this.showHint();
  }

  /** ↑/↓ by screen line in every mode; in insert mode the top and bottom lines go to the ends
   * of the message. Mappings from the user's vimrc win. */
  private screenLineArrows() {
    const v = this.vim;
    for (const [key, g] of [
      ["<Up>", "g<Up>"],
      ["<Down>", "g<Down>"],
    ]) {
      if (!v.maps.n.has(key)) v.map("n", key, g, true);
      if (!v.maps.v.has(key)) v.map("v", key, g, true);
    }
    const move = (dir: 1 | -1) => (e: typeof v) => {
      const next = e.host.moveDisplayLine?.(e.cursor, dir);
      if (next) e.cursor = next;
      else if (dir < 0) e.cursor = { line: 0, ch: 0 };
      else {
        const last = e.doc.lines - 1;
        e.cursor = { line: last, ch: e.doc.len(last) };
      }
      // a fresh insert from here, as vim does after a cursor key
      const st = e.insertState;
      if (st) {
        st.start = { ...e.cursor };
        st.count = 1;
      }
    };
    v.insertKeys.set("<Up>", move(-1));
    v.insertKeys.set("<Down>", move(1));
  }

  private showHint() {
    this.hint.hidden = !!this.text;
  }

  private onKey(e: KeyboardEvent) {
    if (e.isComposing) return;
    const stop = () => {
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    if (this._disabled) return stop();
    const editing = !this.vim.cmdline && (this.vim.mode === "insert" || this.vim.mode === "normal");
    if (e.key === "Enter" && !e.metaKey && !e.ctrlKey && !e.altKey && editing) {
      stop();
      if (e.shiftKey) {
        if (this.vim.mode === "normal") this.vim.feed("o");
        else this.vim.feed("<CR>");
        return;
      }
      this.submit();
      return;
    }
    if (e.key === "Escape" && this.vim.mode === "normal" && !this.vim.cmdline && !this.vim.showcmd) {
      stop();
      this.cb.leave();
      return;
    }
    if (e.ctrlKey && !e.metaKey && e.key === "c" && this.cb.interrupt()) stop();
  }
}
