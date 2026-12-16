// Whole-line completions for vim's : line, in both apps: command names, then their arguments.

import { EX_NAMES } from "../vim/ex.js";
import { byEx, COMMANDS } from "./commands.js";

const SET_OPTIONS = ["tabstop=", "shiftwidth=", "expandtab", "noexpandtab", "autoindent", "ignorecase", "noignorecase", "smartcase", "nosmartcase", "wrapscan", "nowrapscan", "textwidth=", "iskeyword=", "hlsearch", "nohlsearch", "clipboard=unnamed", "autosave", "noautosave"];

/** The long name of the command an ex line runs, or "vim". */
export function exDescription(line: string): string {
  const name = /^[\s%.$\d,'<>+\-]*([A-Za-z]+)/.exec(line)?.[1];
  if (!name) return "";
  const c = byEx(name);
  return c ? c.label : EX_NAMES.includes(name) ? "vim" : "";
}

/** Whole-line completions for the : line: command names, then their arguments. */
export function completeEx(text: string, files: string[]): string[] {
  const head = /^(\s*[%.$\d,'<>+\-]*\s*)([A-Za-z]*)$/.exec(text);
  if (head) {
    const [, range, word] = head;
    const app = COMMANDS.filter((c) => !c.hidden).flatMap((c) => c.ex ?? []);
    const names = [...new Set([...app, ...EX_NAMES])];
    const exact = names.filter((n) => n.startsWith(word));
    const loose = word ? names.filter((n) => !n.startsWith(word) && n.toLowerCase().startsWith(word.toLowerCase())) : [];
    return [...exact.sort((a, b) => a.localeCompare(b)), ...loose].filter((n) => n !== word).map((n) => range + n);
  }
  const arg = /^(\s*[%.$\d,'<>+\-]*\s*)([A-Za-z]+)(!?\s+)(.*)$/.exec(text);
  if (!arg) return [];
  const [, range, name, sep, typed] = arg;
  let options: string[] = [];
  const c = byEx(name);
  if (c?.args?.includes("|")) options = c.args.split("|").map((x) => x.trim());
  else if (c?.id === "edit") options = [...files].sort();
  else if (name === "set" || name === "se") options = SET_OPTIONS;
  const last = typed.lastIndexOf(" ") + 1;
  const done = typed.slice(0, last);
  const word = typed.slice(last);
  return options.filter((o) => o.startsWith(word) && o !== word).map((o) => `${range}${name}${sep}${done}${o}`);
}
