// Follows the open document's change feed (GET /documents/{id}/events) so the editor hears
// when main moves or a build ends, whoever caused it: an MCP tool call, another Claude, the
// CLI, SSH. Reconnects with backoff; the feed opens with the current head, so nothing missed
// while disconnected is lost.

import type { DocEvent } from "../shared/types.js";
import { ApiError, type Api } from "./api.js";

/** The server sends a keepalive every 20 s; silence this long means the connection is dead. */
const SILENCE_MS = 60_000;

export class DocWatch {
  private ctl: AbortController | null = null;
  private doc: string | null = null;

  constructor(
    private api: () => Api | null,
    private emit: (docId: string, ev: DocEvent) => void,
  ) {}

  /** Follows `docId` (or nothing), dropping the document followed before. */
  watch(docId: string | null) {
    if (docId === this.doc) return;
    this.ctl?.abort();
    this.ctl = null;
    this.doc = docId;
    if (docId) this.loop(docId, (this.ctl = new AbortController()));
  }

  private async loop(docId: string, ctl: AbortController) {
    let wait = 1000;
    while (!ctl.signal.aborted) {
      const a = this.api();
      if (!a) return;
      const conn = new AbortController();
      const stop = () => conn.abort();
      ctl.signal.addEventListener("abort", stop);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const alive = () => {
        clearTimeout(timer);
        timer = setTimeout(stop, SILENCE_MS);
      };
      try {
        alive();
        await a.followDocument(
          docId,
          (ev) => {
            alive();
            wait = 1000;
            if (ev.type !== "keepalive") this.emit(docId, ev);
          },
          conn.signal,
        );
      } catch (e) {
        // a server without the feed: nothing to follow (the manual reload still works)
        if (e instanceof ApiError && (e.status === 404 || e.status === 405)) return;
      } finally {
        clearTimeout(timer);
        ctl.signal.removeEventListener("abort", stop);
      }
      if (ctl.signal.aborted) return;
      await new Promise((r) => setTimeout(r, wait));
      wait = Math.min(wait * 2, 30_000);
    }
  }
}
