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
  /** "snippets" for a snippet document (each \\snippet its own small page); "document" otherwise. Older servers leave it out. */
  kind?: string;
}

/** One snippet of a snippet document's build. */
export interface SnippetInfo {
  /** Line of its \\snippet command, from 1, and its last line. */
  line: number;
  end_line: number;
  title: string;
  /** Its page in the build's PDF, from 1; null when it made none. */
  page: number | null;
  bbox: [number, number, number, number] | null;
  /** Where the cropped page's top-left sits on the uncropped one, in points: SyncTeX positions are moved by it. */
  offset: [number, number] | null;
  errors: SnippetError[];
  /** On a board: the figure as it is in the document now (page 1, line 0), not a variant. */
  current?: boolean;
}

export interface SnippetError {
  file: string;
  line: number;
  message: string;
}

/** What a snippet document's build made of each snippet. */
export interface SnippetBuild {
  commit: string;
  snippets: SnippetInfo[];
  /** Errors outside any snippet: the preamble, the shared setup. */
  errors: SnippetError[];
  /** Things a board build wants said, e.g. the figure it is linked to was not found. */
  notes?: string[];
}

/** A snippet board: `.snippets/<name>.tex` in the document, variants of one figure. */
export interface Board {
  name: string;
  path: string;
  link: BoardLink | null;
  /** Variant titles, in file order. */
  snippets: string[];
}

/** The figure a board is for, as its header line records it. */
export interface BoardLink {
  file: string;
  label: string | null;
  env: string;
  /** Line of the figure's \\begin, from 1, when the board was made. */
  line: number;
  end_line?: number | null;
  hash: string;
  /** The variant last promoted into the figure. */
  promoted?: string | null;
}

/** POST /boards: from a figure's label, or the environment around `line` of `file`. */
export interface NewBoard {
  name?: string;
  label?: string;
  line?: number;
  end_line?: number;
  file?: string;
  /** No variants, only the link: the board builds just the figure as the document has it (Edit in place). */
  empty?: boolean;
}

export interface BoardCreated {
  board: Board;
  commit: string | null;
  text: string;
}

export interface PromoteResult {
  changes: { path: string; text: string }[];
  commit: string | null;
  message: string;
}

/** One step of POST /documents/{id}/files/ops. A path ending in / is a folder. */
export type FileOp =
  | { op: "move"; from: string; to: string }
  | { op: "delete"; path: string }
  | { op: "create"; path: string; text?: string }
  | { op: "restore"; path: string; rev: string };

export interface FileOpsRequest {
  ops: FileOp[];
  /** Rewrite \input, \includegraphics and the like that name a renamed file (the server's default). */
  update_refs?: boolean;
  /** The main file afterwards: needed to delete the main file. */
  main?: string;
  message?: string;
}

/** What one file operation did: one commit on main. */
export interface FileOpsResult {
  commit: string;
  committed: boolean;
  renamed: [string, string][];
  deleted: string[];
  created: string[];
  main: string;
  refs: { file: string; count: number }[];
}

/** GET /documents/{id}/files?since=: what happened to files between two versions. */
export interface FileChanges {
  renamed: [string, string][];
  deleted: string[];
}

/** POST /documents/{id}/unwrap: the joined text and how many line breaks went. */
export interface UnwrapResult {
  text: string;
  joined: number;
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
  /** Every file the commit changed is a snippet board (.snippets/); older servers leave it out. */
  boards_only?: boolean;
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
  /** Started for Claude runs (a chat). */
  agent?: boolean;
  /** The latest run in this session. */
  last_run?: string | null;
}

export type AcceptMode = "auto" | "manual";
export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface RunUsage {
  calls: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  web_searches: number;
  cost_usd: number;
}

/** A Claude run: one stretch of a chat, in the chat's session. */
export interface AgentRun {
  id: string;
  document: string;
  slug: string;
  session: string;
  requested_by: string;
  agent: string;
  model: string;
  effort: string | null;
  accept: AcceptMode;
  status: "queued" | "starting" | "running" | "done" | "stopped" | "limit" | "failed" | "interrupted";
  prompt: string;
  /** The chat's title (Claude's suggestion after the first reply, or a rename); null until then. */
  title?: string | null;
  turns: number;
  limits: { turns: number; minutes: number; tokens: number; usd: number };
  usage: RunUsage;
  error: string | null;
  started_at: string;
  ended_at: string | null;
  last_seq: number;
}

export interface RunTurn {
  turn: number;
  commit: string;
  status: "branch" | "merged" | "conflict" | "reverted";
  main_commit: string | null;
  at: string;
  /** "resolve": a turn TeX dojo started so Claude would resolve a clash with your edits. */
  kind?: "turn" | "resolve";
  /** A resolve turn: your main line it merged with, and the chat's version before it. */
  resolves_main?: string | null;
  resolves_tip?: string | null;
  paths?: string[];
  reviewed?: boolean;
}

/** An event of a run's transcript: `{seq, type, ...}` (docs/api.md in the server repo). */
export interface RunEvent {
  seq: number;
  type: string;
  at?: string;
  [k: string]: unknown;
}

export interface StartRun {
  prompt: string;
  model?: string;
  effort?: string;
  accept?: AcceptMode;
  /** A session id, or "new" for a fresh chat. */
  session?: string;
}

export interface Volume {
  name: string;
  /** Whether the editor serving it is connected now. */
  connected: boolean;
  /** Seconds since its editor went away (0 while connected). */
  idle_secs: number;
  /** What its top folder holds (folders end in `/`), for folders this window attached. */
  paths?: string[];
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
  written: string[] | number;
  deleted: string[] | number;
  /** The save started from an older version and the server merged it: pull to get the rest. */
  merged?: boolean;
  /** It replaced the open autosave commit instead of stacking a new one. */
  rolled?: boolean;
}

/** How a save goes to the server. */
export interface SaveOptions {
  /** An automatic save: folds into the rolling autosave commit. */
  autosave?: boolean;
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
  /** A snippet document's snippets in this build; null for other documents. */
  snippets?: SnippetBuild | null;
}

export interface Connection {
  url: string;
  connected: boolean;
  name?: string;
  error?: string;
}

/** A line of a document's change feed (docs/api.md in lennyitb/texdojo). */
/** Who started a build or looked at a page (servers before 2026-12 send no `by`). */
export interface BuildBy {
  /** An identity name: you, an MCP connection ("claude-code"), a chat's agent. */
  name?: string;
  /** Claude started it: an editor chat, an MCP connection, an agent's SSH session. */
  agent?: boolean;
  /** TeX dojo started it when an agent's work ended. */
  auto?: boolean;
  /** The chat (agent session) it came from. */
  session?: string;
  run?: string;
}

export type DocEvent =
  | { type: "head"; commit: string | null; editor?: string }
  | { type: "build"; build_id: string; commit: string; status: "running" | "ok" | "failed" | "timeout" | "error"; by?: BuildBy; on_main?: boolean; error?: string }
  | { type: "view"; by: BuildBy; commit?: string; page?: number; board?: string; snippet?: string }
  | { type: "board"; name: string; commit: string; ok: boolean }
  | { type: "keepalive" };

/** What the preload script puts on window.texdojo. */
/** One page to print: a PNG of it and its size in points (1/72 in). */
export interface PrintPage {
  png: Uint8Array;
  width: number;
  height: number;
}

// ---- document classes (docs/classes.md in lennyitb/texdojo)

export interface GithubLink {
  repo: string;
  url: string;
  /** in_sync, ahead, behind, conflict, error, syncing, read_only */
  state: string;
  can_push: boolean;
  last_sync?: string | null;
  detail?: string | null;
}

export interface ClassUse {
  document_id: string;
  slug: string;
  title: string;
  ref: string;
  commit: string | null;
}

export interface ClassVariant {
  name: string;
  /** base, options or patch */
  kind: string;
  options?: string;
  path?: string | null;
}

export interface ReleaseRequest {
  id: string;
  version: string;
  commit: string;
  requested_by: string;
  note: string;
  created_at: string;
}

export interface ClassInfo {
  name: string;
  document_id: string;
  title: string;
  head: string | null;
  updated_at: string;
  releases: string[];
  github: GithubLink | null;
  used_by: ClassUse[];
  specimens: string[];
  variants: ClassVariant[];
  release_requests?: ReleaseRequest[];
}

export interface SpecimenInfo {
  name: string;
  title: string;
  description: string;
  /** builtin, or the document it comes from */
  source: string;
}

export interface SpecimenProblem {
  page: number | null;
  /** file:line in the class (twocol.cls:120) or the specimen */
  at: string | null;
  message: string;
}

export interface SpecimenResult {
  specimen: string;
  variant: string;
  commit: string;
  ok: boolean;
  pages: number;
  seconds: number;
  errors: SpecimenProblem[];
  warnings: SpecimenProblem[];
  boxes: SpecimenProblem[];
  /** Parts of the specimen left out because they failed in this class (older servers: missing). */
  skipped?: SpecimenProblem[];
  built_at: string;
}

export interface DocClass {
  name: string;
  ref: string;
  commit: string | null;
  latest: string | null;
  found: boolean;
}

/** The class API calls the renderer may make: method and path under the server. */
export type ClassCall = { method: "GET" | "POST" | "DELETE"; path: string; body?: unknown };

export interface Bridge {
  connection(): Promise<Connection>;
  login(url: string, token: string): Promise<Connection>;
  listDocuments(q?: string, archived?: boolean): Promise<DocumentInfo[]>;
  createDocument(req: { title: string; slug?: string; template?: string; engine?: string }): Promise<DocumentInfo>;
  updateDocument(id: string, patch: { title?: string; slug?: string; tags?: string[]; archived?: boolean }): Promise<DocumentInfo>;
  /** Asks for a local folder and reads which of its files would be copied. */
  pickFolder(): Promise<FolderScan | null>;
  /** Makes a document from a local folder's files. */
  createFromFolder(req: { title: string; slug?: string; engine?: string }, dir: string, main: string | null): Promise<DocumentInfo>;
  /** Saves a document's PDF, or its source as a zip or a folder, where the user picks. Null when cancelled. */
  exportDoc(id: string, what: "pdf" | "zip" | "folder", overrides?: Record<string, string>): Promise<string | null>;
  /** Saves one snippet's cropped page (page from 1) as a PDF where the user picks. Null when cancelled. */
  /** Saves one snippet's cropped page (of a board's last build when `board` is set). */
  exportSnippet(id: string, page: number, name: string, board?: string): Promise<string | null>;
  /** Puts a PNG on the clipboard. */
  copyImage(png: Uint8Array): Promise<void>;
  /** Shows the PDF preview's context menu; resolves with the chosen item's id, or null. */
  previewMenu(m: PreviewMenu): Promise<PreviewMenuItem | null>;
  /** Appends text to a file of another document (made if missing), as one commit. */
  appendToDocument(id: string, path: string, text: string): Promise<{ commit: string }>;
  /** Snippet boards of a document (`.snippets/*.tex`). */
  boards(id: string): Promise<Board[]>;
  /** A document-class API call (paths under /classes, /specimens, /documents/{id}/classes). */
  classApi<T = unknown>(call: ClassCall): Promise<T>;
  /** A built specimen's PDF, or null when it was never built. */
  specimenPdf(name: string, variant: string, specimen: string): Promise<Uint8Array | null>;
  /** Makes a board (commits it); with dryRun only says what it would make. */
  newBoard(id: string, req: NewBoard, dryRun?: boolean): Promise<BoardCreated>;
  deleteBoard(id: string, name: string): Promise<{ commit: string }>;
  /** Builds a board of the saved head; its log comes to the stream `streamId`. */
  buildBoard(id: string, name: string, streamId: string): Promise<void>;
  /** A board's last kept build: its PDF, SyncTeX and snippets (all null when it has none). */
  boardOutputs(id: string, name: string): Promise<BuildOutputs>;
  promote(id: string, name: string, snippet: string, force?: boolean): Promise<PromoteResult>;
  /** Joins hard-wrapped prose lines of a .tex file's text (lines from..to, 1-based; all when left out). Saves nothing. */
  unwrap(id: string, path: string, text: string, from?: number, to?: number): Promise<UnwrapResult>;
  /** Renames, deletes and creates files as one commit on main (the server works on its own copy). */
  fileOps(id: string, req: FileOpsRequest): Promise<FileOpsResult>;
  /** Files renamed and deleted on main since `since` (a commit). */
  fileChanges(id: string, since: string): Promise<FileChanges>;
  /** The words of `words` that are misspelled (or British) in this document. */
  spellCheck(id: string, words: string[]): Promise<CheckAnswer>;
  spellSuggest(id: string, word: string): Promise<SuggestAnswer>;
  /** Claude's pick for a misspelling in its sentence; null when it has none. */
  spellAsk(id: string, word: string, sentence: string): Promise<{ word: string | null }>;
  /** Adds a word to (or with `remove` takes it off) the document's or the person's words. */
  spellWord(id: string, word: string, scope: WordScope, remove?: boolean): Promise<{ commit?: string | null }>;
  /** The right-click menu on a misspelled word, at the mouse. */
  spellMenu(m: SpellMenu): Promise<SpellMenuItem | null>;
  /** Opens the system print dialog for pages drawn by the renderer; false if cancelled. */
  print(title: string, pages: PrintPage[]): Promise<boolean>;
  /** Starts dragging document files out of the window (call from dragstart). */
  dragOut(id: string, paths: string[], texts: Record<string, string>): void;
  /** The last kept PDF of a document, for thumbnails; null when it has none. */
  thumbnail(id: string): Promise<Uint8Array | null>;
  allSessions(status?: string): Promise<Session[]>;
  whoami(): Promise<{ id: string; name: string; kind: string } | null>;
  /** Brings forward the window that has `id` open, if another window has it; says whether one did. */
  focusIfOpen(id: string): Promise<boolean>;
  open(id: string): Promise<OpenedDocument>;
  pull(id: string): Promise<OpenedDocument>;
  /** Follows a document's change feed (null stops); its events come to `onDocEvent`. */
  watch(id: string | null): void;
  onDocEvent(cb: (docId: string, ev: DocEvent) => void): () => void;
  save(id: string, files: Record<string, string>, deleted: string[], message?: string, opts?: SaveOptions): Promise<SaveResult>;
  build(id: string, streamId: string): Promise<void>;
  /** Follows a running build's log (anyone's), as stream events; rejects once it has ended. */
  buildLog(id: string, buildId: string, streamId: string): Promise<void>;
  outputs(id: string, main: string, rev?: string): Promise<BuildOutputs>;
  versions(id: string): Promise<Version[]>;
  diff(id: string, from: string, to: string): Promise<string>;
  sessions(id: string): Promise<Session[]>;
  openSession(id: string): Promise<Session>;
  sessionArchive(sid: string): Promise<Record<string, string>>;
  sessionEnd(sid: string): Promise<Session>;
  sessionMerge(sid: string): Promise<Session>;
  sessionDiscard(sid: string): Promise<Session>;
  /** Whether the server runs Claude and has a credential: "ready", "no-credential" or "unavailable". */
  agentStatus(): Promise<"ready" | "no-credential" | "unavailable">;
  runs(docId: string): Promise<AgentRun[]>;
  run(rid: string): Promise<AgentRun>;
  startRun(docId: string, req: StartRun): Promise<AgentRun>;
  /** Streams a run's events after `after` to `streamId` until it ends or `unfollowRun`. */
  followRun(rid: string, after: number, streamId: string): Promise<void>;
  unfollowRun(streamId: string): void;
  runMessage(rid: string, text: string): Promise<{ queued: boolean }>;
  runInterrupt(rid: string): Promise<void>;
  runStop(rid: string): Promise<void>;
  runModel(rid: string, model?: string, effort?: string): Promise<void>;
  runAccept(rid: string, mode: AcceptMode): Promise<AgentRun>;
  /** Renames the run's chat (every run of its session). */
  runTitle(rid: string, title: string): Promise<AgentRun>;
  runTurns(rid: string): Promise<RunTurn[]>;
  revertTurn(rid: string, turn: number): Promise<RunTurn>;
  turnReviewed(rid: string, turn: number): Promise<void>;
  /** A PDF of any version (a turn's commit), or null when it has none. */
  pdfAt(docId: string, rev: string): Promise<Uint8Array | null>;
  /** Copies files from disk into the document as one commit (or into a chat's session). */
  addFiles(docId: string, paths: string[], sessionId?: string): Promise<{ added: string[]; commit?: string }>;
  /** Asks for files or folders to add; empty when cancelled. */
  pickFiles(): Promise<string[]>;
  /** Disk path of a dropped File (Electron's webUtils). */
  pathForFile(f: File): string;
  volumes(docId: string): Promise<Volume[]>;
  /** Picks a folder and attaches it read-only; null when cancelled. */
  attachVolume(docId: string, path?: string): Promise<Volume | null>;
  ejectVolume(docId: string, name: string): Promise<void>;
  /** Volume changes pushed by main: the document's current volumes. */
  onVolumes(cb: (docId: string, vols: Volume[]) => void): () => void;
  /** A macOS notification when the window is in the background. */
  notify(title: string, body: string): void;
  onStream(cb: (streamId: string, ev: StreamEvent | RunEvent) => void): () => void;
  clipboardRead(): string;
  clipboardWrite(text: string): void;
  getPrefs(): Promise<Prefs>;
  setPrefs(p: Partial<Prefs>): Promise<Prefs>;
  /** Auto updates: where they stand, a check now, the GitHub token, and restarting into a downloaded one. */
  updateState(): Promise<UpdateState>;
  checkForUpdates(): Promise<UpdateState>;
  /** Stores the token encrypted with the keychain (empty removes it), then checks. */
  setUpdateToken(token: string): Promise<UpdateState>;
  hasUpdateToken(): Promise<boolean>;
  /** Saves unsaved work, quits, installs the update and reopens. False if a failed save kept the app open. */
  installUpdate(): Promise<boolean>;
  onUpdate(cb: (s: UpdateState) => void): () => void;
}

export interface UpdateState {
  /**
   * disabled: not the packaged app; no-token: needs a GitHub token in Settings; idle: not checked yet;
   * none: up to date; downloading; ready: downloaded, installs on quit; error: see message.
   */
  phase: "disabled" | "no-token" | "idle" | "checking" | "none" | "downloading" | "ready" | "error";
  /** This app's version. */
  current: string;
  /** The newer version being downloaded or ready. */
  version?: string;
  percent?: number;
  message?: string;
  checkedAt?: number;
}

/** Light is the paper theme, dark the terminal one; system follows macOS. */
export type ThemePref = "light" | "dark" | "system";

export interface Prefs {
  theme: ThemePref;
  lastDocument: string | null;
  latch: boolean;
  vimrc: string;
  /** Letters for easymotion jump labels, best first (the nearest targets get the first ones). */
  labelKeys: string;
  /** Save on its own a second or two after each pause. */
  autosave: boolean;
  /** stable: full releases only; test: also prereleases (v0.3.0-beta.1 and the like). */
  updateChannel: "stable" | "test";
  /** Milliseconds after ␣ before the leader overlay lists the next keys; 0 never shows it. */
  leaderDelay: number;
  /** j/k move by screen lines and gj/gk by file lines (a count or an operator keeps j/k on file lines). */
  displayJk: boolean;
  /** vim's scrolloff: screen lines kept between the cursor and the edges of the view. */
  scrolloff: number;
  /** Spell checking reads the words of % comments too. */
  spellComments: boolean;
}

export interface FolderScan {
  dir: string;
  files: { path: string; size: number }[];
  /** .tex files with a \documentclass, likeliest main file first. */
  mains: string[];
  skipped: { path: string; why: string }[];
  bytes: number;
  engine: "lualatex" | "xelatex" | "pdflatex" | null;
}

/** What the PDF preview's context menu is shown for. */
export interface PreviewMenu {
  /** The selection, shortened for the Look Up item; "" when nothing is selected. */
  selection: string;
  /** Claude can be asked here (the server runs it and a document is open). */
  canAsk: boolean;
}

/** Items of the preview's menu that the page acts on (Look Up and Speech are done natively). */
export type PreviewMenuItem = "copy" | "copy-source" | "show" | "ask" | "search";

/** POST /documents/{id}/spell/check: the words the checker doesn't know. */
export interface CheckAnswer {
  /** False when the server has no checker (no aspell): nothing gets marked. */
  available: boolean;
  /** `british`: a British spelling, with its American one. */
  unknown: { word: string; british?: string }[];
}
/** POST /documents/{id}/spell/suggest. */
export interface SuggestAnswer {
  suggestions: string[];
  british?: string;
}
/** The document's words (texdojo.toml [spell] words) or the person's own, for every document. */
export type WordScope = "document" | "personal";

/** What the right-click menu on a misspelled word offers; it answers with an item's id. */
export interface SpellMenu {
  word: string;
  british?: string;
  /** The first few suggestions; their ids are "s0", "s1", … */
  suggestions: string[];
  canAsk: boolean;
}
export type SpellMenuItem = `s${number}` | "ask" | "add-document" | "add-personal" | "ignore";
