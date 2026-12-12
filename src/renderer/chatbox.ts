// The chat box: the same vim engine as the source pane, in a small editor. It opens in insert
// mode; Enter sends, Shift+Enter adds a line, Esc gives normal mode and a second Esc goes back
// to the source. ⌘. (or ⌃C while Claude works) interrupts; Escape never does.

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

  /** Adds text at the end of the box (after a blank line) and leaves you typing after it. */
  append(text: string) {
    if (this.vim.cmdline) this.vim.feed("<Esc>");
    if (this.vim.mode !== "normal") this.vim.feed("<Esc>");
    const cur = this.text;
    const last = this.editor.lineCount() - 1;
    const end = { line: last, ch: this.editor.getLine(last).length };
    if (!cur.trim()) this.editor.replaceRange(text, { line: 0, ch: 0 }, end);
    else this.editor.replaceRange((cur.endsWith("\n\n") ? "" : cur.endsWith("\n") ? "\n" : "\n\n") + text, end);
    this.editor.checkpoint();
    this.vim.cursor = this.vim.doc.clip({ line: this.editor.lineCount() - 1, ch: 0 });
    this.vim.feed("A");
    this.showHint();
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
      const t = this.text.trim();
      if (t) {
        this.cb.send(t);
        this.clear();
      }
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
