// The vim engine: a pure state machine that takes keys and edits a VimHost.
//
// Grammar: ["x][count]operator[count](motion | text object | operator again) and
// ["x][count]command. Plugins (surround, commentary, sneak, easymotion, LaTeX text
// objects) register motions, operators, text objects and commands through the same
// tables the core uses (see defineMotion & co. below).

import { Doc } from "./doc.js";
import { keysToString, parseKeys } from "./keys.js";
import { buildRegex, escapeRe, expandReplacement } from "./regex.js";
import { cmpPos, DEFAULT_OPTIONS, maxPos, minPos, type Mode, type Options, type Pos, type Register, type VimHost } from "./types.js";

// ---------------------------------------------------------------------------------------
// Public types for commands and plugins

export interface MotionResult {
  pos: Pos;
  linewise?: boolean;
  inclusive?: boolean;
  /** Sets the '' mark and the jump list. */
  jump?: boolean;
  /** Keep curswant (j/k). */
  keepWant?: boolean;
  /** Set curswant to this (Infinity for $). */
  want?: number;
  /** Text objects can also move the start. */
  from?: Pos;
}

export interface Range {
  from: Pos;
  /** Exclusive end. For linewise ranges, from.line..to.line inclusive, columns ignored. */
  to: Pos;
  linewise: boolean;
  /** Block selection: columns [left, right) on each line, right = Infinity for $. */
  block?: { left: number; right: number };
  /** Made by a doubled operator (dd, yss, gcc). */
  doubled?: boolean;
}

export interface MotionCtx {
  count: number;
  /** Whether a count was typed. */
  hasCount: boolean;
  args: string[];
  /** Operator name when used after one. */
  op: string | null;
  visual: boolean;
}

export type MotionFn = (ctx: MotionCtx, e: VimEngine) => MotionResult | null;
export type TextObjectFn = (ctx: MotionCtx & { inner: boolean }, e: VimEngine) => Range | null;
/** Returns the cursor after the operation; may switch mode itself. */
export type OperatorFn = (e: VimEngine, range: Range, ctx: { count: number; reg: string | null; args: string[]; visualMode: Mode | null }) => Pos | void;
export type ActionFn = (e: VimEngine, ctx: { count: number; hasCount: boolean; reg: string | null; args: string[] }) => void;

/** How many argument keys a command reads, or a predicate over the keys read so far. */
export type ArgSpec = number | ((args: string[]) => boolean);

interface MotionDef {
  kind: "motion";
  fn: MotionFn;
  args?: ArgSpec;
  /** Called when the command starts waiting for args and after each arg key. */
  onArgs?: (e: VimEngine, args: string[]) => void;
}
interface ObjectDef {
  kind: "object";
  fn: TextObjectFn;
  inner: boolean;
  args?: ArgSpec;
  /** Called when the command starts waiting for args and after each arg key. */
  onArgs?: (e: VimEngine, args: string[]) => void;
}
interface OperatorDef {
  kind: "operator";
  fn: OperatorFn;
  /** Changes text (for . repeat and undo). */
  change: boolean;
  /** Keys after the operator that make it act on whole lines (dd, gUU, gcc). */
  lineKeys?: string[];
  args?: ArgSpec;
  /** Reads these args after the motion, not before. */
  argsAfterMotion?: ArgSpec;
  onArgs?: (e: VimEngine, args: string[]) => void;
}
interface ActionDef {
  kind: "action";
  fn: ActionFn;
  change: boolean;
  args?: ArgSpec;
  /** Called when the command starts waiting for args and after each arg key. */
  onArgs?: (e: VimEngine, args: string[]) => void;
  /** Can follow an operator key (e.g. ds, cs, ys in op-pending). */
  afterOp?: string[];
}
type Def = MotionDef | ObjectDef | OperatorDef | ActionDef;
type Table = Map<string, Def>;

interface Mapping {
  rhs: string[];
  noremap: boolean;
}

export interface EngineEvents {
  /** Called after each key with any state change (mode, cursor, cmdline). */
  onChange?(): void;
  /** n, N, *, # and friends moved the cursor to a match (not under an operator); after onChange. */
  onSearchJump?(): void;
}

type LastChange =
  | { kind: "keys"; keys: string[]; count: number; hasCount: boolean; reg: string | null }
  | { kind: "visual"; keys: string[]; mode: Mode; lines: number; cols: number; reg: string | null };

interface InsertState {
  kind: string; // i a A I o O c s gi R
  count: number;
  start: Pos;
  typed: string[];
  replaced: string[]; // for R + BS
  oneShot: boolean; // <C-o>
  aiLine: number; // line whose leading space was auto-inserted, -1 if none
  block: { lines: [number, number]; col: number; left: number; append: boolean; toEol: boolean } | null;
  text: string;
}

interface CmdlineState {
  prefix: string;
  text: string;
  onDone: (text: string) => void;
  onCancel?: () => void;
  readRegister?: boolean;
  /** Tab completion in progress: what was typed, the candidates, and which one is shown (list.length = the typed text). */
  comp?: { base: string; list: string[]; i: number };
  /** What was typed before ↑/↓ started walking the history; only entries starting with it are shown. */
  histPrefix?: string;
}

// ---------------------------------------------------------------------------------------

export class VimEngine {
  doc: Doc;
  opts: Options;
  mode: Mode = "normal";
  cursor: Pos = { line: 0, ch: 0 };
  /** Visual anchor. */
  anchor: Pos = { line: 0, ch: 0 };
  curswant = 0;
  registers = new Map<string, Register>();
  marks = new Map<string, Pos>();
  lastFind: { kind: string; ch: string } | null = null;
  lastSearch: { pattern: string; forward: boolean } | null = null;
  lastSubstitute: { pattern: string; rep: string; flags: string } | null = null;
  lastVisual: { mode: Mode; anchor: Pos; cursor: Pos; want: number } | null = null;
  hlsearch = true;
  recording: { reg: string; keys: string[] } | null = null;
  lastChange: LastChange | null = null;
  lastInsertPos: Pos | null = null;
  jumps: Pos[] = [];
  jumpIdx = 0;
  cmdHistory: string[] = [];
  /** Letters for jump labels (easymotion), best first; the plugin's default when null. */
  labelKeys: string | null = null;
  /**
   * j/k move by screen (wrapped) lines and gj/gk by file lines, the other way round from vim.
   * A count (5j) or an operator (dj) keeps j/k on file lines, so counted jumps and linewise
   * operators work as usual.
   */
  displayJk = false;
  /** Completes an ex command line: whole-line candidates for Tab (set by the host). */
  completer: ((text: string) => string[]) | null = null;
  searchHistory: string[] = [];
  /** Status message the UI can show. */
  message = "";
  events: EngineEvents = {};
  /** Set by a search motion that moved the cursor; handleKey reports it once the key is done. */
  searchJumped = false;

  // tables
  readonly normal: Table = new Map();
  readonly visual: Table = new Map();
  readonly opPending: Table = new Map(); // motions + text objects + after-op actions
  readonly insertKeys = new Map<string, (e: VimEngine) => void>();
  readonly maps: Record<"n" | "v" | "o" | "i" | "c", Map<string, Mapping>> = { n: new Map(), v: new Map(), o: new Map(), i: new Map(), c: new Map() };
  readonly exCommands = new Map<string, (e: VimEngine, range: [number, number] | null, args: string, bang: boolean, hasRange: boolean) => void>();

  // parse state
  private keys: string[] = []; // command keys collected (without counts)
  private count = ""; // count before operator
  private count2 = ""; // count after operator
  private reg: string | null = null;
  private op: { name: string; def: OperatorDef; args: string[]; keys: string[] } | null = null;
  private pendingArgs: { def: Def; name: string; args: string[]; spec: ArgSpec; afterMotion?: boolean; onArgs?: (e: VimEngine, args: string[]) => void } | null = null;
  private awaitingReg = false;
  private changeKeys: string[] = []; // raw keys of the command being built, for .
  private replaying = 0;
  private mapBuf: string[] = [];
  private noremapDepth = 0;
  insertState: InsertState | null = null;
  cmdline: CmdlineState | null = null;
  private undoMeta: Pos[] = [];
  private redoMeta: Pos[] = [];
  private inChange = false;
  /** Set when a plugin or a command wants raw keys (surround prompt, labels). */
  keyHook: ((key: string) => boolean) | null = null;

  constructor(public host: VimHost, opts: Partial<Options> = {}) {
    this.opts = { ...DEFAULT_OPTIONS, ...opts };
    this.doc = new Doc(host, this.opts.iskeyword);
    installCore(this);
  }

  // ---------------------------------------------------------------- plugin API

  defineMotion(keys: string, fn: MotionFn, o: { args?: ArgSpec; normal?: boolean; visual?: boolean; op?: boolean; onArgs?: (e: VimEngine, args: string[]) => void } = {}) {
    const def: MotionDef = { kind: "motion", fn, args: o.args, onArgs: o.onArgs };
    const k = this.k(keys);
    if (o.normal !== false) this.normal.set(k, def);
    if (o.visual !== false) this.visual.set(k, def);
    if (o.op !== false) this.opPending.set(k, def);
  }
  defineTextObject(keys: string, fn: TextObjectFn, o: { args?: ArgSpec } = {}) {
    const k = this.k(keys);
    const inner = k.startsWith("i");
    this.visual.set(k, { kind: "object", fn, inner, args: o.args });
    this.opPending.set(k, { kind: "object", fn, inner, args: o.args });
  }
  defineOperator(keys: string, fn: OperatorFn, o: { change?: boolean; lineKeys?: string[]; visual?: boolean; args?: ArgSpec; argsAfterMotion?: ArgSpec; onArgs?: (e: VimEngine, args: string[]) => void } = {}) {
    const k = this.k(keys);
    const def: OperatorDef = { kind: "operator", fn, change: o.change ?? true, lineKeys: o.lineKeys?.map((x) => this.k(x)), args: o.args, argsAfterMotion: o.argsAfterMotion, onArgs: o.onArgs };
    this.normal.set(k, def);
    if (o.visual !== false) this.visual.set(k, def);
  }
  defineAction(keys: string, fn: ActionFn, o: { change?: boolean; args?: ArgSpec; modes?: ("n" | "v")[]; afterOp?: string[]; onArgs?: (e: VimEngine, args: string[]) => void } = {}) {
    const k = this.k(keys);
    const def: ActionDef = { kind: "action", fn, change: o.change ?? false, args: o.args, afterOp: o.afterOp, onArgs: o.onArgs };
    for (const m of o.modes ?? ["n"]) (m === "n" ? this.normal : this.visual).set(k, def);
    if (o.afterOp) this.opPending.set(k, def);
  }
  /** Whether the app runs this ex name (host.exCommand), so the parser doesn't read it as :s + flags. */
  isAppEx: ((name: string) => boolean) | null = null;
  defineEx(name: string, fn: (e: VimEngine, range: [number, number] | null, args: string, bang: boolean, hasRange: boolean) => void) {
    this.exCommands.set(name, fn);
  }
  /** :map family. mode letters n v o i c; lhs/rhs in key notation. */
  map(modes: string, lhs: string, rhs: string, noremap = false) {
    const l = this.k(lhs);
    for (const m of modes) {
      const t = this.maps[m as keyof VimEngine["maps"]];
      if (t) t.set(l, { rhs: parseKeys(rhs.replace(/<leader>/gi, this.opts.leader === "\\" ? "<Bslash>" : this.opts.leader)), noremap });
    }
  }
  unmap(modes: string, lhs: string) {
    const l = this.k(lhs);
    for (const m of modes) this.maps[m as keyof VimEngine["maps"]]?.delete(l);
  }
  private k(keys: string): string {
    return parseKeys(keys.replace(/<leader>/gi, this.opts.leader === "\\" ? "<Bslash>" : this.opts.leader)).join("\u0000");
  }

  // ---------------------------------------------------------------- input

  /** Feeds keys in notation ("d2w", "ihello<Esc>"). */
  feed(keys: string) {
    for (const k of parseKeys(keys)) this.handleKey(k);
  }

  handleKey(key: string) {
    if (this.recording && key === "q" && this.mode !== "insert" && this.mode !== "replace" && this.idle) {
      const rec = this.recording;
      this.recording = null;
      const text = keysToString(rec.keys);
      if (/[A-Z]/.test(rec.reg)) {
        const r = rec.reg.toLowerCase();
        this.registers.set(r, { text: (this.registers.get(r)?.text ?? "") + text, linewise: false });
      } else this.registers.set(rec.reg, { text, linewise: false });
      this.events.onChange?.();
      return;
    }
    if (this.recording) this.recording.keys.push(key);
    try {
      this.mapAndDispatch(key);
      const os = this.oneShotInsert;
      if (os) {
        if (!os.armed) os.armed = true;
        else if (this.idle && this.mode === "normal") {
          this.oneShotInsert = null;
          this.insertState = os.st;
          this.mode = os.st.kind === "R" ? "replace" : "insert";
          const len = this.doc.len(this.cursor.line);
          if (len > 0 && this.cursor.ch === len - 1 && (this.curswant > this.cursor.ch || (os.atEnd && this.cursor.line === os.line))) this.cursor = { line: this.cursor.line, ch: len };
        } else if (this.mode === "insert" || this.mode === "replace") this.oneShotInsert = null;
      }
    } catch (err) {
      this.setMessage(String(err instanceof Error ? err.message : err), "error");
      this.resetPending();
    }
    this.events.onChange?.();
    if (this.searchJumped) {
      this.searchJumped = false;
      this.events.onSearchJump?.();
    }
  }

  /** Flushes keys held for an ambiguous mapping (call on a timeout). */
  flushMapping() {
    const buf = this.mapBuf;
    this.mapBuf = [];
    if (!buf.length) return;
    const m = this.lookupMap(buf, true);
    if (m && m !== "prefix") this.runMapping(m, []);
    else for (const k of buf) this.dispatch(k);
    this.events.onChange?.();
  }

  get hasPendingMapping() {
    return this.mapBuf.length > 0;
  }

  private mapMode(): keyof VimEngine["maps"] | null {
    if (this.keyHook) return null;
    if (this.cmdline) return "c";
    if (this.mode === "insert" || this.mode === "replace") return "i";
    if (this.pendingArgs || this.awaitingReg) return null;
    if (this.op) return "o";
    if (this.mode.startsWith("visual")) return "v";
    return "n";
  }

  private lookupMap(buf: string[], exactOnly = false): Mapping | "prefix" | null {
    const mm = this.mapMode();
    if (!mm || this.noremapDepth > 0) return null;
    const table = this.maps[mm];
    if (!table.size) return null;
    const s = buf.join("\u0000");
    let prefix = false;
    for (const lhs of table.keys()) if (lhs !== s && lhs.startsWith(s + "\u0000")) prefix = true;
    const exact = table.get(s);
    if (prefix && !exactOnly) return "prefix";
    return exact ?? null;
  }

  private mapAndDispatch(key: string) {
    if (this.noremapDepth > 0 || !this.mapMode()) {
      this.dispatch(key);
      return;
    }
    this.mapBuf.push(key);
    const m = this.lookupMap(this.mapBuf);
    if (m === "prefix") return;
    const buf = this.mapBuf;
    this.mapBuf = [];
    if (m) {
      this.runMapping(m, []);
      return;
    }
    // No mapping: the first key goes through; the rest are re-checked.
    this.dispatch(buf[0]);
    for (const k of buf.slice(1)) this.mapAndDispatch(k);
  }

  private runMapping(m: Mapping, rest: string[]) {
    if (m.noremap) this.noremapDepth++;
    try {
      for (const k of m.rhs) {
        if (m.noremap) this.dispatch(k);
        else this.mapAndDispatch(k);
      }
    } finally {
      if (m.noremap) this.noremapDepth--;
    }
    for (const k of rest) this.mapAndDispatch(k);
  }

  private dispatch(key: string) {
    if (this.keyHook) {
      if (this.keyHook(key)) return;
    }
    if (this.cmdline) return this.cmdlineKey(key);
    if (this.mode === "insert" || this.mode === "replace") return this.insertKey(key);
    this.commandKey(key);
  }

  // ---------------------------------------------------------------- command parsing

  private resetPending() {
    this.keys = [];
    this.count = "";
    this.count2 = "";
    this.reg = null;
    this.op = null;
    this.pendingArgs = null;
    this.awaitingReg = false;
    if (!this.insertState) this.changeKeys = [];
    if (this.mode === "operator-pending") this.mode = "normal";
    this.clearLabels();
  }

  // ---------------------------------------------------------------- jump labels (easymotion)

  labels: { pos: Pos; label: string }[] = [];
  showLabels(labels: { pos: Pos; label: string }[], dim: { from: number; to: number } | null) {
    this.labels = labels;
    this.host.showLabels?.(labels, dim);
  }
  clearLabels() {
    if (!this.labels.length) return;
    this.labels = [];
    this.host.clearLabels?.();
  }

  /** Keys typed so far for the pending command, for a 'showcmd' area. */
  get showcmd(): string {
    const parts = [this.reg ? '"' + this.reg : "", this.count, this.op ? this.op.keys.join("") : "", this.count2, this.keys.join(""), this.pendingArgs ? this.pendingArgs.args.join("") : ""];
    return parts.join("").replace(/\u0000/g, "");
  }

  private get table(): Table {
    if (this.op) return this.opPending;
    return this.mode.startsWith("visual") ? this.visual : this.normal;
  }

  private commandKey(key: string) {
    this.changeKeys.push(key);
    if (this.awaitingReg) {
      this.awaitingReg = false;
      this.reg = key;
      return;
    }
    if (this.pendingArgs) {
      const p = this.pendingArgs;
      if (key === "<Esc>" && !(typeof p.spec === "function")) {
        this.resetPending();
        return;
      }
      p.args.push(key);
      if (argsComplete(p.spec, p.args)) {
        this.pendingArgs = null;
        if (p.afterMotion) this.finishOperatorArgs(p.args);
        else this.execute(p.def, p.name, p.args);
      } else if (p.onArgs) p.onArgs(this, p.args);
      else if ("onArgs" in p.def && p.def.onArgs) p.def.onArgs(this, p.args);
      return;
    }
    if (key === "<Esc>" || key === "<C-c>") {
      if (this.keys.length || this.op || this.count || this.reg) {
        this.resetPending();
        return;
      }
      if (this.mode.startsWith("visual")) this.exitVisual();
      this.resetPending();
      return;
    }
    // counts
    if (!this.keys.length && /^[0-9]$/.test(key) && (key !== "0" || (this.op ? this.count2 : this.count))) {
      if (this.op) this.count2 += key;
      else this.count += key;
      this.changeKeys.pop();
      this.changeKeys.push("\u0001" + key); // marker so . can strip counts
      return;
    }
    if (key === '"' && !this.keys.length && !this.op) {
      this.awaitingReg = true;
      return;
    }
    this.keys.push(key);
    const name = this.keys.join("\u0000");
    const table = this.table;

    // An operator key repeated (dd, cc, >>, gUU, gUgU, gcc): linewise on count lines
    if (this.op) {
      const opKeys = this.op.keys.join("\u0000");
      const full = opKeys + "\u0000" + name;
      const lineKeys = [opKeys + "\u0000" + opKeys, ...(this.op.def.lineKeys ?? [])];
      if (lineKeys.includes(full)) {
        this.keys = [];
        this.applyLinewiseOp();
        return;
      }
      if (lineKeys.some((lk) => lk.startsWith(full + "\u0000"))) return;
    }

    const def = table.get(name);
    let longer = false;
    for (const k2 of table.keys()) if (k2.startsWith(name + "\u0000")) {
      longer = true;
      break;
    }
    if (def && !longer) return this.begin(def, name);
    if (def && longer) {
      // Ambiguous in the core tables only for plugin keys; prefer the longer one when the
      // next key extends it. Store and wait.
      return;
    }
    if (longer) return;
    // Previous keys formed a complete command with a longer alternative: run it, then this key
    if (this.keys.length > 1) {
      const prevName = this.keys.slice(0, -1).join("\u0000");
      const prevDef = table.get(prevName);
      if (prevDef) {
        this.keys = this.keys.slice(0, -1);
        this.begin(prevDef, prevName);
        this.commandKey(key);
        return;
      }
    }
    // unknown command
    this.resetPending();
  }

  private begin(def: Def, name: string) {
    const spec = def.args;
    if (spec !== undefined && spec !== 0) {
      this.pendingArgs = { def, name, args: [], spec };
      if ("onArgs" in def && def.onArgs) def.onArgs(this, []);
      return;
    }
    this.execute(def, name, []);
  }

  private get totalCount(): { count: number; has: boolean } {
    const a = this.count ? parseInt(this.count, 10) : 0;
    const b = this.count2 ? parseInt(this.count2, 10) : 0;
    if (!a && !b) return { count: 1, has: false };
    return { count: (a || 1) * (b || 1), has: true };
  }

  private execute(def: Def, name: string, args: string[]) {
    const { count, has } = this.totalCount;
    const visual = this.mode.startsWith("visual");
    switch (def.kind) {
      case "operator": {
        if (visual) {
          this.keys = [];
          this.applyVisualOp(def, name, args);
          return;
        }
        if (this.op) {
          // a different operator while one is pending: cancel
          this.resetPending();
          return;
        }
        this.op = { name, def, args, keys: [...this.keys] };
        this.keys = [];
        this.mode = "operator-pending";
        return;
      }
      case "motion": {
        const ctx: MotionCtx = { count, hasCount: has, args, op: this.op?.name ?? null, visual };
        if (this.op) {
          const res = def.fn(ctx, this);
          this.keys = [];
          if (!res) return this.resetPending();
          this.applyOpMotion(res);
          return;
        }
        const res = def.fn(ctx, this);
        this.keys = [];
        this.count = "";
        this.reg = null;
        this.changeKeys = [];
        if (res) this.moveTo(res);
        return;
      }
      case "object": {
        const ctx = { count, hasCount: has, args, op: this.op?.name ?? null, visual, inner: def.inner };
        const r = def.fn(ctx, this);
        this.keys = [];
        if (this.op) {
          if (!r) return this.resetPending();
          this.applyOpRange(r);
          return;
        }
        if (visual && r) this.selectRange(r);
        this.count = "";
        this.reg = null;
        return;
      }
      case "action": {
        const reg = this.reg;
        const isChange = def.change;
        const keysForRepeat = [...this.changeKeys];
        this.keys = [];
        this.count = "";
        this.count2 = "";
        this.reg = null;
        this.op = null;
        if (this.mode === "operator-pending") this.mode = "normal";
        if (isChange) this.startChange();
        def.fn(this, { count, hasCount: has, reg, args });
        if (isChange) {
          if (this.mode === "insert" || this.mode === "replace") return; // finished at <Esc>
          this.recordChange(keysForRepeat, count, has, reg);
          this.endChange();
        } else if (this.mode !== "insert" && this.mode !== "replace") this.changeKeys = [];
        return;
      }
    }
  }

  private recordChange(keys: string[], count: number, hasCount: boolean, reg: string | null) {
    if (this.replaying) return;
    const stripped = keys.filter((k) => !k.startsWith("\u0001"));
    // drop a leading "x register prefix; we keep the register separately
    while (stripped[0] === '"') stripped.splice(0, 2);
    this.lastChange = { kind: "keys", keys: stripped, count, hasCount, reg };
    this.changeKeys = [];
  }

  // ---------------------------------------------------------------- operators

  private applyLinewiseOp() {
    const { count } = this.totalCount;
    const start = this.cursor.line;
    const end = Math.min(this.doc.lines - 1, start + count - 1);
    const range: Range = { from: { line: start, ch: 0 }, to: { line: end, ch: 0 }, linewise: true, doubled: true };
    this.finishOp(range);
  }

  private applyOpMotion(res: MotionResult) {
    const start = res.from ?? this.cursor;
    let end = res.pos;
    let linewise = !!res.linewise;
    let inclusive = !!res.inclusive;
    let from = minPos(start, end);
    let to = maxPos(start, end);
    if (res.jump) this.setJumpMark();
    if (linewise) return this.finishOp({ from: { line: from.line, ch: 0 }, to: { line: to.line, ch: 0 }, linewise: true });
    if (inclusive) to = { line: to.line, ch: Math.min(to.ch + 1, this.doc.len(to.line)) };
    else if (to.ch === 0 && to.line > from.line && cmpPos(from, to) !== 0) {
      // :help exclusive: end in column 0 moves back to the end of the previous line
      const fnb = /\S/.exec(this.doc.line(from.line));
      const startAtOrBeforeFirstNonBlank = !fnb || from.ch <= fnb.index;
      to = { line: to.line - 1, ch: this.doc.len(to.line - 1) };
      if (startAtOrBeforeFirstNonBlank && this.op!.name !== this.k("y") && false) linewise = true;
      if (startAtOrBeforeFirstNonBlank) {
        return this.finishOp({ from: { line: from.line, ch: 0 }, to: { line: to.line, ch: 0 }, linewise: true });
      }
    }
    this.finishOp({ from, to, linewise });
  }

  private applyOpRange(r: Range) {
    this.finishOp(r);
  }

  private finishOp(range: Range) {
    const op = this.op!;
    if (op.def.argsAfterMotion !== undefined) {
      this.pendingOpRange = range;
      this.pendingArgs = { def: op.def, name: op.name, args: [], spec: op.def.argsAfterMotion, afterMotion: true };
      op.def.onArgs?.(this, []);
      return;
    }
    this.runOp(range, op.args);
  }

  private pendingOpRange: Range | null = null;
  private pendingVisualMode: Mode | null = null;

  private finishOperatorArgs(args: string[]) {
    const range = this.pendingOpRange!;
    this.pendingOpRange = null;
    this.runOp(range, [...this.op!.args, ...args]);
  }

  private runOp(range: Range, args: string[]) {
    const op = this.op!;
    const { count, has } = this.totalCount;
    const reg = this.reg;
    const keysForRepeat = [...this.changeKeys];
    this.op = null;
    this.keys = [];
    this.count = "";
    this.count2 = "";
    this.reg = null;
    this.mode = "normal";
    if (op.def.change) this.startChange();
    const visualMode = this.pendingVisualMode;
    this.pendingVisualMode = null;
    const r = op.def.fn(this, range, { count, reg, args, visualMode });
    if (r) this.setCursor(r);
    this.setMarkRaw("[", range.from);
    if (op.def.change) {
      if ((this.mode as Mode) === "insert") return;
      this.recordChange(keysForRepeat, count, has, reg);
      this.endChange();
    } else this.changeKeys = [];
    this.curswant = this.cursor.ch;
  }

  private applyVisualOp(def: OperatorDef, name: string, args: string[]) {
    const range = this.visualRange();
    const mode = this.mode;
    const reg = this.reg;
    const lines = range.to.line - range.from.line + (range.linewise || range.block ? 1 : 1);
    const cols = range.block ? range.block.right - range.block.left : range.linewise ? 0 : range.to.line === range.from.line ? range.to.ch - range.from.ch : range.to.ch;
    const opKeys = [...this.changeKeys];
    this.saveVisual();
    this.mode = "normal";
    this.count = "";
    this.reg = null;
    if (def.argsAfterMotion !== undefined) {
      this.op = { name, def, args, keys: [] };
      this.pendingOpRange = range;
      this.pendingVisualMode = mode;
      this.pendingArgs = { def, name, args: [], spec: def.argsAfterMotion, afterMotion: true };
      def.onArgs?.(this, []);
      return;
    }
    if (def.change) this.startChange();
    const r = def.fn(this, range, { count: 1, reg, args, visualMode: mode });
    if (r) this.setCursor(r);
    if (def.change && !this.replaying) {
      this.lastChange = { kind: "visual", keys: opKeys.filter((k) => !k.startsWith("\u0001")), mode, lines, cols, reg };
    }
    this.changeKeys = [];
    if (def.change && (this.mode as Mode) !== "insert") this.endChange();
    this.curswant = this.cursor.ch;
  }

  // ---------------------------------------------------------------- change tracking & undo

  startChange() {
    if (this.inChange) return;
    this.inChange = true;
    this.host.checkpoint?.();
    this.undoMeta.push({ ...this.cursor });
    this.redoMeta = [];
  }
  endChange() {
    this.inChange = false;
  }

  undo(count = 1) {
    for (let i = 0; i < count; i++) {
      const line = this.host.undo?.();
      if (line === null || line === undefined) {
        this.setMessage("Already at oldest change");
        break;
      }
      const meta = this.undoMeta.pop();
      if (meta) this.redoMeta.push(meta);
      if (meta && (meta.line === line || meta.line === line - 1)) this.setCursor(this.doc.clip(meta));
      else this.setCursor({ line, ch: this.doc.firstNonBlank(Math.min(line, this.doc.lines - 1)) });
    }
  }
  redo(count = 1) {
    for (let i = 0; i < count; i++) {
      const line = this.host.redo?.();
      if (line === null || line === undefined) {
        this.setMessage("Already at newest change");
        break;
      }
      const meta = this.redoMeta.pop();
      if (meta) this.undoMeta.push(meta);
      if (meta && meta.line === line) this.setCursor(this.doc.clip(meta));
      else this.setCursor({ line, ch: this.doc.firstNonBlank(Math.min(line, this.doc.lines - 1)) });
    }
  }

  // ---------------------------------------------------------------- editing primitives

  /** All edits go through here so marks follow the text. */
  replace(text: string, from: Pos, to: Pos = from) {
    const removedLines = to.line - from.line;
    const addedLines = text.split("\n").length - 1;
    const delta = addedLines - removedLines;
    this.host.replaceRange(text, from, to);
    if (delta !== 0) {
      for (const [k, p] of this.marks) {
        if (p.line > to.line) this.marks.set(k, { line: p.line + delta, ch: p.ch });
        else if (p.line > from.line && delta < 0 && p.line <= to.line) this.marks.set(k, { line: from.line, ch: p.ch });
      }
    }
    const endLines = text.split("\n");
    const end = addedLines === 0 ? { line: from.line, ch: from.ch + text.length } : { line: from.line + addedLines, ch: endLines[endLines.length - 1].length };
    this.marks.set("[", { ...from });
    this.marks.set("]", end.ch > 0 ? { line: end.line, ch: end.ch - 1 } : end);
    this.marks.set(".", { ...from });
  }

  getText(from: Pos, to: Pos): string {
    return this.doc.text(from, to);
  }

  /** Text of a range as a register. */
  rangeText(r: Range): Register {
    if (r.block) {
      const out: string[] = [];
      for (let l = r.from.line; l <= r.to.line; l++) {
        const s = this.doc.line(l);
        out.push(s.slice(r.block.left, r.block.right === Infinity ? s.length : r.block.right));
      }
      return { text: out.join("\n"), linewise: false, blockwise: true };
    }
    if (r.linewise) {
      const out: string[] = [];
      for (let l = r.from.line; l <= r.to.line; l++) out.push(this.doc.line(l));
      return { text: out.join("\n") + "\n", linewise: true };
    }
    return { text: this.doc.text(r.from, r.to), linewise: false };
  }

  /** Deletes a range; returns where the cursor goes. */
  deleteRange(r: Range): Pos {
    if (r.block) {
      for (let l = r.from.line; l <= r.to.line; l++) {
        const len = this.doc.len(l);
        const right = r.block.right === Infinity ? len : Math.min(len, r.block.right);
        if (r.block.left < len) this.replace("", { line: l, ch: r.block.left }, { line: l, ch: right });
      }
      return this.doc.clip({ line: r.from.line, ch: r.block.left });
    }
    if (r.linewise) {
      const last = this.doc.lines - 1;
      if (r.from.line === 0 && r.to.line >= last) {
        this.replace("", { line: 0, ch: 0 }, { line: last, ch: this.doc.len(last) });
        return { line: 0, ch: 0 };
      }
      if (r.to.line >= last) {
        this.replace("", { line: r.from.line - 1, ch: this.doc.len(r.from.line - 1) }, { line: last, ch: this.doc.len(last) });
        const l = r.from.line - 1;
        return this.wantCol(l);
      }
      this.replace("", { line: r.from.line, ch: 0 }, { line: r.to.line + 1, ch: 0 });
      return this.wantCol(r.from.line);
    }
    this.replace("", r.from, r.to);
    return this.doc.clip(r.from);
  }

  /** Column for a line after a linewise change ('nostartofline': keep curswant). */
  wantCol(line: number): Pos {
    return { line, ch: Math.min(this.curswant, this.doc.maxCol(line)) };
  }

  /** Writes a yank or delete into registers following Vim's rules. */
  storeRegister(reg: string | null, value: Register, kind: "yank" | "delete") {
    if (reg === "_") return;
    if (reg === "+" || reg === "*") {
      this.host.clipboardWrite?.(value.text);
      this.registers.set(reg, value);
      this.registers.set('"', value);
      return;
    }
    if (reg && /[a-z]/.test(reg)) {
      this.registers.set(reg, value);
    } else if (reg && /[A-Z]/.test(reg)) {
      const r = reg.toLowerCase();
      const old = this.registers.get(r);
      if (old) {
        const lw = old.linewise || value.linewise;
        const text = old.linewise && !value.linewise ? old.text + value.text : !old.linewise && value.linewise ? old.text + "\n" + value.text : old.text + value.text;
        this.registers.set(r, { text, linewise: lw });
      } else this.registers.set(r, value);
      this.registers.set('"', this.registers.get(r)!);
      return;
    }
    if (!reg || reg === '"') {
      if (kind === "yank") this.registers.set("0", value);
      else if (value.linewise || value.text.includes("\n")) {
        for (let i = 9; i > 1; i--) {
          const prev = this.registers.get(String(i - 1));
          if (prev) this.registers.set(String(i), prev);
        }
        this.registers.set("1", value);
      } else this.registers.set("-", value);
    } else if (/[0-9]/.test(reg)) this.registers.set(reg, value);
    if (kind === "delete" && reg && /[a-z]/.test(reg) && (value.linewise || value.text.includes("\n"))) {
      for (let i = 9; i > 1; i--) {
        const prev = this.registers.get(String(i - 1));
        if (prev) this.registers.set(String(i), prev);
      }
      this.registers.set("1", value);
    }
    this.registers.set('"', value);
    if (this.opts.clipboard && (!reg || reg === '"')) this.host.clipboardWrite?.(value.text);
  }

  readRegister(reg: string | null): Register | null {
    const r = reg ?? '"';
    if (r === "+" || r === "*" || (this.opts.clipboard && r === '"' && this.host.clipboardRead)) {
      const text = this.host.clipboardRead?.();
      if (text !== undefined) {
        const cached = this.registers.get(r);
        if (cached && cached.text === text) return cached;
        if (r === '"' && this.registers.get('"')?.text === text) return this.registers.get('"')!;
        return { text, linewise: text.endsWith("\n") };
      }
    }
    if (r === ".") return this.registers.get(".") ?? null;
    if (r === "/") return this.lastSearch ? { text: this.lastSearch.pattern, linewise: false } : null;
    if (r === ":") return this.cmdHistory.length ? { text: this.cmdHistory[this.cmdHistory.length - 1], linewise: false } : null;
    return this.registers.get(/[A-Z]/.test(r) ? r.toLowerCase() : r) ?? null;
  }

  // ---------------------------------------------------------------- cursor & modes

  setCursor(p: Pos, allowEol = false) {
    const insertish = this.mode === "insert" || this.mode === "replace" || allowEol;
    const vis = this.mode.startsWith("visual");
    this.cursor = this.doc.clip(p, insertish || (vis && false));
  }

  moveTo(res: MotionResult) {
    if (res.jump) this.setJumpMark();
    const vis = this.mode.startsWith("visual");
    let p = res.pos;
    if (vis && res.from) this.anchor = res.from;
    if (vis) {
      // In visual mode the cursor may sit on the line break when $ is used
      const line = Math.max(0, Math.min(this.doc.lines - 1, p.line));
      p = { line, ch: Math.max(0, Math.min(p.ch, Math.max(0, this.doc.len(line) - (res.want === Infinity ? 1 : 1)))) };
      this.cursor = p;
    } else this.setCursor(p);
    if (res.want !== undefined) this.curswant = res.want;
    else if (!res.keepWant) this.curswant = this.cursor.ch;
  }

  setJumpMark() {
    this.marks.set("'", { ...this.cursor });
    this.jumps = this.jumps.slice(0, this.jumpIdx);
    const last = this.jumps[this.jumps.length - 1];
    if (!last || last.line !== this.cursor.line) this.jumps.push({ ...this.cursor });
    if (this.jumps.length > 100) this.jumps.shift();
    this.jumpIdx = this.jumps.length;
  }

  setMarkRaw(name: string, p: Pos) {
    this.marks.set(name, { ...p });
  }

  enterInsert(kind: string, count: number, at?: Pos) {
    if (at) this.cursor = this.doc.clip(at, true);
    this.mode = kind === "R" ? "replace" : "insert";
    this.insertState = {
      kind,
      count,
      start: { ...this.cursor },
      typed: [],
      replaced: [],
      oneShot: false,
      aiLine: -1,
      block: null,
      text: "",
    };
    this.startChange();
  }

  enterVisual(mode: Mode) {
    this.anchor = { ...this.cursor };
    this.mode = mode;
  }

  /**
   * Starts a visual selection from outside the keyboard (a selection in the PDF): anchor to
   * cursor, both inclusive. gv brings it back later, as for one made with v.
   */
  selectVisual(anchor: Pos, cursor: Pos, mode: "visual" | "visual-line" = "visual") {
    if (this.mode.startsWith("visual")) this.exitVisual();
    this.anchor = this.doc.clip(anchor);
    this.cursor = this.doc.clip(cursor);
    this.curswant = this.cursor.ch;
    this.mode = mode;
    this.saveVisual();
  }

  exitVisual() {
    this.saveVisual();
    this.mode = "normal";
    this.cursor = this.doc.clip(this.cursor);
  }

  saveVisual() {
    if (!this.mode.startsWith("visual")) return;
    this.lastVisual = { mode: this.mode, anchor: { ...this.anchor }, cursor: { ...this.cursor }, want: this.curswant };
    const a = minPos(this.anchor, this.cursor);
    const b = maxPos(this.anchor, this.cursor);
    if (this.mode === "visual-block") {
      this.marks.set("<", { line: a.line, ch: Math.min(this.anchor.ch, this.cursor.ch) });
      this.marks.set(">", { line: b.line, ch: Math.max(this.anchor.ch, this.cursor.ch) });
    } else {
      this.marks.set("<", this.mode === "visual-line" ? { line: a.line, ch: 0 } : a);
      this.marks.set(">", this.mode === "visual-line" ? { line: b.line, ch: Math.max(0, this.doc.len(b.line)) } : b);
    }
  }

  /** The current visual selection as an operator range. */
  visualRange(): Range {
    const a = minPos(this.anchor, this.cursor);
    const b = maxPos(this.anchor, this.cursor);
    if (this.mode === "visual-line") return { from: { line: a.line, ch: 0 }, to: { line: b.line, ch: 0 }, linewise: true };
    if (this.mode === "visual-block") {
      const left = Math.min(this.anchor.ch, this.cursor.ch);
      const right = this.curswant === Infinity ? Infinity : Math.max(this.anchor.ch, this.cursor.ch) + 1;
      return { from: { line: a.line, ch: left }, to: { line: b.line, ch: right === Infinity ? 0 : right }, linewise: false, block: { left, right } };
    }
    const endLen = this.doc.len(b.line);
    const to = b.ch >= endLen ? (b.line + 1 < this.doc.lines ? { line: b.line + 1, ch: 0 } : { line: b.line, ch: endLen }) : { line: b.line, ch: b.ch + 1 };
    return { from: a, to, linewise: false };
  }

  /** Selects a text-object range in visual mode. */
  selectRange(r: Range) {
    if (r.linewise && this.mode === "visual") this.mode = "visual-line";
    const sameSpot = cmpPos(this.anchor, this.cursor) === 0;
    const end = r.linewise ? { line: r.to.line, ch: 0 } : this.prevPos(r.to);
    if (sameSpot || cmpPos(r.from, minPos(this.anchor, this.cursor)) < 0) this.anchor = r.from;
    this.cursor = end;
    this.curswant = this.cursor.ch;
  }

  /** The position before an exclusive end. */
  prevPos(p: Pos): Pos {
    if (p.ch > 0) return { line: p.line, ch: p.ch - 1 };
    if (p.line > 0) return { line: p.line - 1, ch: Math.max(0, this.doc.len(p.line - 1)) };
    return p;
  }

  setMessage(text: string, kind: "info" | "error" = "info") {
    this.message = text;
    this.host.message?.(text, kind);
  }

  /** Reads keys until <CR> into a prompt (surround's tag and environment names). */
  prompt(label: string, done: (text: string | null) => void) {
    this.cmdline = {
      prefix: label,
      text: "",
      onDone: (t) => done(t),
      onCancel: () => done(null),
    };
  }

  // ---------------------------------------------------------------- . and macros

  repeatLastChange(count: number, hasCount: boolean) {
    const lc = this.lastChange;
    if (!lc) return;
    this.replaying++;
    try {
      if (lc.kind === "keys") {
        const c = hasCount ? count : lc.count;
        const regPrefix = lc.reg && lc.reg !== '"' ? ['"', /[1-8]/.test(lc.reg) ? String(Number(lc.reg) + 1) : lc.reg] : [];
        const keys = [...regPrefix, ...(c > 1 || (lc.hasCount && !hasCount) || hasCount ? String(c).split("") : []), ...lc.keys];
        if (regPrefix.length && /[1-8]/.test(lc.reg!)) lc.reg = String(Number(lc.reg) + 1);
        if (hasCount) {
          lc.count = count;
          lc.hasCount = true;
        }
        this.noremapDepth++;
        try {
          for (const k of keys) this.dispatch(k);
        } finally {
          this.noremapDepth--;
        }
      } else {
        // visual: same size from the cursor
        const start = this.cursor;
        this.mode = lc.mode;
        this.anchor = { ...start };
        const endLine = Math.min(this.doc.lines - 1, start.line + lc.lines - 1);
        if (lc.mode === "visual-line") this.cursor = { line: endLine, ch: start.ch };
        else if (lc.mode === "visual-block") this.cursor = { line: endLine, ch: start.ch + Math.max(0, lc.cols - 1) };
        else this.cursor = lc.lines > 1 ? { line: endLine, ch: Math.max(0, lc.cols - 1) } : { line: start.line, ch: start.ch + Math.max(0, lc.cols - 1) };
        this.noremapDepth++;
        try {
          for (const k of lc.keys) this.dispatch(k);
        } finally {
          this.noremapDepth--;
        }
      }
    } finally {
      this.replaying--;
    }
  }

  playMacro(reg: string, count: number) {
    const r = this.readRegister(reg === "@" ? (this.lastMacro ?? "@") : reg);
    if (!r) return;
    this.lastMacro = reg === "@" ? this.lastMacro : reg;
    const keys = parseKeys(r.text.replace(/\n$/, r.linewise ? "\n" : "").replace(/\n/g, "<CR>"));
    for (let i = 0; i < count; i++) for (const k of keys) this.mapAndDispatch(k);
  }
  lastMacro: string | null = null;

  // ---------------------------------------------------------------- insert mode

  private insertKey(key: string) {
    const st = this.insertState!;
    const fn = this.insertKeys.get(key);
    if (key === "<Esc>" || key === "<C-c>" || key === "<C-[>") {
      this.leaveInsert();
      return;
    }
    if (!this.replayingInsert) st.typed.push(key);
    if (fn) {
      fn(this);
      return;
    }
    if (key.length > 1 && key.startsWith("<")) return; // unhandled special key
    this.typeChar(key);
  }

  replayingInsert = false;

  typeChar(c: string) {
    const st = this.insertState!;
    const cur = this.cursor;
    if (this.mode === "replace" && cur.ch < this.doc.len(cur.line)) {
      st.replaced.push(this.doc.char(cur));
      this.replace(c, cur, { line: cur.line, ch: cur.ch + 1 });
    } else {
      if (this.mode === "replace") st.replaced.push("");
      this.replace(c, cur);
    }
    this.cursor = { line: cur.line, ch: cur.ch + c.length };
    st.text += c;
    st.aiLine = -1;
    if (this.opts.textwidth > 0 && c !== " ") this.autoWrap();
  }

  private autoWrap() {
    const tw = this.opts.textwidth;
    const line = this.doc.line(this.cursor.line);
    if (this.cursor.ch <= tw) return;
    // break at the last blank before textwidth
    let brk = -1;
    for (let i = Math.min(tw, line.length - 1); i > 0; i--) if (line[i] === " ") {
      brk = i;
      break;
    }
    if (brk <= 0) return;
    const indent = /^\s*/.exec(line)![0];
    let s = brk;
    while (s > 0 && line[s - 1] === " ") s--;
    this.replace("\n" + indent, { line: this.cursor.line, ch: s }, { line: this.cursor.line, ch: brk + 1 });
    this.cursor = { line: this.cursor.line + 1, ch: indent.length + (this.cursor.ch - brk - 1) };
  }

  newlineInInsert() {
    const st = this.insertState!;
    const cur = this.cursor;
    const line = this.doc.line(cur.line);
    // an autoindent-only line loses its indent when Enter is pressed again
    let before = line.slice(0, cur.ch);
    if (st.aiLine === cur.line && /^\s*$/.test(line)) {
      this.replace("", { line: cur.line, ch: 0 }, { line: cur.line, ch: line.length });
      before = "";
    }
    const indent = this.opts.autoindent ? /^\s*/.exec(line)![0].slice(0, Math.min(cur.ch, /^\s*/.exec(line)![0].length)) : "";
    const startCh = before === "" && st.aiLine === cur.line ? 0 : cur.ch;
    // trailing blanks before the cursor are kept, leading blanks after it are kept too (Vim keeps)
    this.replace("\n" + indent, { line: cur.line, ch: startCh });
    this.cursor = { line: cur.line + 1, ch: indent.length };
    st.aiLine = indent.length ? cur.line + 1 : -1;
    st.text += "\n";
  }

  leaveInsert() {
    const st = this.insertState!;
    // repeat for a count
    if (st.count > 1 && !this.replayingInsert) {
      const typed = [...st.typed];
      this.replayingInsert = true;
      try {
        for (let i = 1; i < st.count; i++) {
          if (st.kind === "o" || st.kind === "O") this.openLine(st.kind === "o", true);
          for (const k of typed) this.insertKey(k);
        }
      } finally {
        this.replayingInsert = false;
      }
    }
    // remove an autoindent nobody typed after
    if (st.aiLine === this.cursor.line && /^\s+$/.test(this.doc.line(this.cursor.line))) {
      this.replace("", { line: this.cursor.line, ch: 0 }, { line: this.cursor.line, ch: this.doc.len(this.cursor.line) });
      this.cursor = { line: this.cursor.line, ch: 0 };
    }
    // block insert / append: copy the text to the other lines
    if (st.block && st.start.line === this.cursor.line && !st.text.includes("\n")) {
      const text = this.doc.line(st.start.line).slice(st.start.ch, this.cursor.ch);
      if (text) {
        for (let l = st.block.lines[0] + 1; l <= st.block.lines[1]; l++) {
          const len = this.doc.len(l);
          if (st.block.toEol) this.replace(text, { line: l, ch: len });
          else if (st.block.append) {
            const col = st.block.col;
            if (len < col) this.replace(" ".repeat(col - len) + text, { line: l, ch: len });
            else this.replace(text, { line: l, ch: col });
          } else if (len >= st.block.col) this.replace(text, { line: l, ch: st.block.col });
        }
      }
    }
    if (st.block) this.cursor = { line: st.block.lines[0], ch: st.block.left + 1 };
    this.registers.set(".", { text: st.text, linewise: false });
    this.lastInsertPos = { ...this.cursor };
    this.marks.set("^", { ...this.cursor });
    this.mode = "normal";
    this.insertState = null;
    if (st.oneShot) {
      // <C-o> returned here already
    }
    this.cursor = this.doc.clip({ line: this.cursor.line, ch: this.cursor.ch - 1 });
    this.curswant = this.cursor.ch;
    // finish the change that started insert
    if (!this.replaying && !st.block) {
      const keys = this.changeKeys.filter((k) => !k.startsWith("\u0001"));
      while (keys[0] === '"') keys.splice(0, 2);
      const count = st.count;
      // the keys before insert typed text: recorded in changeKeys; typed keys appended
      this.lastChange = { kind: "keys", keys: [...keys, ...st.typed, "<Esc>"], count, hasCount: count > 1, reg: null };
    } else if (!this.replaying && st.block && this.lastChange?.kind === "visual") {
      this.lastChange.keys = [...this.lastChange.keys, ...st.typed, "<Esc>"];
    }
    this.changeKeys = [];
    this.endChange();
  }

  openLine(below: boolean, fromRepeat = false) {
    const l = this.cursor.line;
    const line = this.doc.line(l);
    const indent = this.opts.autoindent ? /^\s*/.exec(line)![0] : "";
    if (below) {
      this.replace("\n" + indent, { line: l, ch: line.length });
      this.cursor = { line: l + 1, ch: indent.length };
    } else {
      this.replace(indent + "\n", { line: l, ch: 0 });
      this.cursor = { line: l, ch: indent.length };
    }
    if (this.insertState) this.insertState.aiLine = indent.length ? this.cursor.line : -1;
    void fromRepeat;
  }

  // ---------------------------------------------------------------- command line

  openCmdline(prefix: string, onDone: (t: string) => void, initial = "") {
    this.cmdline = { prefix, text: initial, onDone };
    this.histIdx = -1;
  }
  private histIdx = -1;

  private cmdlineKey(key: string) {
    const c = this.cmdline!;
    if (c.readRegister) {
      c.readRegister = false;
      const r = this.readRegister(key === "<C-w>" ? null : key);
      if (key === "<C-w>") {
        const w = this.wordUnderCursor();
        if (w) c.text += w.word;
      } else if (r) c.text += r.text.replace(/\n$/, "");
      return;
    }
    if (key !== "<Tab>" && key !== "<S-Tab>") c.comp = undefined;
    if (!/^<(Up|Down|C-p|C-n)>$/.test(key)) {
      this.histIdx = -1;
      c.histPrefix = undefined;
    }
    switch (key) {
      case "<Esc>":
      case "<C-c>":
        this.cmdline = null;
        c.onCancel?.();
        return;
      case "<CR>": {
        this.cmdline = null;
        c.onDone(c.text);
        return;
      }
      case "<BS>":
        if (!c.text) {
          this.cmdline = null;
          c.onCancel?.();
          return;
        }
        c.text = c.text.slice(0, -1);
        return;
      case "<C-u>":
        c.text = "";
        return;
      case "<C-w>":
        c.text = c.text.replace(/(\w+|[^\w\s]+)?\s*$/, "");
        return;
      case "<C-r>":
        c.readRegister = true;
        return;
      case "<Up>":
      case "<Down>":
      case "<C-p>":
      case "<C-n>": {
        c.comp = undefined;
        const hist = c.prefix === ":" ? this.cmdHistory : this.searchHistory;
        if (!hist.length) return;
        if (this.histIdx < 0) {
          this.histIdx = hist.length;
          c.histPrefix = c.text;
        }
        const pre = c.histPrefix ?? "";
        const dir = key === "<Up>" || key === "<C-p>" ? -1 : 1;
        let i = this.histIdx + dir;
        while (i >= 0 && i < hist.length && !hist[i].startsWith(pre)) i += dir;
        if (i < 0) return; // nothing older matches: stay put
        this.histIdx = Math.min(hist.length, i);
        c.text = this.histIdx >= hist.length ? pre : hist[this.histIdx];
        return;
      }
      case "<Tab>":
      case "<S-Tab>": {
        if (c.prefix !== ":" || !this.completer) return;
        if (!c.comp) {
          const list = this.completer(c.text);
          if (!list.length) return;
          c.comp = { base: c.text, list, i: -1 };
        }
        const n = c.comp.list.length + 1; // the typed text is the last stop
        c.comp.i = (((c.comp.i < 0 ? (key === "<Tab>" ? -1 : n - 1) : c.comp.i) + (key === "<Tab>" ? 1 : -1)) % n + n) % n;
        c.text = c.comp.i === c.comp.list.length ? c.comp.base : c.comp.list[c.comp.i];
        return;
      }
    }
    if (key.length > 1 && key.startsWith("<") && key !== "<") return;
    c.text += key;
  }

  // ---------------------------------------------------------------- helpers for commands

  wordUnderCursor(): { word: string; start: number; end: number; keyword: boolean } | null {
    const line = this.doc.line(this.cursor.line);
    let i = this.cursor.ch;
    // find first keyword char at or after cursor
    while (i < line.length && !this.doc.isKeyword(line[i])) i++;
    let keyword = true;
    if (i >= line.length) {
      // non-blank fallback
      i = this.cursor.ch;
      while (i < line.length && /\s/.test(line[i])) i++;
      if (i >= line.length) return null;
      keyword = false;
      let s = i;
      while (s > 0 && !/\s/.test(line[s - 1]) && !this.doc.isKeyword(line[s - 1])) s--;
      let e = i;
      while (e < line.length && !/\s/.test(line[e]) && !this.doc.isKeyword(line[e])) e++;
      return { word: line.slice(s, e), start: s, end: e, keyword };
    }
    let s = i;
    while (s > 0 && this.doc.isKeyword(line[s - 1])) s--;
    let e = i;
    while (e < line.length && this.doc.isKeyword(line[e])) e++;
    return { word: line.slice(s, e), start: s, end: e, keyword };
  }

  regex(pattern: string): RegExp | null {
    return buildRegex(pattern, this.opts);
  }

  /** Finds the next match of pattern from p (exclusive), wrapping. */
  searchFrom(pattern: string, p: Pos, forward: boolean, count = 1, acceptAtCursor = false): Pos | null {
    const re = this.regex(pattern);
    if (!re) {
      this.setMessage("E486: Pattern not found: " + pattern, "error");
      return null;
    }
    let cur = p;
    let first = true;
    for (let n = 0; n < count; n++) {
      const found = this.searchOnce(re, cur, forward, first && acceptAtCursor);
      first = false;
      if (!found) {
        this.setMessage("E486: Pattern not found: " + pattern, "error");
        return null;
      }
      cur = found;
    }
    return cur;
  }

  private searchOnce(re: RegExp, p: Pos, forward: boolean, acceptAt: boolean): Pos | null {
    const lines = this.doc.lines;
    const matchesIn = (l: number): number[] => {
      const s = this.doc.line(l);
      const out: number[] = [];
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(s))) {
        out.push(m.index);
        if (m[0].length === 0) re.lastIndex++;
        if (re.lastIndex > s.length) break;
      }
      return out;
    };
    if (forward) {
      for (let i = 0; i <= lines; i++) {
        const l = (p.line + i) % lines;
        if (!this.opts.wrapscan && p.line + i >= lines) return null;
        const ms = matchesIn(l);
        const hit = i === 0 ? ms.find((c) => (acceptAt ? c >= p.ch : c > p.ch)) : i === lines ? ms.find((c) => c <= p.ch) : ms[0];
        if (hit !== undefined) {
          if (p.line + i >= lines) this.setMessage("search hit BOTTOM, continuing at TOP");
          return { line: l, ch: hit };
        }
      }
    } else {
      for (let i = 0; i <= lines; i++) {
        const l = (((p.line - i) % lines) + lines) % lines;
        if (!this.opts.wrapscan && p.line - i < 0) return null;
        const ms = matchesIn(l);
        const cands = i === 0 ? ms.filter((c) => c < p.ch) : i === lines ? ms.filter((c) => c >= p.ch) : ms;
        if (cands.length) {
          if (p.line - i < 0) this.setMessage("search hit TOP, continuing at BOTTOM");
          return { line: l, ch: cands[cands.length - 1] };
        }
      }
    }
    return null;
  }

  /** Runs keys as an unmapped command from inside another command (D -> d$). */
  noremapRun(keys: string) {
    const saved = this.changeKeys;
    this.changeKeys = [];
    this.noremapDepth++;
    try {
      for (const k of parseKeys(keys)) this.dispatch(k);
    } finally {
      this.noremapDepth--;
    }
    void saved;
  }

  /** Set by insert-mode <C-o>: run one normal command, then go back to insert. */
  oneShotInsert: { st: InsertState; atEnd: boolean; line: number; armed?: boolean } | null = null;

  private get idle(): boolean {
    return !this.keys.length && !this.op && !this.pendingArgs && !this.count && !this.reg && !this.awaitingReg && !this.cmdline && !this.keyHook && !this.mapBuf.length;
  }

  /** Runs an ex command line (without the leading colon). */
  ex(line: string) {
    runEx(this, line);
  }
}

function argsComplete(spec: ArgSpec, args: string[]): boolean {
  return typeof spec === "number" ? args.length >= spec : spec(args);
}

// =======================================================================================
// Core commands

import { installCore } from "./core.js";
import { runEx } from "./ex.js";
export { escapeRe };
