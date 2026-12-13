// The history list: runs of commits that only touched snippet boards fold into one row, so
// trying variants doesn't bury the document's own history.

import type { Version } from "./types.js";

export type HistoryRow = { kind: "commit"; v: Version } | { kind: "boards"; list: Version[] };

/** Folds runs of two or more board-only commits (untagged) into one row each. */
export function foldHistory(versions: Version[]): HistoryRow[] {
  const out: HistoryRow[] = [];
  let run: Version[] = [];
  const flush = () => {
    if (run.length >= 2) out.push({ kind: "boards", list: run });
    else for (const v of run) out.push({ kind: "commit", v });
    run = [];
  };
  for (const v of versions) {
    if (v.boards_only && !v.tags.length) {
      run.push(v);
      continue;
    }
    flush();
    out.push({ kind: "commit", v });
  }
  flush();
  return out;
}

/** The boards a folded run touched, from its commit messages ("... board lab-sweep ..."). */
export function boardsIn(list: Version[]): string[] {
  const names = new Set<string>();
  for (const v of list) {
    const m = /\bboard ([a-z0-9-]+)/.exec(v.message);
    if (m) names.add(m[1]);
  }
  return [...names];
}
