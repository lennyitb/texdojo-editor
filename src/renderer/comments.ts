// Comment threads, kept in the document repo beside the source as .texdojo/comments.json, so
// they travel with the document, show up in its history and save with :w.
//
// A thread is anchored to a range of lines in a file. Edits made in the editor move the
// anchors (the app maps them through each change), and the quote keeps what the lines said
// when the thread began.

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
}
