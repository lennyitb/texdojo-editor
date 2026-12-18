// When a chat's turn builds its own branch, the preview can show that build as "Claude's draft".
// With accept edits on, the turn merges into main by itself when it ends, so the draft is only
// news when the owner changed something since the turn began (the merge may then wait on them).
// Otherwise the preview stays on the latest build of main.

/**
 * Whether to skip showing a turn's draft build. `accept` is the chat's mode now, `turnStarted`
 * the turn's started_at, `editedAt` when the owner last changed text in this window (ms, 0 never).
 */
export function skipDraft(accept: string | null | undefined, turnStarted: string | null | undefined, editedAt: number): boolean {
  if (accept !== "auto") return false;
  const started = Date.parse(turnStarted ?? "");
  if (!Number.isFinite(started)) return false;
  return editedAt < started;
}
