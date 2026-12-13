// Read-only folders attached to a document as volumes. The server mounts them at
// /volumes/<name> in the document's session and build containers; this side uploads the
// folder, keeps it in step as files change, keeps it alive with a heartbeat, and ejects it
// when the window closes. Volumes are never committed.

import { readdirSync, readFileSync, statSync, watch, type FSWatcher } from "node:fs";
import { basename, join, relative, sep } from "node:path";
import type { Volume } from "../shared/types.js";
import type { Api } from "./api.js";
import type { TarEntry } from "./tar.js";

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

interface Stamp {
  size: number;
  mtime: number;
}

/** Every file under `root` that is uploaded, by relative path (always `/`). */
export function scan(root: string): Map<string, Stamp> {
  const out = new Map<string, Stamp>();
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
      let st;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) walk(full);
      else if (st.isFile()) out.set(rel, { size: st.size, mtime: st.mtimeMs });
    }
  };
  walk(root);
  return out;
}

/** What changed between two scans. */
export function changes(before: Map<string, Stamp>, after: Map<string, Stamp>): { changed: string[]; deleted: string[] } {
  const changed: string[] = [];
  const deleted: string[] = [];
  for (const [p, s] of after) {
    const b = before.get(p);
    if (!b || b.size !== s.size || b.mtime !== s.mtime) changed.push(p);
  }
  for (const p of before.keys()) if (!after.has(p)) deleted.push(p);
  return { changed, deleted };
}

function read(root: string, paths: string[]): TarEntry[] {
  const out: TarEntry[] = [];
  for (const p of paths) {
    try {
      out.push({ path: p, data: readFileSync(join(root, p)) });
    } catch {
      /* gone since the scan */
    }
  }
  return out;
}

interface Attached {
  doc: string;
  name: string;
  root: string;
  files: Map<string, Stamp>;
  watcher: FSWatcher | null;
  timer: NodeJS.Timeout | null;
  syncing: Promise<void>;
}

/** Heartbeats go out well inside the server's 3-minute eject window. */
const HEARTBEAT_MS = 60_000;
const DEBOUNCE_MS = 400;

export class Volumes {
  private list: Attached[] = [];
  private beat: NodeJS.Timeout;

  constructor(
    private api: () => Api | null,
    private changed: (doc: string, vols: Volume[]) => void,
  ) {
    this.beat = setInterval(() => this.heartbeat(), HEARTBEAT_MS);
    this.beat.unref();
  }

  private async refresh(doc: string) {
    const a = this.api();
    if (!a) return;
    try {
      const vols = await a.volumes(doc);
      for (const v of vols) {
        const att = this.list.find((x) => x.doc === doc && x.name === v.name);
        if (att) v.paths = [...att.files.keys()].sort();
      }
      this.changed(doc, vols);
    } catch {
      /* the next change tells again */
    }
  }

  async attach(doc: string, root: string, taken: string[]): Promise<Volume> {
    const a = this.api();
    if (!a) throw new Error("Not connected");
    const name = volumeName(root, taken);
    const files = scan(root);
    const v = await a.putVolume(doc, name, read(root, [...files.keys()]));
    const att: Attached = { doc, name, root, files, watcher: null, timer: null, syncing: Promise.resolve() };
    try {
      att.watcher = watch(root, { recursive: true }, (_ev, f) => {
        if (f && skipped(String(f))) return;
        if (att.timer) clearTimeout(att.timer);
        att.timer = setTimeout(() => this.sync(att), DEBOUNCE_MS);
      });
    } catch {
      /* no recursive watch here: the folder uploads once */
    }
    this.list.push(att);
    this.refresh(doc);
    return v;
  }

  /** Sends what changed since the last upload. */
  private sync(att: Attached) {
    att.syncing = att.syncing.then(async () => {
      const a = this.api();
      if (!a || !this.list.includes(att)) return;
      const now = scan(att.root);
      const { changed, deleted } = changes(att.files, now);
      if (!changed.length && !deleted.length) return;
      try {
        await a.patchVolume(att.doc, att.name, read(att.root, changed), deleted);
        att.files = now;
        this.refresh(att.doc);
      } catch {
        /* retried with the next change or heartbeat */
      }
    });
  }

  async eject(doc: string, name: string) {
    const i = this.list.findIndex((v) => v.doc === doc && v.name === name);
    if (i >= 0) {
      const [att] = this.list.splice(i, 1);
      att.watcher?.close();
      if (att.timer) clearTimeout(att.timer);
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

  private heartbeat() {
    const a = this.api();
    if (!a) return;
    for (const doc of new Set(this.list.map((v) => v.doc))) a.volumeHeartbeat(doc).catch(() => {});
    // catch up with anything a missed watch event left behind
    for (const att of this.list) this.sync(att);
  }

  /** The document's volumes, with file lists for the ones attached here. */
  async listed(doc: string): Promise<Volume[]> {
    const a = this.api();
    if (!a) return [];
    const vols = await a.volumes(doc);
    for (const v of vols) {
      const att = this.list.find((x) => x.doc === doc && x.name === v.name);
      if (att) v.paths = [...att.files.keys()].sort();
    }
    return vols;
  }

  /** Volumes this window attached and is keeping in step. */
  local(doc: string): string[] {
    return this.list.filter((v) => v.doc === doc).map((v) => v.name);
  }
}
