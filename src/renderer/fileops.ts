// Renaming, deleting and making a document's files, in both apps: what the ex commands and the
// file mode ask the server for (POST /documents/{id}/files/ops), and how to undo it. The
// server does the work on its own copy; app.ts moves the open tabs after it.

import type { FileOp, FileOpsResult } from "../shared/types.js";

/** Splits ex arguments on spaces; a path with spaces can be quoted: "my file.tex". */
export function splitArgs(args: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|(\S+)/g;
  for (let m = re.exec(args); m; m = re.exec(args)) out.push(m[1] ?? m[2]);
  return out;
}

/** A path as typed: no leading ./ or /, `\` as /, a folder keeps its trailing /. */
export function cleanPath(p: string): string {
  return p.trim().replace(/\\/g, "/").replace(/^(\.\/)+/, "").replace(/^\/+/, "").replace(/\/{2,}/g, "/");
}

/** `:Move to` (the current file) or `:Move from to`. */
export function moveArgs(args: string, current: string | null): { from: string; to: string } | string {
  const a = splitArgs(args).map(cleanPath);
  if (a.length === 2) return { from: a[0], to: a[1] };
  if (a.length === 1) return current ? { from: current, to: a[0] } : "No file open: :Move from to";
  return "Usage: :Move to, or :Move from to (folders end in /)";
}

/** Where a new name typed for `from` goes: a bare name stays in `from`'s folder. */
export function renameTarget(from: string, typed: string): string {
  const t = cleanPath(typed);
  if (t.includes("/")) return t;
  const dir = from.replace(/\/$/, "").replace(/[^/]*$/, "");
  return dir + t + (from.endsWith("/") && !t.endsWith("/") ? "/" : "");
}

/** The folder a new file goes in from a sidebar row: the folder itself, or a file's folder. */
export function folderOf(row: string | null): string {
  if (!row) return "";
  if (row.endsWith("/")) return row;
  return row.replace(/[^/]*$/, "");
}

/** The ops that put back what `r` did; `r.commit~1` is the version just before it. */
export function undoOps(r: FileOpsResult): FileOp[] {
  const ops: FileOp[] = [];
  for (const c of r.created) ops.push({ op: "delete", path: c });
  for (const [from, to] of [...r.renamed].reverse()) ops.push({ op: "move", from: to, to: from });
  for (const d of r.deleted) ops.push({ op: "restore", path: d, rev: `${r.commit}~1` });
  return ops;
}

/** "Renamed a.tex to b.tex; updated 2 references" and so on. */
export function describe(r: FileOpsResult): string {
  const parts: string[] = [];
  const short = (l: string[]) => (l.length > 2 ? `${l.slice(0, 2).join(", ")} and ${l.length - 2} more` : l.join(", "));
  if (r.renamed.length === 1) parts.push(`Renamed ${r.renamed[0][0]} to ${r.renamed[0][1]}`);
  else if (r.renamed.length) parts.push(`Moved ${r.renamed.length} files`);
  if (r.deleted.length) parts.push(`${parts.length ? "deleted" : "Deleted"} ${short(r.deleted)}`);
  if (r.created.length) parts.push(`${parts.length ? "made" : "Made"} ${short(r.created)}`);
  const refs = r.refs.reduce((n, x) => n + x.count, 0);
  if (refs) parts.push(`updated ${refs} reference${refs > 1 ? "s" : ""} in ${short(r.refs.map((x) => x.file))}`);
  return parts.join("; ") || "Nothing changed";
}

/** Keeps a map's order while renaming its keys (open tabs stay where they were). */
export function renameKeys<V>(map: Map<string, V>, renamed: [string, string][]): Map<string, V> {
  const to = new Map(renamed);
  return new Map([...map].map(([k, v]) => [to.get(k) ?? k, v]));
}
