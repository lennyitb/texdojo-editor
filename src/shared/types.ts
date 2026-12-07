// Types shared by the main process, the preload bridge and the renderer.

export interface BuildSummary {
  id: string;
  commit: string;
  status: "running" | "ok" | "failed" | "timeout" | "error";
  started_at: string;
}

export interface DocumentInfo {
  id: string;
  slug: string;
  title: string;
  tags: string[];
  engine: string;
  main: string;
  head: string | null;
  created_at: string;
  updated_at: string;
  archived: boolean;
  last_editor: string | null;
  last_build: BuildSummary | null;
  last_good_build: BuildSummary | null;
  packages: string[];
  shell_escape: unknown;
  ssh: string | null;
}

export interface Version {
  commit: string;
  parents: string[];
  author: string;
  agent: string | null;
  session: string | null;
  message: string;
  time: string;
  tags: string[];
  build: unknown;
}

export interface Session {
  id: string;
  document: string;
  slug: string;
  identity: string;
  branch: string;
  base: string;
  last_commit: string | null;
  status: "active" | "review" | "merged" | "closed";
  started_at: string;
  last_active_at: string;
  ended_at: string | null;
  note: string | null;
}

/** A document opened for editing: text files as strings, everything else kept by main. */
export interface OpenedDocument {
  doc: DocumentInfo;
  commit: string;
  text: Record<string, string>;
  binary: string[];
}

export interface SaveResult {
  commit: string;
  committed: boolean;
  written: string[];
  deleted: string[];
}

export type StreamEvent =
  | { type: "started"; build_id?: string; commit?: string }
  | { type: "log"; stream: "stdout" | "stderr"; text: string }
  | { type: "done"; exit_code: number | null; timed_out: boolean; elapsed_ms: number }
  | { type: "error"; message: string };

export interface BuildOutputs {
  pdf: Uint8Array | null;
  synctex: string | null;
  log: string | null;
}

export interface Connection {
  url: string;
  connected: boolean;
  name?: string;
  error?: string;
}

/** What the preload script puts on window.texdojo. */
export interface Bridge {
  connection(): Promise<Connection>;
  login(url: string, token: string): Promise<Connection>;
  listDocuments(q?: string, archived?: boolean): Promise<DocumentInfo[]>;
  createDocument(req: { title: string; slug?: string; template?: string; engine?: string }): Promise<DocumentInfo>;
  updateDocument(id: string, patch: { title?: string; slug?: string; tags?: string[]; archived?: boolean }): Promise<DocumentInfo>;
  /** Saves a document's PDF, or its source as a zip or a folder, where the user picks. Null when cancelled. */
  exportDoc(id: string, what: "pdf" | "zip" | "folder", overrides?: Record<string, string>): Promise<string | null>;
  /** Starts dragging document files out of the window (call from dragstart). */
  dragOut(id: string, paths: string[], texts: Record<string, string>): void;
  /** The last kept PDF of a document, for thumbnails; null when it has none. */
  thumbnail(id: string): Promise<Uint8Array | null>;
  allSessions(status?: string): Promise<Session[]>;
  whoami(): Promise<{ id: string; name: string; kind: string } | null>;
  open(id: string): Promise<OpenedDocument>;
  pull(id: string): Promise<OpenedDocument>;
  save(id: string, files: Record<string, string>, deleted: string[], message?: string): Promise<SaveResult>;
  build(id: string, streamId: string): Promise<void>;
  outputs(id: string, main: string, rev?: string): Promise<BuildOutputs>;
  versions(id: string): Promise<Version[]>;
  diff(id: string, from: string, to: string): Promise<string>;
  sessions(id: string): Promise<Session[]>;
  openSession(id: string): Promise<Session>;
  sessionArchive(sid: string): Promise<Record<string, string>>;
  sessionEnd(sid: string): Promise<Session>;
  sessionMerge(sid: string): Promise<Session>;
  sessionDiscard(sid: string): Promise<Session>;
  agentAvailable(): Promise<boolean>;
  agentSend(sid: string, text: string, streamId: string): Promise<void>;
  onStream(cb: (streamId: string, ev: StreamEvent) => void): () => void;
  clipboardRead(): string;
  clipboardWrite(text: string): void;
  getPrefs(): Promise<Prefs>;
  setPrefs(p: Partial<Prefs>): Promise<Prefs>;
}

export interface Prefs {
  theme: "paper" | "terminal";
  lastDocument: string | null;
  latch: boolean;
  vimrc: string;
}
