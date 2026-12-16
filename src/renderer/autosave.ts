// When edits go to the server on their own, in both apps: a second or two after each pause, so
// Claude, MCP edits and builds always start from what is on screen. The app also flushes when
// focus leaves the text, on a file or document switch, when the window loses focus, and before
// a chat message or a build.

export const PAUSE_MS = 1000;
export const TYPING_MS = 2000;
export const CAP_MS = 15_000;

export interface AutosaveHost {
  /** Autosave is on for the open document. */
  on(): boolean;
  unsaved(): boolean;
  /** Insert or replace mode. */
  typing(): boolean;
  save(): Promise<boolean>;
  /** Resolves once no save is in flight. */
  settled(): Promise<unknown>;
}

export class Autosave {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private since = 0;
  private tries = 0;

  constructor(private host: AutosaveHost) {}

  /** Restarts the wait after an edit: shorter in normal mode, capped while typing nonstop. */
  schedule() {
    clearTimeout(this.timer);
    if (!this.host.on() || !this.host.unsaved()) {
      this.since = 0;
      return;
    }
    const now = Date.now();
    if (!this.since) this.since = now;
    const wait = Math.max(0, Math.min(this.host.typing() ? TYPING_MS : PAUSE_MS, this.since + CAP_MS - now));
    this.timer = setTimeout(() => void this.flush(), wait);
  }

  /** Saves now if autosave is on and anything is unsaved; resolves once no save is in flight. */
  flush(): Promise<boolean> {
    clearTimeout(this.timer);
    this.since = 0;
    if (!this.host.on() || !this.host.unsaved()) return this.host.settled().then(() => true);
    return this.host.save();
  }

  saved() {
    this.tries = 0;
  }

  /** An autosave that failed (offline, server down): try again later, backing off to a minute. */
  retry() {
    this.tries = Math.min(this.tries + 1, 6);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), Math.min(60_000, 2000 * 2 ** (this.tries - 1)));
  }
}
