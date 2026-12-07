// Vim key notation: "d2w", "ciw<Esc>", "<C-v>jj$A;<Esc>". Each token is one key.

const NAMED: Record<string, string> = {
  esc: "<Esc>",
  cr: "<CR>",
  enter: "<CR>",
  return: "<CR>",
  bs: "<BS>",
  backspace: "<BS>",
  tab: "<Tab>",
  space: " ",
  lt: "<",
  bar: "|",
  bslash: "\\",
  del: "<Del>",
  left: "<Left>",
  right: "<Right>",
  up: "<Up>",
  down: "<Down>",
  home: "<Home>",
  end: "<End>",
  nop: "<Nop>",
  leader: "<Leader>",
};

/** Splits key notation into tokens. Unknown <...> sequences are taken literally. */
export function parseKeys(s: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "<") {
      const j = s.indexOf(">", i + 1);
      if (j > i + 1) {
        const tok = normalizeKey(s.slice(i, j + 1));
        if (tok) {
          out.push(tok);
          i = j;
          continue;
        }
      }
    }
    out.push(s[i]);
  }
  return out;
}

/** Canonical form of a <...> token, or null when it is not one. */
export function normalizeKey(tok: string): string | null {
  const inner = tok.slice(1, -1);
  const lower = inner.toLowerCase();
  if (NAMED[lower]) return NAMED[lower];
  const m = /^((?:[CSAMD]-)+)(.+)$/i.exec(inner);
  if (m) {
    // canonical modifier order C, S, M (A is M), D: <S-M-Left>, <S-D-BS>
    const set = new Set(m[1].toUpperCase().split("-").filter(Boolean).map((x) => (x === "A" ? "M" : x)));
    const mod = ["C", "S", "M", "D"].filter((x) => set.has(x)).join("-");
    let key = m[2];
    if (key.length > 1) {
      const named = NAMED[key.toLowerCase()];
      if (!named) return null;
      key = named.length === 1 ? named : named.slice(1, -1);
    } else if (mod === "C") key = key.toLowerCase();
    return `<${mod}-${key}>`;
  }
  return null;
}

/** Back to notation, for showing and for nvim. */
export function keysToString(keys: string[]): string {
  return keys.map((k) => (k === "<" ? "<lt>" : k)).join("");
}

/** A DOM KeyboardEvent to a token, or null for lone modifiers. */
export function keyFromEvent(e: { key: string; ctrlKey: boolean; altKey: boolean; metaKey: boolean; shiftKey: boolean }): string | null {
  const k = e.key;
  if (k === "Shift" || k === "Control" || k === "Alt" || k === "Meta" || k === "CapsLock") return null;
  const special: Record<string, string> = {
    Escape: "<Esc>",
    Enter: "<CR>",
    Backspace: "<BS>",
    Tab: "<Tab>",
    Delete: "<Del>",
    ArrowLeft: "<Left>",
    ArrowRight: "<Right>",
    ArrowUp: "<Up>",
    ArrowDown: "<Down>",
    Home: "<Home>",
    End: "<End>",
  };
  if (e.ctrlKey && !e.metaKey) {
    if (k === "[") return "<Esc>";
    const base = special[k] ? special[k].slice(1, -1) : k.length === 1 ? k.toLowerCase() : null;
    return base ? `<C-${base}>` : null;
  }
  // macOS text navigation: ⌥ and ⌘ with arrows, ⌫ and ⌦ (src/vim/mac.ts gives them meaning)
  const nav = k.startsWith("Arrow") || k === "Backspace" || k === "Delete";
  if ((e.metaKey || e.altKey) && nav) return `<${e.shiftKey ? "S-" : ""}${e.metaKey ? "D" : "M"}-${special[k].slice(1, -1)}>`;
  if (e.metaKey) return null; // Cmd shortcuts belong to the app
  if (special[k]) return e.shiftKey && k === "Tab" ? "<S-Tab>" : special[k];
  if (k.length === 1) return k;
  return null;
}
