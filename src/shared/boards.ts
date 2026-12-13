// Snippet boards: `.snippets/<name>.tex` files in a document, each \snippet{title} a variant
// of one figure. The board's own text edits the editor makes without the server: duplicate a
// variant, delete one, keep only one. (Promote and new boards are the server's.)

import { parseSnippets, type SnippetSpan } from "./snippets.js";

export const BOARDS_DIR = ".snippets";

/** Whether `path` is a board file. */
export function isBoardPath(path: string | null | undefined): boolean {
  return !!path && path.startsWith(`${BOARDS_DIR}/`) && path.endsWith(".tex") && !path.slice(BOARDS_DIR.length + 1).includes("/");
}

/** `.snippets/sweep.tex` → `sweep`. */
export function boardName(path: string): string {
  return path.slice(BOARDS_DIR.length + 1).replace(/\.tex$/, "");
}

export function boardPath(name: string): string {
  return `${BOARDS_DIR}/${name}.tex`;
}

/** `base`, or `base 2`, `base 3`… : the first title not in `taken`. */
export function freeTitle(taken: string[], base: string): string {
  const have = new Set(taken.map((t) => t.toLowerCase()));
  if (!have.has(base.toLowerCase())) return base;
  for (let n = 2; ; n++) if (!have.has(`${base} ${n}`.toLowerCase())) return `${base} ${n}`;
}

const lines = (text: string) => text.split("\n");

/** A variant's lines, its \snippet line included, without blank lines at its end. */
function block(text: string, s: SnippetSpan): string[] {
  const l = lines(text).slice(s.line - 1, s.end);
  while (l.length > 1 && !l[l.length - 1].trim()) l.pop();
  return l;
}

/**
 * A copy of the variant `s` right after it, titled `title`. Returns the new text and the
 * line (from 1) of the copy's \snippet line.
 */
export function duplicateSnippet(text: string, s: SnippetSpan, title: string): { text: string; line: number } {
  const all = lines(text);
  const b = block(text, s);
  const head = b[0].replace(/\\snippet(\s*\[[^\]]*\])?\s*\{.*\}/, (_m, w: string | undefined) => `\\snippet${w ?? ""}{${title.replace(/[{}]/g, "")}}`);
  const copy = [head, ...b.slice(1)];
  const at = s.line - 1 + b.length; // 0-based index after the block's last non-blank line
  const out = [...all.slice(0, at), "", ...copy, ...all.slice(at)];
  return { text: out.join("\n"), line: at + 2 };
}

/** The text without variant `s`. */
export function deleteSnippet(text: string, s: SnippetSpan): string {
  const all = lines(text);
  return [...all.slice(0, s.line - 1), ...all.slice(s.end)].join("\n");
}

/** The text with only variant `keep`: the header and setup before the first \snippet stay. */
export function keepOnly(text: string, keep: SnippetSpan): string {
  const spans = parseSnippets(text);
  if (!spans.length) return text;
  const all = lines(text);
  const head = all.slice(0, spans[0].line - 1);
  const body = block(text, keep);
  const end = text.endsWith("\n") ? [""] : [];
  return [...head, ...body, ...end].join("\n");
}

/** The variant titled `title` (exact, then any case, then by number from 1). */
export function findSnippet(text: string, title: string): SnippetSpan | null {
  const spans = parseSnippets(text);
  const t = title.trim();
  return spans.find((s) => s.title === t) ?? spans.find((s) => s.title.toLowerCase() === t.toLowerCase()) ?? (/^\d+$/.test(t) ? spans[Number(t) - 1] ?? null : null);
}
