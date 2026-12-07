// Stale SyncTeX: the PDF on screen was built from an older revision than the text being
// edited. Map line numbers between the two through a line diff, so a click on the old PDF
// lands on today's line and forward search asks the old SyncTeX the right question.

export interface LineMap {
  /** Old 1-based line -> new 1-based line (nearest surviving line when it was edited). */
  toNew(line: number): number;
  /** New 1-based line -> old 1-based line. */
  toOld(line: number): number;
}

/** Myers-style LCS on lines, with common prefix/suffix trimmed first (edits are local). */
export function lineMap(oldText: string, newText: string): LineMap {
  const a = oldText.split("\n");
  const b = newText.split("\n");
  if (oldText === newText) return { toNew: (l) => l, toOld: (l) => l };

  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;

  const am = a.slice(pre, a.length - suf);
  const bm = b.slice(pre, b.length - suf);
  const pairs = lcsPairs(am, bm).map(([i, j]) => [i + pre, j + pre] as [number, number]);

  // Matched (old, new) pairs, 0-based, including prefix and suffix.
  const match: [number, number][] = [];
  for (let i = 0; i < pre; i++) match.push([i, i]);
  match.push(...pairs);
  for (let k = suf; k > 0; k--) match.push([a.length - k, b.length - k]);

  const oldToNew = new Int32Array(a.length).fill(-1);
  const newToOld = new Int32Array(b.length).fill(-1);
  for (const [i, j] of match) {
    oldToNew[i] = j;
    newToOld[j] = i;
  }
  const fill = (arr: Int32Array, max: number) => {
    // Unmatched lines take the previous matched line's partner + offset, clamped.
    let lastSrc = -1;
    let lastDst = -1;
    for (let i = 0; i < arr.length; i++) {
      if (arr[i] >= 0) {
        lastSrc = i;
        lastDst = arr[i];
      } else {
        arr[i] = Math.min(max - 1, Math.max(0, lastDst < 0 ? 0 : lastDst + (i - lastSrc)));
      }
    }
  };
  fill(oldToNew, b.length);
  fill(newToOld, a.length);
  return {
    toNew: (l) => oldToNew[Math.min(a.length, Math.max(1, l)) - 1] + 1,
    toOld: (l) => newToOld[Math.min(b.length, Math.max(1, l)) - 1] + 1,
  };
}

function lcsPairs(a: string[], b: string[]): [number, number][] {
  const n = a.length;
  const m = b.length;
  if (!n || !m) return [];
  if (n * m > 4e6) {
    // Too big for the table: match unique identical lines in order (patience-lite).
    const pos = new Map<string, number>();
    b.forEach((l, j) => pos.set(l, pos.has(l) ? -1 : j));
    const out: [number, number][] = [];
    let lastJ = -1;
    a.forEach((l, i) => {
      const j = pos.get(l);
      if (j !== undefined && j > lastJ) {
        out.push([i, j]);
        lastJ = j;
      }
    });
    return out;
  }
  const dp = new Uint32Array((n + 1) * (m + 1));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      dp[i * (m + 1) + j] = a[i] === b[j] ? dp[(i + 1) * (m + 1) + j + 1] + 1 : Math.max(dp[(i + 1) * (m + 1) + j], dp[i * (m + 1) + j + 1]);
  const out: [number, number][] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push([i, j]);
      i++;
      j++;
    } else if (dp[(i + 1) * (m + 1) + j] >= dp[i * (m + 1) + j + 1]) i++;
    else j++;
  }
  return out;
}
