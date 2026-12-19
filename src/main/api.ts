// The TeX dojo HTTP API (docs/api.md in lennyitb/texdojo), from the main process. The token
// never leaves this process.

import { gunzipSync, gzipSync } from "node:zlib";
import type { AcceptMode, AgentRun, Board, BoardCreated, NewBoard, PromoteResult, SnippetBuild, DocEvent, DocumentInfo, RunEvent, RunTurn, FileChanges, FileOpsRequest, FileOpsResult, SaveResult, Session, UnwrapResult, StartRun, CheckAnswer, SuggestAnswer, WordScope, StreamEvent, Version, Volume } from "../shared/types.js";
import { readTar, writeTar, type TarEntry } from "./tar.js";

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public body?: unknown,
  ) {
    super(message);
  }
}

export class Api {
  constructor(
    public url: string,
    private token: string,
  ) {
    this.url = url.replace(/\/+$/, "");
  }

  async req(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set("Authorization", `Bearer ${this.token}`);
    const r = await fetch(this.url + path, { ...init, headers });
    if (!r.ok) {
      let msg = `${r.status} ${r.statusText}`;
      let body: unknown;
      try {
        body = await r.json();
        const e = (body as { error?: string }).error;
        if (e) msg = e;
      } catch {
        /* not json */
      }
      throw new ApiError(r.status, msg, body);
    }
    return r;
  }

  async json<T>(path: string, init: RequestInit = {}): Promise<T> {
    const r = await this.req(path, init);
    return (await r.json()) as T;
  }

  post<T>(path: string, body?: unknown): Promise<T> {
    return this.json<T>(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  }

  whoami() {
    return this.json<{ id: string; name: string; kind: string }>("/whoami");
  }

  listDocuments(q?: string, archived = false) {
    const qs = new URLSearchParams();
    if (q) qs.set("q", q);
    if (archived) qs.set("archived", "true");
    const s = qs.toString();
    return this.json<DocumentInfo[]>("/documents" + (s ? `?${s}` : ""));
  }

  createDocument(req: { title: string; slug?: string; template?: string; engine?: string }) {
    const body: Record<string, string> = { title: req.title };
    if (req.slug) body.slug = req.slug;
    if (req.template) body.template = req.template;
    if (req.engine) body.engine = req.engine;
    return this.post<DocumentInfo>("/documents", body);
  }

  updateDocument(id: string, patch: Record<string, unknown>) {
    return this.json<DocumentInfo>(`/documents/${enc(id)}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) });
  }

  allSessions(status?: string) {
    return this.json<Session[]>("/sessions" + (status ? `?status=${enc(status)}` : ""));
  }

  document(id: string) {
    return this.json<DocumentInfo>(`/documents/${enc(id)}`);
  }

  async archive(id: string, rev?: string): Promise<{ commit: string | null; entries: TarEntry[] }> {
    const r = await this.req(`/documents/${enc(id)}/archive` + (rev ? `?rev=${enc(rev)}` : ""));
    const commit = r.headers.get("x-texdojo-commit");
    const buf = Buffer.from(await r.arrayBuffer());
    return { commit, entries: readTar(gunzipSync(buf)) };
  }

  /**
   * One commit on main. `merge` lets the server merge a save from an older version (the
   * caller must pull after a merged save); `autosave` folds it into the rolling autosave commit.
   */
  async putFiles(id: string, base: string, files: TarEntry[], del: string[], message?: string, flags: { autosave?: boolean; merge?: boolean } = {}): Promise<SaveResult> {
    const sync = Buffer.from(JSON.stringify({ base, delete: del, message, ...flags }));
    const body = gzipSync(writeTar([{ path: ".texdojo/sync.json", data: sync }, ...files]));
    return this.json<SaveResult>(`/documents/${enc(id)}/files`, { method: "PUT", headers: { "Content-Type": "application/gzip" }, body });
  }

  /** POSTs and reads an ndjson event stream. */
  async stream(path: string, body: unknown, onEvent: (e: StreamEvent) => void, signal?: AbortSignal): Promise<void> {
    const r = await this.req(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}), signal });
    await readLines(r, (l) => onEvent(JSON.parse(l) as StreamEvent));
  }

  build(id: string, onEvent: (e: StreamEvent) => void) {
    return this.stream(`/documents/${enc(id)}/builds`, {}, onEvent);
  }

  /** A running build's log so far, then the rest as it comes; 404 once it ended. */
  async buildLog(id: string, buildId: string, onEvent: (e: StreamEvent) => void) {
    const r = await this.req(`/documents/${enc(id)}/builds/${enc(buildId)}/log`);
    await readLines(r, (l) => onEvent(JSON.parse(l) as StreamEvent));
  }

  /** A file from the latest build's output folder, or null when there is none. */
  async output(id: string, path: string): Promise<Buffer | null> {
    try {
      const r = await this.req(`/documents/${enc(id)}/output/${path.split("/").map(enc).join("/")}`);
      return Buffer.from(await r.arrayBuffer());
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return null;
      throw e;
    }
  }

  async pdf(id: string, rev?: string): Promise<Buffer | null> {
    try {
      const r = await this.req(`/documents/${enc(id)}/pdf` + (rev ? `?rev=${enc(rev)}` : ""));
      return Buffer.from(await r.arrayBuffer());
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return null;
      throw e;
    }
  }

  /** One snippet's cropped page of a snippet document's build (the head's by default). */
  async snippetPdf(id: string, page: number, rev?: string): Promise<Buffer> {
    const r = await this.req(`/documents/${enc(id)}/snippets/pdf?page=${page}` + (rev ? `&rev=${enc(rev)}` : ""));
    return Buffer.from(await r.arrayBuffer());
  }

  // ---- document classes
  /** Only the class routes: the renderer names the path, so it is checked here. */
  classApi(method: "GET" | "POST" | "DELETE", path: string, body?: unknown) {
    const ok = /^\/classes(\/[A-Za-z0-9._-]+)*$/.test(path) || path === "/specimens" || /^\/documents\/[A-Za-z0-9._-]+\/classes(\/update)?$/.test(path);
    if (!ok || path.includes("..")) throw new Error(`not a class path: ${path}`);
    if (method === "GET") return this.json<unknown>(path);
    if (method === "POST") return this.post<unknown>(path, body ?? {});
    return this.req(path, { method: "DELETE" }).then(() => null);
  }

  async specimenPdf(name: string, variant: string, specimen: string): Promise<Buffer | null> {
    try {
      const r = await this.req(`/classes/${enc(name)}/specimens/${enc(variant)}/${enc(specimen)}/pdf`);
      return Buffer.from(await r.arrayBuffer());
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return null;
      throw e;
    }
  }

  // ---- snippet boards (.snippets/<name>.tex)
  boards(id: string) {
    return this.json<Board[]>(`/documents/${enc(id)}/boards`);
  }

  newBoard(id: string, req: NewBoard, dryRun = false) {
    return this.post<BoardCreated>(`/documents/${enc(id)}/boards${dryRun ? "?dry_run=true" : ""}`, req);
  }

  deleteBoard(id: string, name: string) {
    return this.json<{ commit: string }>(`/documents/${enc(id)}/boards/${enc(name)}`, { method: "DELETE" });
  }

  buildBoard(id: string, name: string, onEvent: (e: StreamEvent) => void) {
    return this.stream(`/documents/${enc(id)}/boards/${enc(name)}/build`, {}, onEvent);
  }

  /** A board's last kept build (null when it has none) and its whole PDF and SyncTeX. */
  async boardBuild(id: string, name: string): Promise<{ build: SnippetBuild; pdf: Buffer | null; synctex: Buffer | null } | null> {
    const base = `/documents/${enc(id)}/boards/${enc(name)}`;
    let build: SnippetBuild;
    try {
      build = await this.json<SnippetBuild>(`${base}/build`);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return null;
      throw e;
    }
    const rev = `?rev=${enc(build.commit)}`;
    const get = (p: string) =>
      this.req(p)
        .then(async (r) => Buffer.from(await r.arrayBuffer()))
        .catch((e) => {
          if (e instanceof ApiError && e.status === 404) return null;
          throw e;
        });
    const [pdf, synctex] = await Promise.all([get(`${base}/pdf${rev}`), get(`${base}/synctex${rev}`)]);
    return { build, pdf, synctex };
  }

  /** One variant's cropped page of a board's last build. */
  async boardPagePdf(id: string, name: string, page: number): Promise<Buffer> {
    const r = await this.req(`/documents/${enc(id)}/boards/${enc(name)}/pdf?page=${page}`);
    return Buffer.from(await r.arrayBuffer());
  }

  promote(id: string, name: string, snippet: string, force = false) {
    return this.post<PromoteResult>(`/documents/${enc(id)}/boards/${enc(name)}/promote`, { snippet, force });
  }

  unwrap(id: string, path: string, text: string, from?: number, to?: number) {
    return this.post<UnwrapResult>(`/documents/${enc(id)}/unwrap`, { path, text, from, to });
  }

  fileOps(id: string, req: FileOpsRequest) {
    return this.post<FileOpsResult>(`/documents/${enc(id)}/files/ops`, req);
  }

  async fileChanges(id: string, since: string): Promise<FileChanges> {
    const r = await this.json<{ renamed?: [string, string][]; deleted?: string[] }>(`/documents/${enc(id)}/files?since=${enc(since)}`);
    return { renamed: r.renamed ?? [], deleted: r.deleted ?? [] };
  }

  spellCheck(id: string, words: string[]) {
    return this.post<CheckAnswer>(`/documents/${enc(id)}/spell/check`, { words });
  }
  spellSuggest(id: string, word: string) {
    return this.post<SuggestAnswer>(`/documents/${enc(id)}/spell/suggest`, { word });
  }
  spellAsk(id: string, word: string, sentence: string) {
    return this.post<{ word: string | null }>(`/documents/${enc(id)}/spell/ask`, { word, sentence });
  }
  spellWord(id: string, word: string, scope: WordScope, remove = false) {
    return this.post<{ commit?: string | null }>(`/documents/${enc(id)}/spell/words`, { word, scope, remove });
  }

  versions(id: string, limit = 50) {
    return this.json<Version[]>(`/documents/${enc(id)}/versions?limit=${limit}`);
  }

  async diff(id: string, from: string, to: string): Promise<string> {
    const r = await this.req(`/documents/${enc(id)}/diff?from=${enc(from)}&to=${enc(to)}`);
    return r.text();
  }

  sessions(id: string) {
    return this.json<Session[]>(`/documents/${enc(id)}/sessions`);
  }
  openSession(id: string) {
    return this.post<Session>(`/documents/${enc(id)}/sessions`);
  }
  async sessionArchive(sid: string): Promise<TarEntry[]> {
    const r = await this.req(`/sessions/${enc(sid)}/archive`);
    return readTar(gunzipSync(Buffer.from(await r.arrayBuffer())));
  }
  sessionEnd(sid: string) {
    return this.post<Session>(`/sessions/${enc(sid)}/end`);
  }
  sessionMerge(sid: string) {
    return this.post<Session>(`/sessions/${enc(sid)}/merge`);
  }
  sessionDiscard(sid: string) {
    return this.post<Session>(`/sessions/${enc(sid)}/discard`);
  }

  // ---------------------------------------------------------------- Claude runs

  /** "ready" with a stored credential, "no-credential" without, "unavailable" on an older server. */
  async agentStatus(): Promise<"ready" | "no-credential" | "unavailable"> {
    try {
      const c = await this.json<{ configured: boolean }>("/agent/credentials");
      return c.configured ? "ready" : "no-credential";
    } catch (e) {
      // agents that aren't the owner can't read the credential but may still run Claude
      if (e instanceof ApiError && e.status === 403) return "ready";
      return "unavailable";
    }
  }
  runs(docId: string, limit = 200) {
    return this.json<AgentRun[]>(`/agent/runs?document=${enc(docId)}&limit=${limit}`);
  }
  run(rid: string) {
    return this.json<AgentRun>(`/agent/runs/${enc(rid)}`);
  }
  startRun(docId: string, req: StartRun) {
    return this.post<AgentRun>(`/documents/${enc(docId)}/agent/runs`, req);
  }
  /** Reads a document's change feed (ndjson) until the server hangs up or `signal` aborts. */
  async followDocument(docId: string, onEvent: (e: DocEvent) => void, signal?: AbortSignal): Promise<void> {
    const r = await this.req(`/documents/${enc(docId)}/events`, { signal, headers: { Accept: "application/x-ndjson" } });
    await readLines(r, (l) => onEvent(JSON.parse(l) as DocEvent));
  }
  /** Reads a run's events (ndjson) from after `after` until the run ends or `signal` aborts. */
  async followRun(rid: string, after: number, onEvent: (e: RunEvent) => void, signal?: AbortSignal): Promise<void> {
    const r = await this.req(`/agent/runs/${enc(rid)}/events?after=${after}`, { signal, headers: { Accept: "application/x-ndjson" } });
    await readLines(r, (l) => onEvent(JSON.parse(l) as RunEvent));
  }
  runMessage(rid: string, text: string) {
    return this.post<{ queued: boolean }>(`/agent/runs/${enc(rid)}/messages`, { text });
  }
  async runInterrupt(rid: string) {
    await this.req(`/agent/runs/${enc(rid)}/interrupt`, { method: "POST" });
  }
  async runStop(rid: string) {
    await this.req(`/agent/runs/${enc(rid)}/stop`, { method: "POST" });
  }
  async runModel(rid: string, model?: string, effort?: string) {
    await this.req(`/agent/runs/${enc(rid)}/model`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model, effort }) });
  }
  runTitle(rid: string, title: string) {
    return this.post<AgentRun>(`/agent/runs/${enc(rid)}/title`, { title });
  }
  runAccept(rid: string, mode: AcceptMode) {
    return this.post<AgentRun>(`/agent/runs/${enc(rid)}/accept`, { mode });
  }
  runTurns(rid: string) {
    return this.json<RunTurn[]>(`/agent/runs/${enc(rid)}/turns`);
  }
  revertTurn(rid: string, turn: number) {
    return this.post<RunTurn>(`/agent/runs/${enc(rid)}/turns/${turn}/revert`);
  }

  async turnReviewed(rid: string, turn: number): Promise<void> {
    await this.req(`/agent/runs/${enc(rid)}/turns/${turn}/reviewed`, { method: "POST" });
  }

  /** Uploads files into a session's working copy (gzipped tar). */
  async putSessionFiles(sid: string, files: TarEntry[]): Promise<void> {
    await this.req(`/sessions/${enc(sid)}/files`, { method: "PUT", headers: { "Content-Type": "application/gzip" }, body: gzipSync(writeTar(files)) });
  }

  // ---------------------------------------------------------------- volumes

  volumes(docId: string) {
    return this.json<Volume[]>(`/documents/${enc(docId)}/volumes`);
  }
  /**
   * Attaches a volume for as long as this stream is open: the server sends what it needs
   * from the folder (`stat`, `list`, `read`) as ndjson, and `answerVolume` answers each.
   * Resolves when the stream ends.
   */
  async serveVolume(docId: string, name: string, onAsk: (a: VolumeAsk) => void, signal: AbortSignal): Promise<void> {
    const r = await this.req(`/documents/${enc(docId)}/volumes/${enc(name)}/serve`, { signal });
    await readLines(r, (l) => onAsk(JSON.parse(l) as VolumeAsk));
  }
  /** JSON for `stat` and `list`, the bytes for `read`, or an errno name such as ENOENT. */
  async answerVolume(docId: string, name: string, id: number, answer: { json: unknown } | { bytes: Buffer } | { error: string }) {
    const path = `/documents/${enc(docId)}/volumes/${enc(name)}/answers/${id}`;
    if ("error" in answer) await this.req(`${path}?error=${enc(answer.error)}`, { method: "POST" });
    else if ("json" in answer) await this.req(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(answer.json) });
    else await this.req(path, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: new Uint8Array(answer.bytes) });
  }
  async ejectVolume(docId: string, name: string) {
    await this.req(`/documents/${enc(docId)}/volumes/${enc(name)}`, { method: "DELETE" });
  }
}

/** A request from the server for something in an attached folder. */
export interface VolumeAsk {
  op: "hello" | "ping" | "stat" | "list" | "read";
  id?: number;
  path?: string;
  offset?: number;
  length?: number;
}

const enc = encodeURIComponent;

/** Calls `line` for each non-empty line of a streamed body. */
async function readLines(r: Response, line: (l: string) => void): Promise<void> {
  if (!r.body) return;
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const l = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (l) line(l);
    }
  }
  if (buf.trim()) line(buf.trim());
}
