// An in-memory VimHost: an array of lines with snapshot undo. Used by tests and by the
// small editors (chat box) that do not need CodeMirror's history.

import type { Pos, VimHost } from "./types.js";

export class MemoryHost implements VimHost {
  lines: string[];
  private undoStack: string[][] = [];
  private redoStack: string[][] = [];
  private pendingSnapshot: string[] | null = null;
  clipboard = "";
  messages: string[] = [];
  exCalls: { cmd: string; args: string; bang: boolean }[] = [];

  constructor(text = "") {
    this.lines = text.split("\n");
  }

  get text(): string {
    return this.lines.join("\n");
  }

  lineCount() {
    return this.lines.length;
  }
  getLine(n: number) {
    return this.lines[n] ?? "";
  }
  replaceRange(text: string, from: Pos, to: Pos = from) {
    if (this.pendingSnapshot) {
      this.undoStack.push(this.pendingSnapshot);
      this.pendingSnapshot = null;
    }
    const before = this.lines[from.line].slice(0, from.ch);
    const after = this.lines[to.line].slice(to.ch);
    const mid = (before + text + after).split("\n");
    this.lines.splice(from.line, to.line - from.line + 1, ...mid);
  }
  checkpoint() {
    this.pendingSnapshot = [...this.lines];
    this.redoStack = [];
  }
  undo(): number | null {
    this.pendingSnapshot = null;
    const prev = this.undoStack.pop();
    if (!prev) return null;
    this.redoStack.push(this.lines);
    const line = firstDiff(prev, this.lines);
    this.lines = prev;
    return line;
  }
  redo(): number | null {
    const next = this.redoStack.pop();
    if (!next) return null;
    this.undoStack.push(this.lines);
    const line = firstDiff(this.lines, next);
    this.lines = next;
    return line;
  }
  clipboardRead() {
    return this.clipboard;
  }
  clipboardWrite(t: string) {
    this.clipboard = t;
  }
  message(t: string) {
    this.messages.push(t);
  }
  exCommand(cmd: string, args: string, bang: boolean) {
    this.exCalls.push({ cmd, args, bang });
    return ["write", "w", "quit", "q", "wq", "x", "edit", "e"].includes(cmd);
  }
}

function firstDiff(a: string[], b: string[]): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return i;
  return Math.max(0, Math.min(a.length, b.length) - (a.length === b.length ? 1 : 0));
}
