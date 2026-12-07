// Read helpers over a VimHost: character classes, word and paragraph scanning.

import type { Pos, VimHost } from "./types.js";

export type CharClass = 0 | 1 | 2; // blank, punctuation, keyword

export class Doc {
  constructor(public host: VimHost, private extraKeyword = "") {}

  get lines(): number {
    return this.host.lineCount();
  }
  line(n: number): string {
    return this.host.getLine(n);
  }
  len(n: number): number {
    return this.host.getLine(n).length;
  }
  /** Last valid normal-mode column (0 on an empty line). */
  maxCol(n: number): number {
    return Math.max(0, this.len(n) - 1);
  }
  char(p: Pos): string {
    return this.line(p.line)[p.ch] ?? "";
  }
  firstNonBlank(n: number): number {
    const m = /\S/.exec(this.line(n));
    return m ? m.index : Math.max(0, this.len(n) - 1 < 0 ? 0 : this.len(n) === 0 ? 0 : this.len(n) - 1);
  }
  clip(p: Pos, allowEol = false): Pos {
    const line = Math.max(0, Math.min(this.lines - 1, p.line));
    const max = allowEol ? this.len(line) : this.maxCol(line);
    return { line, ch: Math.max(0, Math.min(max, p.ch)) };
  }

  isKeyword(c: string): boolean {
    if (!c) return false;
    if (/[A-Za-z0-9_]/.test(c)) return true;
    const code = c.charCodeAt(0);
    if (code >= 192 && code <= 255) return true;
    if (code > 255) return /\p{L}|\p{N}/u.test(c);
    return this.extraKeyword.includes(c);
  }
  cls(c: string, bigWord = false): CharClass {
    if (c === "" || c === " " || c === "\t") return 0;
    if (bigWord) return 2;
    return this.isKeyword(c) ? 2 : 1;
  }

  /** Text between two positions, end exclusive. */
  text(from: Pos, to: Pos): string {
    if (from.line === to.line) return this.line(from.line).slice(from.ch, to.ch);
    const parts = [this.line(from.line).slice(from.ch)];
    for (let l = from.line + 1; l < to.line; l++) parts.push(this.line(l));
    parts.push(this.line(to.line).slice(0, to.ch));
    return parts.join("\n");
  }

  // ---- character iteration across lines; an empty line counts as one position ----

  /** Next position; line ends are visited as ch == len only for empty lines. */
  next(p: Pos): Pos | null {
    if (p.ch + 1 < this.len(p.line)) return { line: p.line, ch: p.ch + 1 };
    if (p.line + 1 < this.lines) return { line: p.line + 1, ch: 0 };
    return null;
  }
  prev(p: Pos): Pos | null {
    if (p.ch > 0) return { line: p.line, ch: Math.min(p.ch - 1, Math.max(0, this.len(p.line) - 1)) };
    if (p.line > 0) return { line: p.line - 1, ch: Math.max(0, this.len(p.line - 1) - 1) };
    return null;
  }
  /** Class at a position, treating an empty line as its own "word" (class 3 sentinel). */
  clsAt(p: Pos, big: boolean): number {
    if (this.len(p.line) === 0) return 3;
    return this.cls(this.char(p), big);
  }

  // ---- word motions (w, b, e, ge), matching Vim's fwd_word/bck_word/end_word ----

  wordForward(p: Pos, big: boolean, stopAtEol = false): Pos {
    const startLine = p.line;
    const c0 = this.clsAt(p, big);
    let cur: Pos | null = p;
    // skip current word
    if (c0 !== 0 && c0 !== 3) {
      while (true) {
        const n = this.next(cur!);
        if (!n) return { line: cur!.line, ch: this.len(cur!.line) }; // end of buffer
        if (n.line !== cur!.line) {
          cur = n;
          break;
        }
        cur = n;
        if (this.clsAt(cur, big) !== c0) break;
      }
    } else if (c0 === 3) {
      const n = this.next(cur!);
      if (!n) return p;
      cur = n;
    }
    // skip blanks; an empty line stops
    while (cur) {
      if (this.len(cur.line) === 0) return cur;
      if (stopAtEol && cur.line !== startLine) return { line: startLine, ch: this.len(startLine) };
      if (this.clsAt(cur, big) !== 0) return cur;
      const n = this.next(cur);
      if (!n) return { line: cur.line, ch: this.len(cur.line) };
      cur = n;
    }
    return p;
  }

  wordEnd(p: Pos, big: boolean): Pos {
    let cur = this.next(p);
    if (!cur) return p;
    // skip blanks and empty lines
    while (this.clsAt(cur, big) === 0 || this.clsAt(cur, big) === 3) {
      const n = this.next(cur);
      if (!n) return cur;
      cur = n;
    }
    const c = this.clsAt(cur, big);
    while (true) {
      const n = this.next(cur);
      if (!n || n.line !== cur.line || this.clsAt(n, big) !== c) return cur;
      cur = n;
    }
  }

  wordBack(p: Pos, big: boolean): Pos {
    let cur = this.prev(p);
    if (!cur) return p;
    // crossing to a new line: an empty line is a stop
    while (true) {
      const c = this.clsAt(cur, big);
      if (c === 3) return cur;
      if (c !== 0) break;
      const n = this.prev(cur);
      if (!n) return cur;
      cur = n;
    }
    const c = this.clsAt(cur, big);
    while (true) {
      const n = this.prev(cur);
      if (!n || n.line !== cur.line || this.clsAt(n, big) !== c) return cur;
      cur = n;
    }
  }

  wordEndBack(p: Pos, big: boolean): Pos {
    // ge: end of previous word
    const c0 = this.clsAt(p, big);
    let cur: Pos | null = p;
    // move out of current word
    if (c0 !== 0 && c0 !== 3) {
      while (true) {
        const n = this.prev(cur!);
        if (!n) return { line: 0, ch: 0 };
        const crossed = n.line !== cur!.line;
        cur = n;
        if (crossed || this.clsAt(cur, big) !== c0) break;
      }
    } else {
      const n = this.prev(cur!);
      if (!n) return { line: 0, ch: 0 };
      cur = n;
    }
    while (cur) {
      const c = this.clsAt(cur, big);
      if (c !== 0) return cur;
      const n = this.prev(cur);
      if (!n) return { line: 0, ch: 0 };
      cur = n;
    }
    return p;
  }

  isBlankLine(n: number): boolean {
    return this.len(n) === 0;
  }
}
