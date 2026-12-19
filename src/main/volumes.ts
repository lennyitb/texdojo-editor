// Read-only folders attached to a document as volumes: a network drive the server mounts at
// /volumes/<name> in the document's session and build containers. Nothing is uploaded when a
// folder attaches. This side keeps a connection open to the server, which asks it for what
// something in the document's containers is reading (what is at a path, what a folder holds,
// a range of a file's bytes), and answers from the folder on disk. The volume stays attached
// while the connection is up (it reconnects after a drop) and is ejected when the window
// closes. Volumes are never committed.

import { readdirSync, statSync } from "node:fs";
import { open, readdir, realpath, stat } from "node:fs/promises";
import { basename, join, relative, sep } from "node:path";
import type { Volume } from "../shared/types.js";
import type { Api, VolumeAsk } from "./api.js";

/** Same rule as the server: hidden files and node_modules stay behind. */
export function skipped(rel: string): boolean {
  return rel.split(/[\\/]/).some((p) => p.startsWith(".") || p === "node_modules");
}

/** A volume name from a folder name: letters, digits, `-`, `_`, `.`; never hidden. */
export function volumeName(folder: string, taken: string[]): string {
  let base = basename(folder)
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^[.-]+/, "")
    .slice(0, 48);
  if (!base) base = "folder";
  let name = base;
  for (let i = 2; taken.includes(name); i++) name = `${base}-${i}`;
  return name;
}

/** Every file under `root` but those left out, by relative path (always `/`), with its size. */
export function scan(root: string): Map<string, number> {
  const out = new Map<string, number>();
  const walk = (dir: string) => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const n of names) {
      const full = join(dir, n);
      const rel = relative(root, full).split(sep).join("/");
      if (skipped(rel)) continue;
      try {
        const st = statSync(full);
        if (st.isDirectory()) walk(full);
        else if (st.isFile()) out.set(rel, st.size);
      } catch {
        /* gone, or a broken link */
      }
    }
  };
  walk(root);
  return out;
}

/** The most a `read` may ask for at once (the server asks for 1 MiB blocks). */
const MAX_READ = 8 << 20;

export type Answer = { json: unknown } | { bytes: Buffer } | { error: string };

interface Entry {
  name: string;
  kind: "file" | "dir";
  size: number;
  mtime: number;
}

function errnoOf(e: unknown): string {
  const code = (e as { code?: string }).code;
  return code === "ENOENT" || code === "ENOTDIR" || code === "EISDIR" || code === "EACCES" || code === "EPERM" ? code : "EIO";
}

/**
 * Answers the server's requests from one folder. Paths are relative to it, `/`-separated;
 * nothing outside it is ever read, links included.
 */
export class FolderServer {
  private real: Promise<string>;

  constructor(public root: string) {
    this.real = realpath(root);
  }

  /** The file a request means, or null when it is outside the folder or left out. */
  private async resolve(rel: string): Promise<string | null> {
    const parts = rel ? rel.split("/") : [];
    if (parts.some((p) => !p || p === "." || p === ".." || p.includes("\\")) || skipped(rel)) return null;
    const root = await this.real;
    const full = await realpath(join(root, ...parts));
    return full === root || full.startsWith(root + sep) ? full : null;
  }

  private static entry(name: string, s: { isDirectory(): boolean; size: number; mtimeMs: number }): Entry {
    return { name, kind: s.isDirectory() ? "dir" : "file", size: s.isDirectory() ? 0 : s.size, mtime: Math.floor(s.mtimeMs) };
  }

  async answer(a: VolumeAsk): Promise<Answer> {
    try {
      const full = await this.resolve(a.path ?? "");
      if (full === null) return { error: "ENOENT" };
      if (a.op === "stat") {
        const s = await stat(full);
        if (!s.isDirectory() && !s.isFile()) return { error: "ENOENT" };
        const { name: _, ...rest } = FolderServer.entry("", s);
        return { json: rest };
      }
      if (a.op === "list") return { json: { entries: await this.list(full) } };
      if (a.op === "read") {
        const length = Math.max(0, Math.min(a.length ?? 0, MAX_READ));
        const f = await open(full, "r");
        try {
          const buf = Buffer.alloc(length);
          const { bytesRead } = await f.read(buf, 0, length, a.offset ?? 0);
          return { bytes: buf.subarray(0, bytesRead) };
        } finally {
          await f.close();
        }
      }
      return { error: "EIO" };
    } catch (e) {
      return { error: errnoOf(e) };
    }
  }

  /** What a folder holds: files and folders (links followed, if they stay inside). */
  async list(full: string): Promise<Entry[]> {
    const names = (await readdir(full)).filter((n) => !skipped(n));
    const root = await this.real;
    const out: (Entry | null)[] = await Promise.all(
      names.map(async (n) => {
        try {
          const p = join(full, n);
          const real = await realpath(p);
          if (real !== root && !real.startsWith(root + sep)) return null;
          const s = await stat(real);
          return s.isDirectory() || s.isFile() ? FolderServer.entry(n, s) : null;
        } catch {
          return null;
        }
      }),
    );
    return out.filter((e): e is Entry => e !== null).sort((x, y) => (x.name < y.name ? -1 : 1));
  }

  /** The top folder's entries for the sidebar: folders end in `/`. */
  async top(): Promise<string[]> {
    try {
      return (await this.list(await this.real)).map((e) => (e.kind === "dir" ? e.name + "/" : e.name));
    } catch {
      return [];
    }
  }
}

interface Attached {
  doc: string;
  name: string;
  folder: FolderServer;
  stop: AbortController;
  paths: string[];
}

/** Waits after a dropped connection, growing to this. */
const RETRY_MAX_MS = 10_000;

export class Volumes {
  private list: Attached[] = [];

  constructor(
    private api: () => Api | null,
    private changed: (doc: string, vols: Volume[]) => void,
  ) {}

  private async refresh(doc: string) {
    try {
      this.changed(doc, await this.listed(doc));
    } catch {
      /* the next change tells again */
    }
  }

  /** Attaches a folder: resolves once the server has the volume, without reading any file. */
  async attach(doc: string, root: string, taken: string[]): Promise<Volume> {
    if (!this.api()) throw new Error("Not connected");
    const name = volumeName(root, taken);
    const folder = new FolderServer(root);
    const s = await stat(root);
    if (!s.isDirectory()) throw new Error(`${basename(root)} is not a folder`);
    const att: Attached = { doc, name, folder, stop: new AbortController(), paths: await folder.top() };
    await new Promise<void>((ready, fail) => this.serve(att, ready, fail));
    this.list.push(att);
    this.refresh(doc);
    return (await this.listed(doc)).find((v) => v.name === name) ?? { name, connected: true, idle_secs: 0, paths: att.paths };
  }

  /**
   * Keeps the volume's connection up until it is ejected. `ready` runs once the server says
   * hello; `fail` if the first try fails (later drops reconnect quietly).
   */
  private serve(att: Attached, ready: () => void, fail: (e: unknown) => void) {
    let first = true;
    let wait = 500;
    const loop = async () => {
      while (!att.stop.signal.aborted) {
        const a = this.api();
        try {
          if (!a) throw new Error("Not connected");
          await a.serveVolume(
            att.doc,
            att.name,
            (ask) => {
              if (ask.op === "hello") {
                wait = 500;
                if (first) {
                  first = false;
                  ready();
                } else this.refresh(att.doc);
                return;
              }
              if (ask.id === undefined) return;
              void att.folder.answer(ask).then((ans) => a.answerVolume(att.doc, att.name, ask.id!, ans).catch(() => {}));
            },
            att.stop.signal,
          );
        } catch (e) {
          if (first) {
            first = false;
            att.stop.abort();
            fail(e);
            return;
          }
          if (att.stop.signal.aborted) return;
        }
        if (att.stop.signal.aborted) return;
        await new Promise((r) => setTimeout(r, wait));
        wait = Math.min(wait * 2, RETRY_MAX_MS);
      }
    };
    void loop();
  }

  async eject(doc: string, name: string) {
    const i = this.list.findIndex((v) => v.doc === doc && v.name === name);
    if (i >= 0) {
      const [att] = this.list.splice(i, 1);
      att.stop.abort();
    }
    await this.api()?.ejectVolume(doc, name);
    this.refresh(doc);
  }

  /** Ejects in flight, which quitting waits for (briefly). */
  pending: Promise<unknown> = Promise.resolve();

  /** Ejects the volumes attached to one document (when the window that had it open closes). */
  ejectDoc(doc: string): Promise<unknown> {
    const mine = this.list.filter((v) => v.doc === doc);
    if (!mine.length) return this.pending;
    this.pending = Promise.allSettled([this.pending, ...mine.map((v) => this.eject(v.doc, v.name))]);
    return this.pending;
  }

  /** Ejects every volume attached here (when the last window closes, or on quit). */
  ejectAll(): Promise<unknown> {
    const all = [...this.list];
    if (!all.length) return this.pending;
    this.pending = Promise.allSettled([this.pending, ...all.map((v) => this.eject(v.doc, v.name))]);
    return this.pending;
  }

  /** The document's volumes, with the top folder's entries for the ones attached here. */
  async listed(doc: string): Promise<Volume[]> {
    const a = this.api();
    if (!a) return [];
    const vols = await a.volumes(doc);
    for (const v of vols) {
      const att = this.list.find((x) => x.doc === doc && x.name === v.name);
      if (att) v.paths = att.paths = await att.folder.top();
    }
    return vols;
  }

  /** Volumes this window attached and is serving. */
  local(doc: string): string[] {
    return this.list.filter((v) => v.doc === doc).map((v) => v.name);
  }
}
