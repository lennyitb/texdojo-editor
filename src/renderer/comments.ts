// Comment threads, kept in the document repo beside the source as .texdojo/comments.json, so
// they travel with the document, show up in its history and save with :w.
//
// A thread is anchored to a range of lines in a file. Edits made in the editor move the
// anchors (the app maps them through each change), and the quote keeps what the lines said
// when the thread began.

import type { ChangeSet, Text } from "@codemirror/state";

export const COMMENTS_PATH = ".texdojo/comments.json";

export interface Message {
  who: string;
  when: string;
  text: string;
}

export interface Thread {
  id: string;
  file: string;
  /** 1-based, inclusive. */
  from: number;
  to: number;
  quote: string;
  status: "open" | "resolved";
  messages: Message[];
}

export class Comments {
  threads: Thread[] = [];
  /** JSON as last saved to the server; dirty when it differs. */
  saved = "";
  /** The server is too old to take comments. They would hold back the text saved with them. */
  refused = false;
  static readonly REFUSED = "This server is too old to keep comments: your text is saved, but comments are not. Update the server to keep them";

  /** Whether a save should carry the threads. */
  get unsent(): boolean {
    return this.dirty && !this.refused;
  }

  /** A failed save: true when the threads were why, so the text can go again without them. */
  refusedBy(error: string): boolean {
    if (!error.includes(`${COMMENTS_PATH}: invalid path`)) return false;
    return (this.refused = true);
  }

  load(text: string | undefined) {
    this.threads = [];
    if (text) {
      try {
        const j = JSON.parse(text);
        if (Array.isArray(j.threads)) this.threads = j.threads;
      } catch {
        /* a broken file is left alone until the next edit */
      }
    }
    this.saved = text ?? "";
  }

  serialize(): string {
    return JSON.stringify({ version: 1, threads: this.threads }, null, 2) + "\n";
  }

  get dirty(): boolean {
    if (!this.threads.length && !this.saved) return false;
    return this.serialize() !== this.saved;
  }

  open(): Thread[] {
    return this.threads.filter((t) => t.status === "open");
  }

  in(file: string): Thread[] {
    return this.threads.filter((t) => t.file === file);
  }

  at(file: string, line: number): Thread | undefined {
    return this.threads.find((t) => t.file === file && t.status === "open" && line >= t.from && line <= t.to);
  }

  add(file: string, from: number, to: number, quote: string, who: string, text: string): Thread {
    const t: Thread = { id: Math.random().toString(36).slice(2, 10), file, from, to, quote: quote.slice(0, 400), status: "open", messages: [{ who, when: new Date().toISOString(), text }] };
    this.threads.push(t);
    this.threads.sort((a, b) => (a.file === b.file ? a.from - b.from : a.file < b.file ? -1 : 1));
    return t;
  }

  reply(t: Thread, who: string, text: string) {
    t.messages.push({ who, when: new Date().toISOString(), text });
  }

  /** Moves anchors in `file` through an edit: lineMap(old 1-based) -> new 1-based. */
  remap(file: string, map: (line: number, end: boolean) => number) {
    for (const t of this.threads) {
      if (t.file !== file) continue;
      const a = map(t.from, false);
      const b = Math.max(a, map(t.to, true));
      t.from = a;
      t.to = b;
    }
  }

  /** Moves anchors in `file` through an edit made in the editor. */
  edited(file: string, changes: ChangeSet, before: Text) {
    const after = changes.apply(before);
    this.remap(file, (line, end) => {
      if (line > before.lines) return after.lines;
      const l = before.line(Math.max(1, line));
      return after.lineAt(changes.mapPos(end ? l.to : l.from, end ? -1 : 1)).number;
    });
  }

  /** The open thread after (or before) a line, going round; null without any in a file `has` knows. */
  next(here: { file: string; line: number }, dir: 1 | -1, has: (file: string) => boolean): Thread | null {
    const all = this.open().filter((t) => has(t.file));
    const cmp = (t: Thread) => (t.file === here.file ? t.from - here.line : t.file < here.file ? -1e9 : 1e9);
    return (dir > 0 ? (all.find((t) => cmp(t) > 0) ?? all[0]) : (all.filter((t) => cmp(t) < 0).at(-1) ?? all.at(-1))) ?? null;
  }

  /** The line marks of `file`'s open threads, as SourceEditor.comments takes them (from 0). */
  marks(file: string, active: Thread | undefined): { from: number; to: number; active: boolean }[] {
    return this.in(file)
      .filter((t) => t.status === "open")
      .map((t) => ({ from: t.from - 1, to: t.to - 1, active: t === active }));
  }
}
