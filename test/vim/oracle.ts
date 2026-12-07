// Runs differential cases in neovim, with results cached in oracle.json so tests also run
// where nvim is not installed (CI). Delete the cache or add cases to refresh it.

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { MemoryHost } from "../../src/vim/memhost.js";
import { VimEngine } from "../../src/vim/engine.js";
import { installPlugins } from "../../src/vim/plugins/index.js";

export interface OracleCase {
  id: string;
  lines: string[];
  cursor: [number, number];
  keys: string;
  setup?: string;
}

export interface Outcome {
  lines: string[];
  cursor: [number, number];
  mode: string;
  reg: string;
  regtype: string;
  err?: string | null;
}

const BASE_SETUP = "set sw=2 et ts=8 noic noscs tw=0";

export function makeCase(text: string, keys: string, setup = ""): OracleCase {
  const lines = text.split("\n");
  let cursor: [number, number] = [0, 0];
  const at = lines.findIndex((l) => l.includes("|"));
  if (at >= 0) {
    const k = lines[at].indexOf("|");
    cursor = [at, k];
    lines[at] = lines[at].slice(0, k) + lines[at].slice(k + 1);
  }
  const id = createHash("sha1").update(JSON.stringify([lines, cursor, keys, setup])).digest("hex").slice(0, 12);
  return { id, lines, cursor, keys, setup };
}

const cachePath = fileURLToPath(new URL("./oracle.json", import.meta.url));
const luaPath = fileURLToPath(new URL("../../scripts/nvim-oracle.lua", import.meta.url));

export function nvimAvailable(): boolean {
  try {
    execFileSync("nvim", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/** Expected outcomes for the cases, running nvim for any not in the cache. */
export function oracle(cases: OracleCase[], plugins = false): Map<string, Outcome> {
  const cache: Record<string, Outcome> = existsSync(cachePath) ? JSON.parse(readFileSync(cachePath, "utf8")) : {};
  const missing = cases.filter((c) => !cache[c.id]);
  if (missing.length && nvimAvailable() && !plugins) {
    const dir = mkdtempSync(join(tmpdir(), "vim-oracle-"));
    const inFile = join(dir, "cases.json");
    const outFile = join(dir, "out.json");
    writeFileSync(inFile, JSON.stringify(missing.map((c) => ({ ...c, setup: c.setup ? c.setup : "" }))));
    execFileSync("nvim", ["--headless", "--clean", "-u", "NONE", "-i", "NONE", "-n", "-l", luaPath, inFile, outFile], { stdio: "pipe", timeout: 120_000 });
    const out: (Outcome & { id: string })[] = JSON.parse(readFileSync(outFile, "utf8"));
    for (const o of out) {
      const { id, ...rest } = o;
      cache[id] = rest;
    }
    const sorted = Object.fromEntries(Object.keys(cache).sort().map((k) => [k, cache[k]]));
    writeFileSync(cachePath, JSON.stringify(sorted, null, 0).replace(/\},"/g, '},\n"'));
  }
  return new Map(cases.filter((c) => cache[c.id]).map((c) => [c.id, cache[c.id]]));
}

/** Runs a case in our engine. */
export function runEngine(c: OracleCase, withPlugins = true): Outcome & { engine: VimEngine } {
  const host = new MemoryHost(c.lines.join("\n"));
  const e = new VimEngine(host);
  if (withPlugins) installPlugins(e);
  e.ex(BASE_SETUP);
  if (c.setup) e.ex(c.setup);
  e.cursor = { line: c.cursor[0], ch: c.cursor[1] };
  e.curswant = c.cursor[1];
  let err: string | null = null;
  try {
    e.feed(c.keys);
  } catch (x) {
    err = String(x);
  }
  const mode = e.mode === "normal" ? "n" : e.mode === "insert" ? "i" : e.mode.startsWith("visual") ? "v" : e.mode;
  if (e.mode !== "normal") e.feed("<Esc>");
  if (e.cmdline) e.feed("<Esc>");
  const r = e.registers.get('"');
  const regtype = !r ? "v" : r.blockwise ? "\u0016" + Math.max(...r.text.split("\n").map((s) => s.length)) : r.linewise ? "V" : "v";
  return { lines: [...host.lines], cursor: [e.cursor.line, e.cursor.ch], mode, reg: r?.text ?? "", regtype, err, engine: e };
}
