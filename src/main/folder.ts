// Reading a local LaTeX project folder to start a document from it. Follows the CLI's
// rules for what counts as source: no dotfiles (but .latexmkrc), no build output, no
// Python caches or minted output, nothing over 100 MB.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { FolderScan } from "../shared/types.js";

const ARTIFACT_EXTS = ["aux", "fls", "fdb_latexmk", "synctex.gz", "synctex", "synctex(busy)", "xdv", "bcf", "run.xml"];
const MAIN_ARTIFACT_EXTS = ["pdf", "log", "out", "toc", "lof", "lot", "bbl", "blg", "nav", "snm", "vrb", "idx", "ind", "ilg", "glo", "gls", "glg", "ist", "loa", "lol", "thm", "dvi"];
const MAX_FILE = 100 * 1024 * 1024;
const MAX_FILES = 5000;
/** Dotfiles that belong to a LaTeX project. */
const KEEP_DOT = new Set([".latexmkrc", ".texdojoignore"]);

export type { FolderScan };

function ignoredName(name: string) {
  if (name.startsWith(".")) return !KEEP_DOT.has(name);
  return name === "__pycache__" || name === "node_modules" || name.startsWith("_minted") || name.endsWith(".pyc");
}

export function scanFolder(dir: string): FolderScan {
  const all: { path: string; size: number }[] = [];
  const skipped: FolderScan["skipped"] = [];
  const walk = (rel: string) => {
    for (const ent of readdirSync(join(dir, rel), { withFileTypes: true })) {
      const p = rel ? `${rel}/${ent.name}` : ent.name;
      if (ignoredName(ent.name)) continue;
      if (ent.isSymbolicLink()) {
        skipped.push({ path: p, why: "a link" });
        continue;
      }
      if (ent.isDirectory()) {
        walk(p);
        continue;
      }
      if (!ent.isFile()) continue;
      if (ARTIFACT_EXTS.some((e) => ent.name.endsWith(`.${e}`))) continue;
      const size = statSync(join(dir, p)).size;
      if (size > MAX_FILE) {
        skipped.push({ path: p, why: "over 100 MB" });
        continue;
      }
      if (all.length >= MAX_FILES) {
        skipped.push({ path: p, why: `more than ${MAX_FILES} files` });
        continue;
      }
      all.push({ path: p, size });
    }
  };
  walk("");

  const mains = all
    .filter((f) => f.path.endsWith(".tex") && f.size < 4 * 1024 * 1024)
    .filter((f) => /^[^%\n]*\\documentclass/m.test(readFileSync(join(dir, f.path), "utf8")))
    .map((f) => f.path)
    .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  // build output beside a top-level main file: thesis.pdf, thesis.log, ...
  const stems = new Set(mains.filter((m) => !m.includes("/")).map((m) => m.slice(0, -4)));
  const files = all.filter((f) => {
    if (f.path.includes("/")) return true;
    const out = MAIN_ARTIFACT_EXTS.some((e) => [...stems].some((s) => f.path === `${s}.${e}`));
    return !out;
  });
  let engine: FolderScan["engine"] = null;
  if (files.some((f) => f.path === ".latexmkrc")) {
    const m = /^\s*\$pdf_mode\s*=\s*(\d)/m.exec(readFileSync(join(dir, ".latexmkrc"), "utf8"));
    engine = m ? (({ "1": "pdflatex", "4": "lualatex", "5": "xelatex" }) as Record<string, FolderScan["engine"]>)[m[1]] ?? null : null;
  }
  return { dir, files, mains, skipped, bytes: files.reduce((n, f) => n + f.size, 0), engine };
}

function rank(p: string) {
  const depth = p.split("/").length - 1;
  const name = p.split("/").pop()!;
  return depth * 10 + (name === "main.tex" ? 0 : 1);
}
