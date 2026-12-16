// Vim registers shared with the other pages of the window: what is yanked in the editor pastes
// in the chat box. A write goes to native, which passes it to the other page.

import type { VimEngine } from "../vim/engine.js";

type Register = VimEngine["registers"] extends Map<string, infer R> ? R : never;
export type Registers = Record<string, Register>;

export class SharedRegisters extends Map<string, Register> {
  private changed: Registers = {};
  private queued = false;

  constructor(private tell: (r: Registers) => void) {
    super();
  }

  override set(name: string, value: Register): this {
    super.set(name, value);
    // one yank writes several registers: they go together
    this.changed[name] = value;
    if (!this.queued) {
      this.queued = true;
      queueMicrotask(() => {
        this.queued = false;
        const r = this.changed;
        this.changed = {};
        this.tell(r);
      });
    }
    return this;
  }

  /** Registers written in another page; they are not told on. */
  take(r: Registers) {
    for (const [name, value] of Object.entries(r)) super.set(name, value);
  }
}
