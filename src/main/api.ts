// The TeX dojo HTTP API (docs/api.md in lennyitb/texdojo), from the main process. The token
// never leaves this process.

import { gunzipSync, gzipSync } from "node:zlib";
import type { DocumentInfo, SaveResult, Session, StreamEvent, Version } from "../shared/types.js";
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

  async putFiles(id: string, base: string, files: TarEntry[], del: string[], message?: string): Promise<SaveResult> {
    const sync = Buffer.from(JSON.stringify({ base, delete: del, message }));
    const body = gzipSync(writeTar([{ path: ".texdojo/sync.json", data: sync }, ...files]));
    return this.json<SaveResult>(`/documents/${enc(id)}/files`, { method: "PUT", headers: { "Content-Type": "application/gzip" }, body });
  }

  /** POSTs and reads an ndjson event stream. */
  async stream(path: string, body: unknown, onEvent: (e: StreamEvent) => void, signal?: AbortSignal): Promise<void> {
    const r = await this.req(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}), signal });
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
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) onEvent(JSON.parse(line) as StreamEvent);
      }
    }
    if (buf.trim()) onEvent(JSON.parse(buf) as StreamEvent);
  }

  build(id: string, onEvent: (e: StreamEvent) => void) {
    return this.stream(`/documents/${enc(id)}/builds`, {}, onEvent);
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

  /**
   * The server-side agent (Claude Agent SDK running next to the session container). Not in
   * the server yet: this probes for it so the panel can say so instead of failing.
   */
  async agentAvailable(): Promise<boolean> {
    try {
      await this.req("/agent");
      return true;
    } catch {
      return false;
    }
  }
  agentSend(sid: string, text: string, onEvent: (e: StreamEvent) => void) {
    return this.stream(`/sessions/${enc(sid)}/agent`, { message: text }, onEvent);
  }
}

const enc = encodeURIComponent;
