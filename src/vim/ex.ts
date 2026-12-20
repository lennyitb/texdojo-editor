// Ex commands: ranges, :s, :g/:v, :d, :y, :m, :t, :j, :> :<, :normal, :sort, :set, :map, :noh,
// :{N}. Anything else (:w, :q, :e, app commands) goes to host.exCommand.

import type { VimEngine } from "./engine.js";
import { putRegister, joinLines, shiftLine } from "./core.js";
import { expandReplacement } from "./regex.js";
import type { Pos } from "./types.js";

const P = (line: number, ch: number): Pos => ({ line, ch });

const ABBREV: [string, string][] = [
  ["s", "substitute"],
  ["g", "global"],
  ["v", "vglobal"],
  ["d", "delete"],
  ["y", "yank"],
  ["m", "move"],
  ["t", "t"],
  ["co", "copy"],
  ["j", "join"],
  ["norm", "normal"],
  ["noh", "nohlsearch"],
  ["sor", "sort"],
  ["se", "set"],
  ["pu", "put"],
  ["u", "undo"],
  ["red", "redo"],
  ["ma", "mark"],
  ["k", "mark"],
  ["le", "left"],
  ["ri", "right"],
  ["ce", "center"],
  ["nm", "nmap"],
  ["nn", "nnoremap"],
  ["vm", "vmap"],
  ["vn", "vnoremap"],
  ["xm", "xmap"],
  ["xn", "xnoremap"],
  ["om", "omap"],
  ["ono", "onoremap"],
  ["im", "imap"],
  ["ino", "inoremap"],
  ["no", "noremap"],
  ["map", "map"],
  ["nun", "nunmap"],
  ["unm", "unmap"],
  ["iu", "iunmap"],
  ["vu", "vunmap"],
  ["let", "let"],
  ["reg", "registers"],
  ["marks", "marks"],
  ["delm", "delmarks"],
];

/** Full names of the ex commands the engine runs itself, for completion. */
export const EX_NAMES: string[] = [...new Set([...ABBREV.map(([, full]) => full), "substitute", "nohlsearch", "registers", "marks", "delmarks"])].filter((n) => /^[a-z]/.test(n)).sort();

function fullName(name: string): string {
  if (!name) return name;
  for (const [short, full] of ABBREV) if (full.startsWith(name) && name.startsWith(short)) return full;
  return name;
}

interface Parsed {
  range: [number, number] | null;
  hasRange: boolean;
  name: string;
  bang: boolean;
  args: string;
}

export function runEx(e: VimEngine, input: string) {
  let line = input.replace(/^[:\s]+/, "");
  if (!line) return;
  // | separates commands, except inside :g and :normal and patterns
  const p = parse(e, line);
  if (!p) return;
  execParsed(e, p, line);
}

function execParsed(e: VimEngine, p: Parsed, raw: string) {
  const { range, name, bang, args, hasRange } = p;
  const cur = e.cursor.line;
  const r: [number, number] = range ?? [cur, cur];
  const startChange = () => e.startChange();
  const endChange = () => e.endChange();

  // a bare range: go to the line
  if (!name) {
    if (hasRange) {
      const l = Math.max(0, Math.min(e.doc.lines - 1, r[1]));
      e.setJumpMark();
      e.setCursor(P(l, e.doc.firstNonBlank(l)));
    }
    return;
  }

  const plugin = e.exCommands.get(name);
  if (plugin) return plugin(e, range, args, bang, hasRange);

  switch (name) {
    case "substitute":
    case "&":
    case "~":
      startChange();
      substitute(e, r, name === "substitute" ? args : "", name !== "substitute");
      endChange();
      return;
    case "global":
    case "vglobal":
      startChange();
      global(e, hasRange ? r : [0, e.doc.lines - 1], args, name === "vglobal" || bang);
      endChange();
      return;
    case "delete": {
      startChange();
      const { reg, count } = regCount(args);
      const [a, b] = countRange(r, count, e);
      const val = e.rangeText({ from: P(a, 0), to: P(b, 0), linewise: true });
      e.storeRegister(reg, val, "delete");
      e.setCursor(e.deleteRange({ from: P(a, 0), to: P(b, 0), linewise: true }));
      endChange();
      return;
    }
    case "yank": {
      const { reg, count } = regCount(args);
      const [a, b] = countRange(r, count, e);
      e.storeRegister(reg, e.rangeText({ from: P(a, 0), to: P(b, 0), linewise: true }), "yank");
      return;
    }
    case "move": {
      const dest = parseAddress(e, args.trim());
      if (dest === null) return;
      const [a, b] = r;
      if (dest >= a && dest < b) return e.setMessage("E134: Cannot move a range of lines into itself", "error");
      startChange();
      const val = e.rangeText({ from: P(a, 0), to: P(b, 0), linewise: true });
      const n = b - a + 1;
      // insert after dest (dest may be -1 for line 0)
      const text = val.text.replace(/\n$/, "");
      if (dest >= b) {
        e.replace("\n" + text, P(dest, e.doc.len(dest)));
        e.deleteRange({ from: P(a, 0), to: P(b, 0), linewise: true });
        e.setCursor(P(dest, e.doc.firstNonBlank(dest)));
      } else {
        e.deleteRange({ from: P(a, 0), to: P(b, 0), linewise: true });
        if (dest < 0) e.replace(text + "\n", P(0, 0));
        else e.replace("\n" + text, P(dest, e.doc.len(dest)));
        const last = dest + n;
        e.setCursor(P(last, e.doc.firstNonBlank(last)));
      }
      endChange();
      return;
    }
    case "copy":
    case "t": {
      const dest = parseAddress(e, args.trim());
      if (dest === null) return;
      startChange();
      const val = e.rangeText({ from: P(r[0], 0), to: P(r[1], 0), linewise: true });
      const text = val.text.replace(/\n$/, "");
      if (dest < 0) e.replace(text + "\n", P(0, 0));
      else e.replace("\n" + text, P(dest, e.doc.len(dest)));
      const last = dest + (r[1] - r[0] + 1);
      e.setCursor(P(last, e.doc.firstNonBlank(last)));
      endChange();
      return;
    }
    case "join": {
      startChange();
      const { count } = regCount(args);
      let [a, b] = r;
      if (count) {
        a = r[1];
        b = r[1] + count - 1;
      } else if (a === b) b = a + 1;
      b = Math.min(e.doc.lines - 1, b);
      if (b > a) {
        joinLines(e, a, b, !bang);
        e.setCursor(P(a, e.doc.firstNonBlank(a)));
      }
      endChange();
      return;
    }
    case ">":
    case "<": {
      startChange();
      const n = 1 + (args.match(/[<>]/g)?.length ?? 0);
      for (let l = r[0]; l <= r[1]; l++) shiftLine(e, l, name === ">" ? n : -n);
      e.setCursor(P(r[1], e.doc.firstNonBlank(r[1])));
      endChange();
      return;
    }
    case "normal": {
      const keys = args.replace(/^\s/, "");
      const lines: number[] = [];
      if (range) for (let l = r[0]; l <= r[1]; l++) lines.push(l);
      else lines.push(cur);
      // track lines through edits with marks
      const marks = lines.map((l, i) => {
        const k = `\u0002n${i}`;
        e.marks.set(k, P(l, 0));
        return k;
      });
      for (const k of marks) {
        const m = e.marks.get(k)!;
        if (m.line >= e.doc.lines) continue;
        if (range) e.setCursor(P(m.line, 0));
        if (bang) e.noremapRun(keys);
        else e.feed(keys);
        // :normal ends any pending insert or command
        if (e.mode === "insert" || e.mode === "replace") e.feed("<Esc>");
        if (e.mode.startsWith("visual")) e.feed("<Esc>");
        if (e.cmdline) e.feed("<Esc>");
      }
      for (const k of marks) e.marks.delete(k);
      return;
    }
    case "nohlsearch":
      e.hlsearch = false;
      return;
    case "sort": {
      startChange();
      sortLines(e, hasRange ? r : [0, e.doc.lines - 1], args, bang);
      endChange();
      return;
    }
    case "put": {
      const reg = args.trim()[0] ?? null;
      const rv = e.readRegister(reg);
      if (!rv) return;
      startChange();
      e.setCursor(P(r[1], 0));
      putRegister(e, { text: rv.text.endsWith("\n") ? rv.text : rv.text + "\n", linewise: true }, !bang, 1, false);
      endChange();
      return;
    }
    case "undo":
      e.undo(1);
      return;
    case "redo":
      e.redo(1);
      return;
    case "mark": {
      const m = args.trim()[0];
      if (m) e.setMarkRaw(m, P(r[1], 0));
      return;
    }
    case "delmarks":
      if (bang) for (const k of [...e.marks.keys()]) if (/[a-z]/.test(k)) e.marks.delete(k);
      for (const k of args.replace(/\s/g, "")) e.marks.delete(k);
      return;
    case "set":
      setOptions(e, args);
      return;
    case "let": {
      const m = /^\s*(g:)?mapleader\s*=\s*(["'])(.*)\2\s*$/.exec(args);
      if (m) e.opts.leader = m[3].replace(/\\\\/g, "\\") || "\\";
      return;
    }
    case "map":
    case "noremap":
    case "nmap":
    case "nnoremap":
    case "vmap":
    case "vnoremap":
    case "xmap":
    case "xnoremap":
    case "omap":
    case "onoremap":
    case "imap":
    case "inoremap": {
      const m = /^\s*((?:<(?:silent|buffer|nowait|expr|unique)>\s*)*)(\S+)\s+(.*)$/i.exec(args);
      if (!m) return;
      const nore = name.includes("nore");
      const letter = name.startsWith("map") || name.startsWith("noremap") ? (bang ? "ic" : "nvo") : name[0] === "x" ? "v" : name[0];
      e.map(letter, m[2], m[3], nore);
      return;
    }
    case "unmap":
    case "nunmap":
    case "vunmap":
    case "iunmap": {
      const letter = name === "unmap" ? "nvo" : name[0];
      e.unmap(letter, args.trim());
      return;
    }
    case "registers": {
      const lines = [...e.registers.entries()].map(([k, v]) => `"${k}  ${v.text.replace(/\n/g, "^J").slice(0, 60)}`);
      e.setMessage(lines.join("\n"));
      return;
    }
    case "marks": {
      const lines = [...e.marks.entries()].filter(([k]) => !k.startsWith("\u0002")).map(([k, v]) => ` ${k}  ${v.line + 1}  ${v.ch}`);
      e.setMessage(lines.join("\n"));
      return;
    }
  }
  if (e.host.exCommand?.(name, args, bang)) return;
  e.setMessage(`E492: Not an editor command: ${raw}`, "error");
}

function regCount(args: string): { reg: string | null; count: number } {
  const m = /^\s*([a-zA-Z"0-9_+*-])?\s*(\d+)?\s*$/.exec(args);
  if (!m) return { reg: null, count: 0 };
  if (m[1] && /\d/.test(m[1]) && !m[2]) return { reg: null, count: Number(m[1]) };
  return { reg: m[1] ?? null, count: m[2] ? Number(m[2]) : 0 };
}

function countRange(r: [number, number], count: number, e: VimEngine): [number, number] {
  if (!count) return r;
  return [r[1], Math.min(e.doc.lines - 1, r[1] + count - 1)];
}

function parse(e: VimEngine, line: string): Parsed | null {
  let i = 0;
  const addrs: number[] = [];
  let hasRange = false;
  const skip = () => {
    while (line[i] === " ") i++;
  };
  skip();
  if (line[i] === "%") {
    addrs.push(0, e.doc.lines - 1);
    hasRange = true;
    i++;
  } else {
    let last = e.cursor.line;
    while (i < line.length) {
      const a = parseAddrAt(e, line, i, last);
      if (!a) break;
      hasRange = true;
      addrs.push(a.line);
      last = a.line;
      i = a.end;
      skip();
      if (line[i] === ",") {
        i++;
        skip();
        continue;
      }
      if (line[i] === ";") {
        i++;
        e.cursor = P(Math.max(0, Math.min(e.doc.lines - 1, a.line)), 0);
        skip();
        continue;
      }
      break;
    }
  }
  skip();
  let name: string;
  const m = /^([a-zA-Z]+|[&~<>!=@#]|)/.exec(line.slice(i))!;
  name = m[1];
  // :s/ :g/ etc. take any delimiter right after a short name
  i += name.length;
  // names like "s" followed by a letter delimiter are rare; handle :s#a#b#
  let bang = false;
  if (line[i] === "!" && name !== "!") {
    bang = true;
    i++;
  }
  let args = line.slice(i);
  if (name === "<" || name === ">") {
    // collect repeated >>>
  }
  // a name like "s" may have been followed by digits/flags, e.g. :s2 — leave to args
  const full = fullName(name);
  // :substitute with alphabetic suffix like :sno, :smagic: not supported; treat ":sg" etc. as s + flags
  // a command the app or a plugin knows (:spell) is never read that way
  if (full === name && /^s[gcieInp#lr&]+$/.test(name) && name !== "set" && name !== "sort" && !e.exCommands.has(name) && !e.isAppEx?.(name)) {
    args = name.slice(1) + args;
    name = "substitute";
  } else name = full;
  let range: [number, number] | null = null;
  if (addrs.length === 1) range = [addrs[0], addrs[0]];
  else if (addrs.length >= 2) range = [addrs[addrs.length - 2], addrs[addrs.length - 1]];
  if (range && range[0] > range[1]) range = [range[1], range[0]];
  if (range) range = [Math.max(0, range[0]), Math.min(e.doc.lines - 1, range[1])];
  // a bare range like ":0" must still move
  if (!name && hasRange && addrs.length) range = [addrs[addrs.length - 1], addrs[addrs.length - 1]];
  return { range, hasRange, name, bang, args };
}

function parseAddrAt(e: VimEngine, s: string, i: number, cur: number): { line: number; end: number } | null {
  let line: number | null = null;
  const c = s[i];
  if (c === ".") {
    line = e.cursor.line;
    i++;
  } else if (c === "$") {
    line = e.doc.lines - 1;
    i++;
  } else if (c && /\d/.test(c)) {
    const m = /^\d+/.exec(s.slice(i))!;
    line = Number(m[0]) - 1;
    i += m[0].length;
  } else if (c === "'" && s[i + 1]) {
    const mk = e.marks.get(s[i + 1]);
    if (!mk) {
      e.setMessage("E20: Mark not set", "error");
      throw new Error("E20: Mark not set");
    }
    line = mk.line;
    i += 2;
  } else if (c === "/" || c === "?") {
    const end = findDelim(s, i + 1, c);
    const pat = s.slice(i + 1, end) || e.lastSearch?.pattern || "";
    const from = c === "/" ? P(cur, e.doc.len(cur)) : P(cur, 0);
    const p = e.searchFrom(pat, from, c === "/");
    if (!p) throw new Error("E486: Pattern not found");
    line = p.line;
    i = end < s.length ? end + 1 : end;
  } else if (c === "+" || c === "-") {
    line = cur;
  }
  if (line === null) return null;
  // offsets
  while (s[i] === "+" || s[i] === "-") {
    const sign = s[i] === "+" ? 1 : -1;
    i++;
    const m = /^\d+/.exec(s.slice(i));
    const n = m ? Number(m[0]) : 1;
    if (m) i += m[0].length;
    line += sign * n;
  }
  return { line, end: i };
}

export function parseAddress(e: VimEngine, s: string): number | null {
  if (s === "0") return -1;
  const a = parseAddrAt(e, s, 0, e.cursor.line);
  return a ? a.line : null;
}

function findDelim(s: string, i: number, d: string): number {
  for (; i < s.length; i++) {
    if (s[i] === "\\") {
      i++;
      continue;
    }
    if (s[i] === d) return i;
  }
  return s.length;
}

function substitute(e: VimEngine, r: [number, number], args: string, repeat: boolean) {
  let pattern: string;
  let rep: string;
  let flags: string;
  let count = 0;
  const a = args.replace(/^\s+/, "");
  if (repeat || !a || /^[&cegiInp#lr\d\s]*$/.test(a)) {
    const last = e.lastSubstitute;
    if (!last) return e.setMessage("E35: No previous regular expression", "error");
    pattern = last.pattern;
    rep = last.rep;
    const fl = a.replace(/\s|\d/g, "");
    flags = fl.startsWith("&") ? last.flags + fl.slice(1) : fl;
    const n = /\d+/.exec(a);
    if (n) count = Number(n[0]);
  } else {
    const delim = a[0];
    const pEnd = findDelim(a, 1, delim);
    pattern = a.slice(1, pEnd);
    const rEnd = pEnd < a.length ? findDelim(a, pEnd + 1, delim) : a.length;
    rep = pEnd < a.length ? a.slice(pEnd + 1, rEnd) : "";
    const rest = rEnd < a.length ? a.slice(rEnd + 1) : "";
    const fm = /^\s*([&cegiInp#lr]*)\s*(\d*)/.exec(rest)!;
    flags = fm[1];
    if (fm[2]) count = Number(fm[2]);
    if (!pattern) pattern = e.lastSearch?.pattern ?? e.lastSubstitute?.pattern ?? "";
    if (flags.startsWith("&") && e.lastSubstitute) flags = e.lastSubstitute.flags + flags.slice(1);
    // ~ in the replacement means the previous replacement
    if (e.lastSubstitute) rep = rep.replace(/(^|[^\\])~/g, (_m, pre) => pre + e.lastSubstitute!.rep.replace(/\$/g, "$$$$"));
  }
  if (count) r = [r[1], Math.min(e.doc.lines - 1, r[1] + count - 1)];
  e.lastSubstitute = { pattern, rep, flags: flags.replace(/&/g, "") };
  e.lastSearch = { pattern, forward: true };
  const opts = { ...e.opts };
  if (flags.includes("i")) opts.ignorecase = true;
  if (flags.includes("I")) opts.ignorecase = false;
  const global = flags.includes("g");
  const re = new RegExp(e.regex(pattern)?.source ?? "(?!)", "g" + (e.regex(pattern)?.flags.includes("i") || flags.includes("i") ? "i" : "") + "mu");
  if (flags.includes("I")) {
    // case sensitive
  }
  let lastLine = -1;
  let changed = 0;
  // Work line by line; replacements may add lines, so walk with an offset.
  let l = r[0];
  let end = r[1];
  while (l <= end && l < e.doc.lines) {
    const s = e.doc.line(l);
    re.lastIndex = 0;
    let out = "";
    let pos = 0;
    let any = false;
    let m: RegExpExecArray | null;
    while ((m = re.exec(s))) {
      any = true;
      out += s.slice(pos, m.index) + expandReplacement(rep, m, "");
      pos = m.index + m[0].length;
      if (m[0].length === 0) {
        if (m.index < s.length) out += s[m.index];
        pos = m.index + 1;
        re.lastIndex = m.index + 1;
      }
      if (!global) break;
    }
    if (any) {
      out += s.slice(pos);
      if (!flags.includes("n")) {
        e.replace(out, P(l, 0), P(l, s.length));
        const added = out.split("\n").length - 1;
        lastLine = l + added;
        end += added;
        l += added;
      }
      changed++;
    }
    l++;
  }
  if (!changed) {
    e.setMessage(`E486: Pattern not found: ${pattern}`, "error");
    return;
  }
  if (lastLine >= 0) e.setCursor(P(lastLine, e.doc.firstNonBlank(lastLine)));
}

function global(e: VimEngine, r: [number, number], args: string, invert: boolean) {
  const a = args.replace(/^\s+/, "");
  const delim = a[0];
  if (!delim) return;
  const pEnd = findDelim(a, 1, delim);
  const pattern = a.slice(1, pEnd) || e.lastSearch?.pattern || "";
  const cmd = pEnd < a.length ? a.slice(pEnd + 1) : "p";
  const re = e.regex(pattern);
  if (!re) return;
  e.lastSearch = { pattern, forward: true };
  const marks: string[] = [];
  for (let l = r[0]; l <= r[1]; l++) {
    re.lastIndex = 0;
    const hit = re.test(e.doc.line(l));
    if (hit !== invert) {
      const k = `\u0002g${l}`;
      e.marks.set(k, P(l, 0));
      marks.push(k);
    }
  }
  for (const k of marks) {
    const m = e.marks.get(k);
    if (!m || !e.marks.has(k)) continue;
    // a deleted line takes its mark to a neighbour; skip marks that collapsed onto a done line
    if (m.line >= e.doc.lines) continue;
    e.cursor = P(m.line, 0);
    const c = cmd.trim() || "p";
    if (c === "p" || c === "print") continue;
    runEx(e, c.replace(/^(d|delete)$/, ".d"));
  }
  // marks of deleted lines collapse; dedupe by removing all
  for (const k of marks) e.marks.delete(k);
}

function sortLines(e: VimEngine, r: [number, number], args: string, reverse: boolean) {
  const lines: string[] = [];
  for (let l = r[0]; l <= r[1]; l++) lines.push(e.doc.line(l));
  const numeric = args.includes("n");
  const unique = args.includes("u");
  const ic = args.includes("i");
  let out = [...lines];
  if (numeric) {
    const num = (s: string) => {
      const m = /-?\d+/.exec(s);
      return m ? Number(m[0]) : -Infinity;
    };
    out.sort((a, b) => num(a) - num(b));
  } else out.sort((a, b) => {
    const x = ic ? a.toLowerCase() : a;
    const y = ic ? b.toLowerCase() : b;
    return x < y ? -1 : x > y ? 1 : 0;
  });
  if (reverse) out.reverse();
  if (unique) out = out.filter((s, i) => i === 0 || (ic ? s.toLowerCase() !== out[i - 1].toLowerCase() : s !== out[i - 1]));
  e.replace(out.join("\n"), P(r[0], 0), P(r[1], e.doc.len(r[1])));
  e.setCursor(P(r[0], 0));
}

function setOptions(e: VimEngine, args: string) {
  const names: Record<string, keyof VimEngine["opts"]> = {
    ts: "tabstop",
    tabstop: "tabstop",
    sw: "shiftwidth",
    shiftwidth: "shiftwidth",
    et: "expandtab",
    expandtab: "expandtab",
    ai: "autoindent",
    autoindent: "autoindent",
    ic: "ignorecase",
    ignorecase: "ignorecase",
    scs: "smartcase",
    smartcase: "smartcase",
    ws: "wrapscan",
    wrapscan: "wrapscan",
    tw: "textwidth",
    textwidth: "textwidth",
    isk: "iskeyword",
    iskeyword: "iskeyword",
  };
  for (const part of args.trim().split(/\s+/)) {
    if (!part) continue;
    if (part === "hls" || part === "hlsearch") {
      e.hlsearch = true;
      continue;
    }
    if (part === "nohls" || part === "nohlsearch") {
      e.hlsearch = false;
      continue;
    }
    if (part.startsWith("clipboard=")) {
      e.opts.clipboard = /unnamed/.test(part);
      continue;
    }
    const m = /^(no)?([a-z]+)(!)?(?:([+-^]?=)(.*))?$/.exec(part);
    if (!m) continue;
    const key = names[m[2]];
    if (!key) {
      if (!m[4]) e.host.option?.(m[2], !m[1]);
      continue;
    }
    const opts = e.opts as unknown as Record<string, unknown>;
    if (m[4]) {
      const cur = opts[key];
      if (typeof cur === "number") {
        const v = Number(m[5]);
        opts[key] = m[4] === "+=" ? cur + v : m[4] === "-=" ? cur - v : v;
      } else opts[key] = m[4] === "+=" ? String(cur) + m[5].replace(/,/g, "") : m[5];
    } else if (m[3]) opts[key] = !opts[key];
    else opts[key] = !m[1];
  }
}
