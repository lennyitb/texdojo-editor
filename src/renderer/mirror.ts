// A selection made in the PDF preview shows in the editor in visual mode at once, without
// taking focus, so the chat can send it (see PdfPane.settle). These helpers are shared by the
// Electron renderer (app.ts) and the native editor page (web/editor-entry.ts).

import type { VimEngine } from "../vim/engine.js";
import type { Pos } from "../vim/types.js";
import type { EditorSelection } from "./chat.js";
import type { SourceSelection } from "./pdf.js";

/** Where the editor's visual selection was put by the PDF, to tell later whether it still is. */
export interface MirrorMark {
  file: string;
  anchor: Pos;
  cursor: Pos;
  mode: string;
  sel: SourceSelection;
}

/**
 * Whether the PDF may put its selection in this editor now: only in normal or visual mode, with
 * nothing half typed. Insert mode, a : line or a pending operator are left alone.
 */
export function canMirror(v: VimEngine): boolean {
  return (v.mode === "normal" || v.mode.startsWith("visual")) && !v.cmdline && !v.showcmd;
}

export function markOf(file: string, v: VimEngine, sel: SourceSelection): MirrorMark {
  return { file, anchor: { ...v.anchor }, cursor: { ...v.cursor }, mode: v.mode, sel };
}

/** Whether the editor still holds the selection the PDF put there, untouched. */
export function stillMirrored(m: MirrorMark | null, file: string | undefined, v: VimEngine | undefined): m is MirrorMark {
  if (!m || !v || file !== m.file || v.mode !== m.mode) return false;
  const same = (a: Pos, b: Pos) => a.line === b.line && a.ch === b.ch;
  return same(v.anchor, m.anchor) && same(v.cursor, m.cursor);
}

/** The source text of a range picked from the PDF (to inclusive, as vim holds it). */
export function rangeText(src: string, t: SourceSelection): string | null {
  const lines = src.split("\n").slice(t.from.line - 1, t.to.line);
  if (!lines.length) return null;
  if (t.mode === "visual-line") return lines.join("\n");
  if (lines.length === 1) return lines[0].slice(t.from.col, t.to.col + 1);
  lines[0] = lines[0].slice(t.from.col);
  lines[lines.length - 1] = lines[lines.length - 1].slice(0, t.to.col + 1);
  return lines.join("\n");
}

/**
 * What the chat knows of a PDF selection: the source lines, and (only when they are an
 * approximate match) the PDF's own text too, so Claude can tell what was meant.
 */
export function chatSelection(t: SourceSelection, src: string | null, unsaved: boolean): EditorSelection {
  return {
    file: t.file,
    from: t.from.line,
    to: t.to.line,
    text: (src != null && rangeText(src, t)) || "",
    unsaved,
    approximate: t.approximate || undefined,
    pdfText: t.approximate ? t.pdfText : undefined,
  };
}
