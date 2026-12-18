// The Claude panel: many chats per document, each its own session and branch on the server.
// A chat is one or more runs in the same session; the panel follows every live run so merged
// turns reach the editor even when another chat is on screen.

import type { AcceptMode, AgentRun, Bridge, RunEvent, Session } from "../shared/types.js";
import { EFFORTS, MODELS } from "../shared/models.js";
import { renderMarkdown } from "./markdown.js";

const LIVE = new Set(["queued", "starting", "running"]);

type Item =
  | { kind: "user"; text: string }
  | { kind: "text"; text: string }
  | { kind: "tool"; id: string; name: string; summary: string; input: unknown; result?: string; error?: boolean; open?: boolean }
  | { kind: "turn"; run: string; turn: number; /** Counted across the chat's runs. */ n: number; commit: string; build?: string; status: "branch" | "merged" | "conflict" | "reverted" | "deferred"; paths?: string[]; resolve?: Resolution }
  | { kind: "note"; text: string; error?: boolean; /** A failed build Claude wasn't told about: what "Fix it" sends. */ fix?: string };

/** A resolve turn: Claude merged your edits with its clashing turn. */
export interface Resolution {
  /** Your main line it merged with, and the chat's clashing version. */
  main: string;
  tip: string;
  paths: string[];
  reviewed: boolean;
}

export type TurnItem = Extract<Item, { kind: "turn" }>;

/** Tools that write a file, whose path shows which files a running turn touches. */
const WRITERS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);

export interface Chat {
  session: string;
  runs: AgentRun[]; // oldest first
  items: Item[];
  seq: Map<string, number>; // last event seen, by run
  turnsSeen: Map<string, number>; // commits seen, by run (turn numbers)
  busy: boolean; // Claude is in a turn
  model: string;
  effort: string;
  accept: AcceptMode;
  /** A resolve run has started: its next turn is the resolution. */
  resolving: Omit<Resolution, "reviewed"> | null;
  /** Files the turn in progress has written to (relative paths). */
  touched: Set<string>;
}

export interface ChatHost {
  td: Bridge;
  doc(): { id: string; title: string } | null;
  message(text: string, kind?: "info" | "error"): void;
  /** Pull main into the editor, keeping unsaved edits. */
  pull(): Promise<void>;
  /** Saves unsaved edits now (when autosave is on), so the server has what is on screen. */
  flush(): Promise<unknown>;
  /** Shows a version's PDF under a banner, or null to go back to the document's PDF. */
  showTurnPdf(rev: string | null, banner?: string): Promise<void>;
  showDiff(title: string, diff: string): void;
  review(session: Session): void;
  focusSource(): void;
  render(): void;
  /** Sends what is in the chat box (the Send button). */
  sendBox(): void;
  /** The paperclip: attach a folder read-only for Claude to read. */
  attach(): void;
  /** Focus back to the chat box (after the chats menu closes). */
  focusBox(): void;
}

const h = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...kids: (Node | string | null | undefined | false)[]) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    else if (k === "class") el.className = String(v);
    else if (k === "text") el.textContent = String(v);
    else el.setAttribute(k, String(v));
  }
  for (const c of kids) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
};

/** One line saying what a tool call does, for the collapsed view. */
export function toolSummary(name: string, input: unknown): string {
  const i = (input ?? {}) as Record<string, unknown>;
  const s = (v: unknown) => (typeof v === "string" ? v : "");
  const first = (t: string) => t.split("\n")[0];
  let what = "";
  if (name === "Bash") what = first(s(i.command));
  else if (["Read", "Write", "Edit", "MultiEdit", "NotebookEdit"].includes(name)) what = s(i.file_path) || s(i.notebook_path);
  else if (name === "Grep" || name === "Glob") what = s(i.pattern) + (s(i.path) ? ` in ${s(i.path)}` : "");
  else if (name === "WebSearch") what = s(i.query);
  else if (name === "TodoWrite") what = `${Array.isArray(i.todos) ? i.todos.length : 0} items`;
  else if (name === "Task" || name === "Agent") what = s(i.description);
  else {
    const j = JSON.stringify(input);
    what = j && j !== "{}" ? j : "";
  }
  what = what.replace(/^\/work\//, "");
  return what.length > 140 ? what.slice(0, 139) + "…" : what;
}

function resultText(c: unknown): string {
  if (typeof c === "string") return c;
  if (Array.isArray(c)) return c.map((b) => (b && typeof b === "object" && "text" in b ? String((b as { text: unknown }).text) : "")).join("");
  return "";
}

/** Folds one run event into a chat's items. Returns what the panel should do about it. */
export function applyEvent(c: Chat, run: string, ev: RunEvent): "merged" | "reverted" | "done" | "resolved" | null {
  const items = c.items;
  switch (ev.type) {
    case "user":
      items.push({ kind: "user", text: String(ev.text ?? "") });
      c.busy = true;
      return null;
    case "sdk": {
      const m = ev.message as { type?: string; message?: { content?: unknown } } | undefined;
      const content = m?.message?.content;
      if (!m || !Array.isArray(content)) return null;
      for (const b of content as Record<string, unknown>[]) {
        if (m.type === "assistant" && b.type === "text" && String(b.text ?? "").trim()) items.push({ kind: "text", text: String(b.text) });
        else if (m.type === "assistant" && b.type === "tool_use") {
          items.push({ kind: "tool", id: String(b.id), name: String(b.name), summary: toolSummary(String(b.name), b.input), input: b.input });
          const p = (b.input as { file_path?: unknown } | undefined)?.file_path;
          if (WRITERS.has(String(b.name)) && typeof p === "string") c.touched.add(p.replace(/^\/work\//, ""));
        }
        else if (m.type === "user" && b.type === "tool_result") {
          const t = items.find((x): x is Extract<Item, { kind: "tool" }> => x.kind === "tool" && x.id === b.tool_use_id);
          if (t) {
            t.result = resultText(b.content);
            t.error = !!b.is_error;
          }
        }
        // thinking blocks stay hidden
      }
      return null;
    }
    case "notice": {
      // TeX dojo told Claude a build it started failed (mid-turn), or keeps it here for you
      if (ev.kind !== "build_failed") return null;
      const text = String(ev.text ?? "A build failed");
      const told = !!ev.told_claude;
      items.push({ kind: "note", text: told ? `${text} (Claude was told)` : text, error: true, fix: told ? undefined : `${text} Please fix it and build again.` });
      return null;
    }
    case "turn_end":
      c.busy = false;
      c.touched.clear();
      if (ev.interrupted) items.push({ kind: "note", text: "Interrupted" });
      return null;
    case "commit": {
      const n = (c.turnsSeen.get(run) ?? 0) + 1;
      c.turnsSeen.set(run, n);
      const resolve = c.resolving ? { ...c.resolving, reviewed: false } : undefined;
      c.resolving = null;
      items.push({ kind: "turn", run, turn: n, n: items.filter((x) => x.kind === "turn").length + 1, commit: String(ev.commit), status: "branch", resolve });
      return null;
    }
    case "build": {
      const t = [...items].reverse().find((x): x is Extract<Item, { kind: "turn" }> => x.kind === "turn" && x.commit === ev.commit);
      if (t && ev.status !== "started") t.build = String(ev.status);
      return null;
    }
    case "merge": {
      const turns = items.filter((x): x is Extract<Item, { kind: "turn" }> => x.kind === "turn" && x.run === run);
      if (ev.status === "merged") {
        const ns = (ev.turns as number[] | undefined) ?? [];
        for (const t of turns) if (ns.includes(t.turn) || (!ns.length && t.status !== "reverted")) t.status = "merged";
        return "merged";
      }
      const last = turns[turns.length - 1];
      if (ev.status === "conflict" && last) {
        last.status = "conflict";
        last.paths = (ev.paths as string[] | undefined) ?? [];
      } else if (ev.status === "deferred" && last) last.status = "deferred";
      else if (ev.status === "error") items.push({ kind: "note", text: `Could not merge: ${String(ev.message ?? "")}`, error: true });
      return null;
    }
    case "resolve": {
      const paths = ((ev.paths as string[] | undefined) ?? []).join(", ");
      switch (ev.status) {
        case "queued":
          items.push({ kind: "note", text: `You changed the same lines of ${paths} during this turn. Claude resolves the clash next, keeping your text where the two disagree.` });
          return null;
        case "started":
          // on the resolve run itself (the clashing run names it with `run` instead)
          if (ev.run === undefined) {
            c.resolving = { main: String(ev.main ?? ""), tip: String(ev.tip ?? ""), paths: (ev.paths as string[] | undefined) ?? [] };
            c.busy = true;
            items.push({ kind: "note", text: `Resolving the clash with your edits in ${paths}${Number(ev.attempt) > 1 ? " (second try)" : ""}…` });
          }
          return null;
        case "merged":
          // the clashing turns went into main with the resolution
          for (const t of items) if (t.kind === "turn" && t.status === "conflict") t.status = "merged";
          return "resolved";
        case "failed":
          c.resolving = null;
          items.push({ kind: "note", text: `Claude left conflict markers in ${paths}`, error: true });
          return null;
        case "gave_up":
          items.push({ kind: "note", text: `Claude couldn't resolve the clash in ${paths} after two tries: the turn waits for review`, error: true });
          return null;
        case "error":
          items.push({ kind: "note", text: `Could not start resolving the clash: ${String(ev.message ?? "")}`, error: true });
          return null;
      }
      return null;
    }
    case "revert": {
      const t = items.find((x): x is Extract<Item, { kind: "turn" }> => x.kind === "turn" && x.run === run && x.turn === ev.turn);
      if (t) t.status = "reverted";
      return "reverted";
    }
    case "limit":
      items.push({ kind: "note", text: `Stopped at the run's ${String(ev.limit)} limit`, error: true });
      return null;
    case "title":
      for (const r of c.runs) r.title = String(ev.title ?? "") || null;
      return null;
    case "error":
      items.push({ kind: "note", text: String(ev.message ?? "error"), error: true });
      return null;
    case "done":
      c.busy = false;
      if (ev.status && ev.status !== "done") items.push({ kind: "note", text: `Run ${String(ev.status)}`, error: ev.status === "failed" });
      return "done";
    default:
      return null;
  }
}

function newChat(session: string, run?: AgentRun): Chat {
  return {
    session,
    runs: run ? [run] : [],
    items: [],
    seq: new Map(),
    turnsSeen: new Map(),
    busy: false,
    model: run?.model ?? "",
    effort: run?.effort ?? "",
    accept: run?.accept ?? "auto",
    resolving: null,
    touched: new Set(),
  };
}

export class ChatPanel {
  chats: Chat[] = [];
  /** The chat on screen; null shows the list (and the box starts a new chat). */
  current: Chat | null = null;
  status: "ready" | "no-credential" | "unavailable" = "unavailable";
  /** Settings for the next new chat. */
  draft = { model: "", effort: "", accept: "auto" as AcceptMode };
  private following = new Map<string, string>(); // run id -> stream id
  private handlers = new Map<string, (ev: RunEvent) => void>();
  private seq = 0;
  private docId: string | null = null;

  constructor(private host: ChatHost) {
    host.td.onStream((id, ev) => this.handlers.get(id)?.(ev as RunEvent));
  }

  get td() {
    return this.host.td;
  }

  /** The chat's latest run. */
  last(c: Chat | null = this.current): AgentRun | null {
    return c && c.runs.length ? c.runs[c.runs.length - 1] : null;
  }
  live(c: Chat | null = this.current): AgentRun | null {
    const r = this.last(c);
    return r && LIVE.has(r.status) ? r : null;
  }

  /** Loads the document's chats: its runs, grouped by session. */
  async load(docId: string) {
    if (docId !== this.docId) {
      for (const sid of this.following.values()) this.td.unfollowRun(sid);
      this.following.clear();
      this.chats = [];
      this.current = null;
      this.docId = docId;
    }
    this.status = await this.td.agentStatus();
    if (this.status === "unavailable") return this.host.render();
    let runs: AgentRun[];
    try {
      runs = await this.td.runs(docId);
    } catch (e) {
      this.host.message(`Could not list chats: ${(e as Error).message}`, "error");
      return;
    }
    if (docId !== this.docId) return;
    const by = new Map<string, AgentRun[]>();
    for (const r of [...runs].reverse()) (by.get(r.session) ?? by.set(r.session, []).get(r.session)!).push(r);
    for (const [sid, rs] of by) {
      let c = this.chats.find((x) => x.session === sid);
      if (!c) {
        c = newChat(sid, rs[rs.length - 1]);
        this.chats.push(c);
      }
      c.runs = rs;
      const l = rs[rs.length - 1];
      c.accept = l.accept;
      if (LIVE.has(l.status)) this.follow(c, l);
    }
    this.sort();
    this.host.render();
  }

  private sort() {
    const t = (c: Chat) => Date.parse(this.last(c)?.started_at ?? "") || 0;
    this.chats.sort((a, b) => t(b) - t(a));
  }

  /** Opens a chat: replays the runs not yet seen, then follows a live one. */
  async open(c: Chat | null) {
    this.current = c;
    this.host.render();
    if (!c) return;
    for (const r of c.runs) {
      if (this.following.has(r.id)) continue;
      if (c.seq.has(r.id) && !LIVE.has(r.status)) continue;
      await this.follow(c, r);
    }
  }

  /** Follows a run's events into its chat (replaying from the last one seen). */
  private follow(c: Chat, r: AgentRun): Promise<void> {
    if (this.following.has(r.id)) return Promise.resolve();
    const sid = `run${++this.seq}`;
    this.following.set(r.id, sid);
    let replaying = !LIVE.has(r.status);
    this.handlers.set(sid, (ev) => {
      if (typeof ev.seq === "number") {
        if (ev.seq <= (c.seq.get(r.id) ?? 0)) return;
        c.seq.set(r.id, ev.seq);
      }
      const what = applyEvent(c, r.id, ev);
      if (ev.type === "status" && typeof ev.status === "string") r.status = ev.status as AgentRun["status"];
      if (ev.type === "usage") r.usage = ev as unknown as AgentRun["usage"];
      // like the CLI: a run ends when Claude's turn is over and nothing waits, so it frees its
      // slot; the chat's next message starts a new run that resumes the conversation
      if (!replaying && ev.type === "turn_end" && ev.idle !== false && LIVE.has(r.status)) {
        setTimeout(() => {
          if (!c.busy && LIVE.has(r.status)) this.td.runStop(r.id).catch(() => {});
        }, 1500);
      }
      if (ev.type === "done") {
        r.status = (String(ev.status ?? "done") as AgentRun["status"]) ?? "done";
        if (!replaying) this.ended(c, r);
      }
      if (!replaying && (what === "merged" || what === "reverted")) this.host.pull().catch(() => {});
      // the clashing run hands over to a resolve run in this chat: follow that one too
      if (!replaying && ev.type === "resolve" && ev.status === "started" && typeof ev.run === "string") this.adopt(c, ev.run).catch(() => {});
      if (!replaying && what === "resolved") {
        const t = this.latestResolution(c);
        const say = () => this.host.message(`Claude merged your edits with its turn${t ? ` in ${t.resolve!.paths.join(", ")}` : ""}: ␣R reviews it, :UndoResolve puts your text back`);
        // after the reload, so its own message doesn't cover this one
        this.host.pull().then(say, say);
      }
      this.scheduleRender();
    });
    return this.td
      .followRun(r.id, c.seq.get(r.id) ?? 0, sid)
      .catch((e) => this.host.message(`Claude: ${(e as Error).message}`, "error"))
      .finally(() => {
        replaying = false;
        this.syncTurns(c, r.id).catch(() => {});
        this.handlers.delete(sid);
        this.following.delete(r.id);
        // the stream is over: take the run's final state from the server
        this.td
          .run(r.id)
          .then((u) => Object.assign(r, u))
          .catch(() => {})
          .finally(() => this.scheduleRender());
      });
  }

  private pending = false;
  private scheduleRender() {
    if (this.pending) return;
    this.pending = true;
    requestAnimationFrame(() => {
      this.pending = false;
      this.host.render();
    });
  }

  private ended(c: Chat, r: AgentRun) {
    const title = this.host.doc()?.title ?? "TeX dojo";
    const turns = c.turnsSeen.get(r.id) ?? 0;
    const body = r.status === "done" ? `Claude finished${turns ? `: ${turns} turn${turns > 1 ? "s" : ""}` : ""}. ${firstLine(r.prompt)}` : `Claude's run ${r.status}. ${firstLine(r.prompt)}`;
    this.td.notify(title, body);
  }

  /** Sends from the chat box: a message to a live run, else a new run in this chat (or a new chat). */
  async send(text: string) {
    const doc = this.host.doc();
    if (!doc || this.status !== "ready") return;
    const c = this.current;
    const live = this.live(c);
    if (c && live) {
      try {
        await this.td.runMessage(live.id, text);
        return;
      } catch {
        /* it just ended: start the next run below */
      }
    }
    const opts = c ?? this.draft;
    const start = (session: string) =>
      this.td.startRun(doc.id, {
        prompt: text,
        model: opts.model || undefined,
        effort: opts.effort || undefined,
        accept: opts.accept,
        session,
      });
    let run: AgentRun;
    let chat = c;
    try {
      run = await start(c ? c.session : "new");
    } catch (e) {
      const msg = String((e as Error).message ?? e);
      if (!c || !/not an open agent session|no such session|has ended/.test(msg)) throw e;
      // that chat's session ended (merged, reviewed or closed): carry on in a new chat
      run = await start("new");
      chat = null;
      this.draft = { model: c.model, effort: c.effort, accept: c.accept };
      this.host.message("That chat's session has ended, so this went to a new chat");
    }
    if (!chat) {
      chat = newChat(run.session, run);
      chat.model = this.draft.model;
      chat.effort = this.draft.effort;
      this.chats.unshift(chat);
      this.current = chat;
    } else chat.runs.push(run);
    chat.busy = true;
    this.sort();
    this.host.render();
    await this.follow(chat, run);
  }

  /** "Fix it" under a failed build: sends the errors to that chat as a new message. */
  async fix(c: Chat, it: Extract<Item, { kind: "note" }>) {
    const text = it.fix;
    if (!text) return;
    it.fix = undefined;
    if (this.current !== c) await this.open(c);
    await this.send(text);
  }

  /** A chat by its session, for a failed build the change feed reported. */
  bySession(session: string): Chat | null {
    return this.chats.find((c) => c.session === session) ?? null;
  }

  /** Fix a failed build from a chat's session: open that chat and ask. */
  async fixSession(session: string, text: string) {
    const c = this.bySession(session);
    if (!c) return false;
    if (this.current !== c) await this.open(c);
    await this.send(text);
    return true;
  }

  newChat() {
    if (this.current) this.draft = { model: this.current.model, effort: this.current.effort, accept: this.current.accept };
    this.current = null;
    this.host.render();
  }

  async interrupt() {
    const r = this.live();
    if (!r) return this.host.message("Claude isn't working in this chat");
    await this.td.runInterrupt(r.id);
    this.host.message("Interrupted Claude's turn");
  }

  async stop() {
    const r = this.live();
    if (r) await this.td.runStop(r.id);
  }

  async setModel(model: string) {
    const c = this.current;
    if (!c) return void (this.draft.model = model);
    c.model = model;
    const r = this.live(c);
    if (r && model) await this.td.runModel(r.id, model, undefined);
  }

  async setEffort(effort: string) {
    const c = this.current;
    if (!c) return void (this.draft.effort = effort);
    c.effort = effort;
    const r = this.live(c);
    if (r && effort) await this.td.runModel(r.id, undefined, effort);
  }

  /** Accept edits ⇄ manual. Switching to accept edits merges the turns that wait. */
  async toggleAccept() {
    const c = this.current;
    const next: AcceptMode = (c?.accept ?? this.draft.accept) === "auto" ? "manual" : "auto";
    if (!c) {
      this.draft.accept = next;
      this.host.render();
      return;
    }
    const r = this.last(c);
    if (r) {
      try {
        if (next === "auto") await this.host.flush();
        const u = await this.td.runAccept(r.id, next);
        r.accept = u.accept;
        if (next === "auto") {
          const turns = await this.td.runTurns(r.id);
          for (const t of turns) {
            const it = c.items.find((x): x is Extract<Item, { kind: "turn" }> => x.kind === "turn" && x.run === r.id && x.turn === t.turn);
            if (it) it.status = t.status;
          }
          if (turns.some((t) => t.status === "merged")) await this.host.pull();
          // a clash with main starts a resolve run in this chat: pick it up
          const doc = this.host.doc();
          if (doc) await this.load(doc.id);
        }
      } catch (e) {
        this.host.message(`Could not switch: ${(e as Error).message}`, "error");
        return;
      }
    }
    c.accept = next;
    this.host.message(next === "auto" ? "Accept edits: each turn merges into main" : "Manual: turns stay on the chat's branch for review");
    this.host.render();
  }

  /** Follows a run of this chat that the server started (a resolve run). */
  private async adopt(c: Chat, rid: string) {
    if (!this.host.doc() || c.runs.some((r) => r.id === rid)) return;
    const run = await this.td.run(rid);
    if (c.runs.some((r) => r.id === rid)) return;
    c.runs.push(run);
    c.busy = true;
    this.host.render();
    await this.follow(c, run);
  }

  /**
   * Each turn of a run as the server keeps it: what was merged, undone or reviewed after the
   * run ended is not among its events.
   */
  private async syncTurns(c: Chat, rid: string) {
    const items = c.items.filter((x): x is TurnItem => x.kind === "turn" && x.run === rid);
    if (!items.length) return;
    for (const t of await this.td.runTurns(rid)) {
      const it = items.find((x) => x.turn === t.turn);
      if (!it) continue;
      it.status = t.status;
      if (it.resolve && t.reviewed !== undefined) it.resolve.reviewed = t.reviewed;
    }
    this.scheduleRender();
  }

  /** Files the turns in progress are writing to, across chats. */
  touchedFiles(): Set<string> {
    const out = new Set<string>();
    for (const c of this.chats) if (c.busy) for (const p of c.touched) out.add(p);
    return out;
  }

  /** The newest merged resolution (unreviewed first), in one chat or any. */
  latestResolution(only?: Chat): TurnItem | null {
    const all: TurnItem[] = [];
    for (const c of only ? [only] : this.current ? [this.current, ...this.chats] : this.chats)
      for (const x of c.items) if (x.kind === "turn" && x.resolve && x.status === "merged") all.push(x);
    return all.filter((t) => !t.resolve!.reviewed).pop() ?? all.pop() ?? null;
  }

  /** Shows what Claude's resolution changed in your text, and marks it looked at. */
  async reviewResolution(t: TurnItem | null = this.latestResolution()) {
    const doc = this.host.doc();
    if (!doc) return;
    if (!t?.resolve) return this.host.message("No resolution to review: Claude hasn't had to merge its work with your edits");
    try {
      this.host.showDiff(`Claude's resolution in ${t.resolve.paths.join(", ")}: what it changed in your text`, await this.td.diff(doc.id, t.resolve.main, t.commit));
      if (!t.resolve.reviewed) {
        t.resolve.reviewed = true;
        await this.td.turnReviewed(t.run, t.turn);
      }
    } catch (e) {
      this.host.message(`Review failed: ${(e as Error).message}`, "error");
    }
    this.host.render();
  }

  /** Claude's clashing version against your text, before the resolution. */
  async showClashing(t: TurnItem) {
    const doc = this.host.doc();
    if (!doc || !t.resolve) return;
    try {
      this.host.showDiff(`Claude's clashing version of ${t.resolve.paths.join(", ")}, against your text`, await this.td.diff(doc.id, t.resolve.main, t.resolve.tip));
    } catch (e) {
      this.host.message(`Diff failed: ${(e as Error).message}`, "error");
    }
  }

  /** Undoes a resolution: main gets your text back, without Claude's clashing turn. */
  async undoResolution(t: TurnItem | null = this.latestResolution()) {
    if (!t?.resolve) return this.host.message("No resolution to undo");
    try {
      await this.td.revertTurn(t.run, t.turn);
      t.status = "reverted";
      t.resolve.reviewed = true;
      await this.host.pull();
      this.host.message(`Your text is back in ${t.resolve.paths.join(", ")}; Claude's clashing turn is undone too (Diff shows it)`);
    } catch (e) {
      this.host.message(`Undo failed: ${(e as Error).message}`, "error");
    }
    this.host.render();
  }

  async diffTurn(t: Extract<Item, { kind: "turn" }>) {
    const doc = this.host.doc();
    if (!doc) return;
    try {
      this.host.showDiff(`Turn ${t.n}`, await this.td.diff(doc.id, `${t.commit}^`, t.commit));
    } catch (e) {
      this.host.message(`Diff failed: ${(e as Error).message}`, "error");
    }
  }

  async undoTurn(t: Extract<Item, { kind: "turn" }>) {
    try {
      await this.td.revertTurn(t.run, t.turn);
      t.status = "reverted";
      this.host.message(`Undid turn ${t.n} on main`);
      await this.host.pull();
    } catch (e) {
      this.host.message(`Undo failed: ${(e as Error).message}`, "error");
    }
    this.host.render();
  }

  async reviewChat(c: Chat) {
    const doc = this.host.doc();
    if (!doc) return;
    try {
      const s = (await this.td.sessions(doc.id)).find((x) => x.id === c.session);
      if (s) this.host.review(s);
    } catch (e) {
      this.host.message(`Review failed: ${(e as Error).message}`, "error");
    }
  }

  // -------------------------------------------------------------- rendering

  /** A chat's title: Claude's (or the one it was renamed to), else its first prompt's first line. */
  title(c: Chat): string {
    return c.runs.find((r) => r.title)?.title ?? firstLine(c.runs[0]?.prompt ?? "New chat");
  }

  chatState(c: Chat): { text: string; cls: string } {
    const r = this.last(c);
    if (!r) return { text: "new", cls: "" };
    if (LIVE.has(r.status)) return { text: c.busy || r.status !== "running" ? (r.status === "queued" ? "queued" : "working") : "waiting for you", cls: "live" };
    if (c.items.some((x) => x.kind === "turn" && x.status === "conflict")) return { text: "conflict, needs review", cls: "warn" };
    if (r.status === "failed" || r.status === "limit") return { text: r.status === "limit" ? "hit a limit" : "failed", cls: "warn" };
    return { text: r.status === "done" ? "done" : r.status, cls: "" };
  }

  // -------------------------------------------------------------- the chats menu

  /** The menu of this document's chats under the title, while open. */
  menu: { q: string; sel: number } | null = null;
  /** The title being renamed in place. */
  renaming = false;

  /** Opens or closes the chats menu (the title's ⌄, :Chats). */
  toggleMenu(open = !this.menu) {
    this.menu = open ? { q: "", sel: 0 } : null;
    this.renaming = false;
    this.host.render();
    if (open) requestAnimationFrame(() => document.querySelector<HTMLInputElement>(".chat-menu input")?.focus());
  }

  private menuChats(): Chat[] {
    const q = this.menu?.q.trim().toLowerCase() ?? "";
    return q ? this.chats.filter((c) => this.title(c).toLowerCase().includes(q)) : this.chats;
  }

  /** Renames the chat on screen (:RenameChat, or Rename in the menu). */
  async rename(title: string) {
    const c = this.current;
    const r = this.last(c);
    this.renaming = false;
    if (!c || !r) return this.host.message("No chat to rename: send a message first");
    if (!title.trim()) return this.host.render();
    try {
      const u = await this.td.runTitle(r.id, title.trim());
      for (const x of c.runs) x.title = u.title ?? title.trim();
    } catch (e) {
      this.host.message(`Rename failed: ${(e as Error).message}`, "error");
    }
    this.host.render();
  }

  startRename() {
    if (!this.current) return this.host.message("No chat to rename: send a message first");
    this.menu = null;
    this.renaming = true;
    this.host.render();
    requestAnimationFrame(() => {
      const i = document.querySelector<HTMLInputElement>(".chat-rename");
      i?.focus();
      i?.select();
    });
  }

  private renderMenu(): HTMLElement {
    const m = this.menu!;
    const list = this.menuChats();
    m.sel = Math.max(0, Math.min(m.sel, list.length - 1));
    const pick = (c: Chat) => {
      this.menu = null;
      void this.open(c);
      this.host.focusBox();
    };
    const input = h("input", { class: "chat-menu-filter", placeholder: "Filter chats", spellcheck: "false", "aria-label": "Filter chats" }) as HTMLInputElement;
    input.value = m.q;
    input.addEventListener("input", () => {
      m.q = input.value;
      m.sel = 0;
      this.host.render();
      requestAnimationFrame(() => {
        const i = document.querySelector<HTMLInputElement>(".chat-menu input");
        if (i) {
          i.focus();
          i.setSelectionRange(i.value.length, i.value.length);
        }
      });
    });
    input.addEventListener("keydown", (e) => {
      const move = (d: number) => {
        m.sel = Math.max(0, Math.min(list.length - 1, m.sel + d));
        this.host.render();
        requestAnimationFrame(() => document.querySelector<HTMLInputElement>(".chat-menu input")?.focus());
      };
      if (e.key === "Escape") {
        this.toggleMenu(false);
        this.host.focusBox();
      } else if (e.key === "Enter") list[m.sel] && pick(list[m.sel]);
      else if (e.key === "ArrowDown" || (e.ctrlKey && (e.key === "n" || e.key === "j"))) move(1);
      else if (e.key === "ArrowUp" || (e.ctrlKey && (e.key === "p" || e.key === "k"))) move(-1);
      else return;
      e.preventDefault();
      e.stopPropagation();
    });
    return h(
      "div",
      { class: "chat-menu", role: "menu" },
      input,
      h(
        "div",
        { class: "chat-menu-list" },
        ...list.map((c, i) => {
          const st = this.chatState(c);
          const r = this.last(c);
          return h(
            "button",
            { class: "chat-menu-item" + (i === m.sel ? " sel" : "") + (c === this.current ? " cur" : ""), role: "menuitem", onclick: () => pick(c) },
            h("span", { class: `dot ${st.cls}`, title: st.text }),
            h("span", { class: "chat-title", text: this.title(c) }),
            h("span", { class: "chat-age muted", text: r ? ago(r.ended_at ?? r.started_at) : "" }),
          );
        }),
        list.length ? null : h("div", { class: "muted chat-menu-empty", text: this.chats.length ? "No chat matches." : "No chats yet." }),
      ),
      this.current ? h("button", { class: "chat-menu-item rename", onclick: () => this.startRename(), text: "Rename this chat…" }) : null,
    );
  }

  /** The header: the chat's title with its menu of past chats, and New chat. */
  renderHead(): HTMLElement {
    const c = this.current;
    const title = c ? this.title(c) : "New chat";
    const st = c ? this.chatState(c) : null;
    let titleEl: HTMLElement;
    if (this.renaming && c) {
      const input = h("input", { class: "chat-rename", "aria-label": "Chat title", spellcheck: "false" }) as HTMLInputElement;
      input.value = title;
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") void this.rename(input.value);
        else if (e.key === "Escape") {
          this.renaming = false;
          this.host.render();
          this.host.focusBox();
        } else return;
        e.preventDefault();
        e.stopPropagation();
      });
      input.addEventListener("blur", () => this.renaming && void this.rename(input.value));
      titleEl = input;
    } else
      titleEl = h(
        "button",
        { class: "chat-title-btn", title: this.chats.length ? "Past chats (:Chats)" : "No other chats yet", "aria-haspopup": "menu", "aria-expanded": String(!!this.menu), onclick: () => this.toggleMenu() },
        st ? h("span", { class: `dot ${st.cls}`, title: st.text }) : null,
        h("span", { class: "chat-head-title", text: title }),
        h("span", { class: "chev", text: "⌄" }),
      );
    return h(
      "div",
      { class: "chat-head" },
      titleEl,
      h("button", { class: "btn small", title: "New chat (␣n)", onclick: () => this.newChat(), text: "New chat" }),
      this.menu ? this.renderMenu() : null,
    );
  }

  /** The row under the chat box: model, effort, accept edits, attach, usage and Send / Stop. */
  renderComposer(): HTMLElement {
    const c = this.current;
    const opts = c ?? this.draft;
    const sel = (values: { id: string; label: string }[], cur: string, on: (v: string) => void, title: string) =>
      h(
        "select",
        { class: "chip-select", title, onchange: (e: Event) => on((e.target as HTMLSelectElement).value) },
        ...values.map((v) => {
          const o = h("option", { value: v.id, text: v.label });
          if (v.id === cur) o.setAttribute("selected", "");
          return o;
        }),
      );
    const models = MODELS.some((m) => m.id === opts.model) ? MODELS : [...MODELS, { id: opts.model, label: opts.model }];
    const r = this.last(c);
    const live = this.live(c);
    const working = !!c?.busy || !!(live && live.status !== "running");
    const u = r?.usage;
    const tokens = u ? u.input_tokens + u.cache_write_tokens + u.output_tokens : 0;
    return h(
      "div",
      { class: "composer-row" },
      sel(models, opts.model, (v) => this.setModel(v).catch((e) => this.host.message(e.message, "error")), "Model"),
      sel(
        EFFORTS.map((e) => ({ id: e, label: e ? `${e} effort` : "Default effort" })),
        opts.effort,
        (v) => this.setEffort(v).catch((e) => this.host.message(e.message, "error")),
        "Effort",
      ),
      h("button", { class: "chip accept" + (opts.accept === "auto" ? " on" : ""), title: opts.accept === "auto" ? "Accept edits: each turn merges into main (␣a for manual)" : "Manual: turns wait on the chat's branch (␣a to accept edits)", onclick: () => this.toggleAccept(), text: opts.accept === "auto" ? "Accept edits" : "Manual" }),
      h("button", { class: "chip icon", title: "Attach a folder read-only for Claude (⌘⇧O)", "aria-label": "Attach a folder", onclick: () => this.host.attach(), text: "📎" }),
      h("span", { class: "grow" }),
      working ? h("span", { class: "composer-working muted", text: live?.status === "queued" ? "Queued…" : "Working…" }) : null,
      u?.calls ? h("span", { class: "usage-meter muted", title: `${u.calls} calls · ${fmtTokens(u.input_tokens)} in · ${fmtTokens(u.output_tokens)} out · ${fmtTokens(u.cache_read_tokens)} cache read · ≈$${u.cost_usd.toFixed(2)} at API prices`, text: `${fmtTokens(tokens)} tok` }) : null,
      working
        ? h("button", { class: "btn small send stop", title: "Stop Claude's turn (⌘.)", onclick: () => this.interrupt().catch((e) => this.host.message(e.message, "error")), text: "Stop" })
        : h("button", { class: "btn small primary send", title: "Send (⏎)", onclick: () => this.host.sendBox(), text: "Send" }),
    );
  }

  /** The chat on screen, or what a new chat looks like before its first message. */
  renderChat(c: Chat | null): HTMLElement[] {
    const kids: HTMLElement[] = [];
    if (!c) {
      kids.push(h("div", { class: "chat-empty muted", text: "Ask Claude for a change. Each chat works on its own branch of the document; past chats are under the title." }));
      return kids;
    }
    if (c.accept === "manual") kids.push(h("div", { class: "chat-banner", title: "Look at a turn's diff or PDF, then switch to accept edits (␣a) to merge them", text: "Manual: Claude's turns wait on this chat's branch" }));
    // tool calls between two pieces of text fold into one activity row
    let tools: Extract<Item, { kind: "tool" }>[] = [];
    const flush = () => {
      if (tools.length) kids.push(this.renderActivity(tools));
      tools = [];
    };
    for (const it of c.items) {
      if (it.kind === "tool") {
        tools.push(it);
        continue;
      }
      flush();
      kids.push(this.renderItem(c, it));
    }
    flush();
    return kids;
  }

  /** Several tool calls as one line ("Read 3 files, edited main.tex, ran 2 commands"), unfolding to each. */
  private renderActivity(tools: Extract<Item, { kind: "tool" }>[]): HTMLElement {
    const key = tools[0].id;
    const open = this.openActivity.has(key);
    const running = tools.some((t) => t.result === undefined);
    const failed = tools.some((t) => t.error);
    const el = h(
      "div",
      { class: "activity" + (open ? " open" : "") + (failed ? " error" : "") },
      h(
        "button",
        {
          class: "activity-line",
          "aria-expanded": String(open),
          onclick: () => {
            if (open) this.openActivity.delete(key);
            else this.openActivity.add(key);
            this.host.render();
          },
        },
        h("span", { class: "twisty", "aria-hidden": "true" }),
        h("span", { text: activitySummary(tools) }),
        running ? h("span", { class: "muted", text: " …" }) : null,
      ),
    );
    if (open) for (const t of tools) el.append(this.renderItem(null, t));
    return el;
  }
  private openActivity = new Set<string>();

  private renderItem(c: Chat | null, it: Item): HTMLElement {
    switch (it.kind) {
      case "user": {
        const { sel, text } = splitSelection(it.text);
        return h("div", { class: "msg-user" }, sel ? h("div", { class: "sel-chip", title: sel.text, text: selectionLabel(sel) }) : null, text);
      }
      case "text":
        return h("div", { class: "msg-agent" }, renderMarkdown(it.text, (url) => window.open(url)));
      case "note":
        return h(
          "div",
          { class: "msg-note" + (it.error ? " error" : "") },
          it.text,
          it.fix && c ? h("button", { class: "btn small fix-btn", title: "Ask Claude to fix the build", onclick: () => void this.fix(c, it) }, "Fix it") : null,
        );
      case "tool": {
        const el = h(
          "div",
          { class: "msg-tool" + (it.open ? " open" : "") + (it.error ? " error" : "") },
          h("button", { class: "tool-line", onclick: () => ((it.open = !it.open), this.host.render()) }, h("span", { class: "tool-name", text: it.name }), " ", h("span", { text: it.summary }), it.result === undefined ? h("span", { class: "muted", text: " …" }) : null),
        );
        if (it.open) {
          const input = it.name === "Bash" ? String((it.input as { command?: string })?.command ?? "") : JSON.stringify(it.input, null, 2);
          el.append(h("pre", { class: "tool-in", text: input }));
          if (it.result !== undefined) el.append(h("pre", { class: "tool-out", text: it.result.length > 6000 ? it.result.slice(0, 6000) + "\n…" : it.result }));
        }
        return el;
      }
      case "turn": {
        const link = (text: string, on: () => void, title?: string, cls = "") => h("button", { class: "link small " + cls, title, onclick: on, text });
        if (it.resolve) {
          const r = it.resolve;
          const label = { merged: "merged into main", branch: "on the branch", conflict: "still clashes", reverted: "undone: your text is back", deferred: "merging after the turn" }[it.status];
          return h(
            "div",
            { class: "turn-row resolve " + it.status + (r.reviewed ? "" : " unreviewed"), title: `Claude merged your edits with its turn in ${r.paths.join(", ")}` },
            h("span", { class: "turn-what" }, h("strong", { text: "Resolution" }), ` ${label}`),
            !r.reviewed && it.status === "merged" ? h("span", { class: "badge", text: "review" }) : null,
            h("span", { class: "grow" }),
            link("Review", () => this.reviewResolution(it), "␣R", r.reviewed ? "" : "strong"),
            link("Claude's", () => this.showClashing(it), "Claude's version of the clashing turn"),
            it.status === "merged" ? link("Undo", () => this.undoResolution(it), ":UndoResolve") : null,
          );
        }
        const label = { merged: "merged", branch: c?.accept === "manual" ? "on the branch" : "on the branch", conflict: "conflicts with main", reverted: "undone", deferred: "merging after the turn" }[it.status];
        const build = it.build ? (it.build === "ok" ? "" : ` · build ${it.build}`) : " · building…";
        return h(
          "div",
          { class: "turn-row " + it.status, title: it.paths?.length ? `In ${it.paths.join(", ")}` : undefined },
          h("span", { class: "turn-what" }, h("strong", { text: `Turn ${it.n}` }), ` ${label}${build}`),
          h("span", { class: "grow" }),
          link("Diff", () => this.diffTurn(it)),
          it.build === "ok" && c ? link("PDF", () => this.host.showTurnPdf(it.commit, `Turn ${it.n}`), `This turn's PDF in a preview tab (“${this.title(c)}”)`) : null,
          it.status === "merged" ? link("Undo turn", () => this.undoTurn(it)) : null,
          it.status === "conflict" && c ? link("Review", () => this.reviewChat(c), undefined, "strong") : null,
        );
      }
    }
  }
}

/** One line for a run of tool calls: what was read, edited and run. */
export function activitySummary(tools: { name: string; summary: string }[]): string {
  const read = new Set<string>();
  const edited = new Set<string>();
  let ran = 0;
  let searched = 0;
  let web = 0;
  let other = 0;
  for (const t of tools) {
    const file = t.summary.split("/").pop() ?? t.summary;
    if (t.name === "Read") read.add(file);
    else if (WRITERS.has(t.name)) edited.add(file);
    else if (t.name === "Bash") ran++;
    else if (t.name === "Grep" || t.name === "Glob") searched++;
    else if (t.name === "WebSearch" || t.name === "WebFetch") web++;
    else other++;
  }
  const n = (k: number, one: string, many = one + "s") => `${k} ${k === 1 ? one : many}`;
  const parts: string[] = [];
  if (read.size) parts.push(read.size === 1 ? `read ${[...read][0]}` : `read ${n(read.size, "file")}`);
  if (edited.size) parts.push(edited.size <= 2 ? `edited ${[...edited].join(", ")}` : `edited ${n(edited.size, "file")}`);
  if (ran) parts.push(`ran ${n(ran, "command")}`);
  if (searched) parts.push(`searched ${n(searched, "time")}`);
  if (web) parts.push(`looked up ${n(web, "page")}`);
  if (other) parts.push(n(other, "other step"));
  const s = parts.join(", ") || n(tools.length, "step");
  return s[0].toUpperCase() + s.slice(1);
}

export function firstLine(s: string, max = 80): string {
  s = splitSelection(s).text;
  const l = (s.split("\n").find((x) => x.trim()) ?? "").trim();
  return l.length > max ? l.slice(0, max - 1) + "…" : l;
}

function fmtTokens(n: number): string {
  return n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n);
}

function ago(iso: string): string {
  const t = Date.parse(iso);
  if (!t) return "";
  const s = (Date.now() - t) / 1000;
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min`;
  if (s < 86400) return `${Math.round(s / 3600)} h`;
  return new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** The editor selection the chat box sees (the source pane in visual mode). Lines are 1-based. */
export interface EditorSelection {
  file: string;
  from: number;
  to: number;
  text: string;
  unsaved?: boolean;
  /** Picked in the PDF, and placed in the source only approximately. */
  approximate?: boolean;
  /** The text selected in the PDF, sent beside an approximate range. */
  pdfText?: string;
}

export function selectionLabel(s: EditorSelection): string {
  const n = s.to - s.from + 1;
  return `${s.file}:${s.from}${s.to > s.from ? "–" + s.to : ""} · ${n} line${n > 1 ? "s" : ""} selected${s.approximate ? " (approximate)" : ""}`;
}

const SEL_OPEN = /^<editor_selection file="([^"]*)" lines="(\d+)-(\d+)"( unsaved="true")?( approximate="true")?>\n/;
const SEL_CLOSE = "\n</editor_selection>\n\n";
const PDF_OPEN = "<preview_text>\n";
const PDF_CLOSE = "\n</preview_text>\n\n";

/**
 * A message with the editor selection ahead of it, as Claude gets it: the selected text in an
 * <editor_selection> block naming the file and lines (unsaved="true" when the editor has edits
 * the server's copy doesn't). A range picked in the PDF and matched only approximately says
 * approximate="true", and a <preview_text> block after it has the text selected in the PDF.
 * The chat shows the blocks as a chip, not as text. mac/Sources/Chat.swift writes the same.
 */
export function withSelection(text: string, sel: EditorSelection | null): string {
  if (!sel) return text;
  const attr = (v: string) => v.replace(/[&"<>]/g, (c) => `&#${c.charCodeAt(0)};`);
  const pdf = sel.approximate && sel.pdfText ? `${PDF_OPEN}${sel.pdfText.replace(/\n$/, "")}${PDF_CLOSE}` : "";
  return `<editor_selection file="${attr(sel.file)}" lines="${sel.from}-${sel.to}"${sel.unsaved ? ' unsaved="true"' : ""}${sel.approximate ? ' approximate="true"' : ""}>\n${sel.text.replace(/\n$/, "")}${SEL_CLOSE}${pdf}${text}`;
}

/** Splits a message sent with withSelection back into the selection and what was typed. */
export function splitSelection(msg: string): { sel: EditorSelection | null; text: string } {
  const m = SEL_OPEN.exec(msg);
  const end = m ? msg.indexOf(SEL_CLOSE, m[0].length - 1) : -1;
  if (!m || end < 0) return { sel: null, text: msg };
  const file = m[1].replace(/&#(\d+);/g, (_, d) => String.fromCharCode(+d));
  const body = end < m[0].length ? "" : msg.slice(m[0].length, end);
  const sel: EditorSelection = { file, from: +m[2], to: +m[3], text: body, unsaved: !!m[4] };
  let rest = msg.slice(end + SEL_CLOSE.length);
  if (m[5]) {
    sel.approximate = true;
    const pdfEnd = rest.startsWith(PDF_OPEN) ? rest.indexOf(PDF_CLOSE, PDF_OPEN.length - 1) : -1;
    if (pdfEnd >= 0) {
      sel.pdfText = pdfEnd < PDF_OPEN.length ? "" : rest.slice(PDF_OPEN.length, pdfEnd);
      rest = rest.slice(pdfEnd + PDF_CLOSE.length);
    }
  }
  return { sel, text: rest };
}
