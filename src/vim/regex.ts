// Vim regular expressions -> JavaScript RegExp source.
// Covers magic (default), \v very magic, \V very nomagic, \c/\C, \< \>, \zs \ze,
// \{n,m}, \= \? \+ \|, \( \) \%( \), and the common character classes.

export interface Translated {
  source: string;
  ignoreCase: boolean | null; // null: use the 'ignorecase'/'smartcase' options
}

export function translateVimRegex(pat: string): Translated {
  let mode: "m" | "v" | "V" = "m";
  let ignoreCase: boolean | null = null;
  let out = "";
  let zs = -1; // index in out where \zs was seen
  let ze = -1;
  let inClass = false;

  for (let i = 0; i < pat.length; i++) {
    const c = pat[i];
    if (inClass) {
      if (c === "]") inClass = false;
      if (c === "\\" && i + 1 < pat.length) {
        const n = pat[i + 1];
        out += n === "e" ? "\\x1b" : n === "t" ? "\\t" : n === "n" ? "\\n" : "\\" + n;
        i++;
        continue;
      }
      out += c;
      continue;
    }
    if (c === "\\" && i + 1 < pat.length) {
      const n = pat[++i];
      switch (n) {
        case "v":
          mode = "v";
          continue;
        case "m":
          mode = "m";
          continue;
        case "V":
          mode = "V";
          continue;
        case "M":
          mode = "m";
          continue;
        case "c":
          ignoreCase = true;
          continue;
        case "C":
          ignoreCase = false;
          continue;
        case "<":
        case ">":
          out += mode === "v" ? "\\" + n : "\\b";
          continue;
        case "z":
          if (pat[i + 1] === "s") {
            zs = out.length;
            i++;
            continue;
          }
          if (pat[i + 1] === "e") {
            ze = out.length;
            i++;
            continue;
          }
          out += "z";
          continue;
        case "%":
          if (pat[i + 1] === "(") {
            out += "(?:";
            i++;
            continue;
          }
          out += "%";
          continue;
        case "s":
        case "S":
        case "d":
        case "D":
        case "w":
        case "W":
          out += "\\" + n;
          continue;
        case "a":
          out += "[A-Za-z]";
          continue;
        case "A":
          out += "[^A-Za-z]";
          continue;
        case "l":
          out += "[a-z]";
          continue;
        case "L":
          out += "[^a-z]";
          continue;
        case "u":
          out += "[A-Z]";
          continue;
        case "U":
          out += "[^A-Z]";
          continue;
        case "x":
          out += "[0-9A-Fa-f]";
          continue;
        case "X":
          out += "[^0-9A-Fa-f]";
          continue;
        case "h":
          out += "[A-Za-z_]";
          continue;
        case "k":
        case "i":
        case "f":
        case "p":
          out += "[^\\s]";
          continue;
        case "t":
          out += "\\t";
          continue;
        case "n":
          out += "\\n";
          continue;
        case "e":
          out += "\\x1b";
          continue;
        case "r":
          out += "\\r";
          continue;
        case "_":
          if (pat[i + 1] === "s") {
            out += "[\\s\\n]";
            i++;
            continue;
          }
          out += "_";
          continue;
      }
      if (mode === "m" || mode === "V") {
        // In magic mode these are special only with a backslash
        if ("()|+?=".includes(n)) {
          out += n === "=" ? "?" : n;
          continue;
        }
        if (n === "{") {
          const j = pat.indexOf("}", i);
          if (j > 0) {
            let body = pat.slice(i + 1, j).replace(/\\$/, "");
            if (body.startsWith("-")) body = body.slice(1); // non-greedy: approximate
            out += "{" + (body === "" ? "0," : body.startsWith(",") ? "0" + body : body) + "}";
            i = j;
            continue;
          }
        }
        if (mode === "V" && "*.[~^$".includes(n)) {
          out += n === "[" ? "[" : n === "~" ? "~" : n;
          if (n === "[") inClass = true;
          continue;
        }
      }
      // very magic: backslash makes the char literal
      out += /[A-Za-z0-9]/.test(n) ? n : "\\" + n;
      continue;
    }
    if (mode === "V") {
      out += escapeRe(c);
      continue;
    }
    if (mode === "v") {
      if (c === "<" || c === ">") {
        out += "\\b";
        continue;
      }
      if (c === "=") {
        out += "?";
        continue;
      }
      if (c === "%" && pat[i + 1] === "(") {
        out += "(?:";
        i++;
        continue;
      }
      if (c === "{") {
        const j = pat.indexOf("}", i);
        if (j > 0) {
          let body = pat.slice(i + 1, j);
          if (body.startsWith("-")) body = body.slice(1);
          out += "{" + (body === "" ? "0," : body.startsWith(",") ? "0" + body : body) + "}";
          i = j;
          continue;
        }
      }
      if (c === "[") inClass = true;
      out += c;
      continue;
    }
    // magic
    if ("()|+?{}".includes(c)) {
      out += "\\" + c;
      continue;
    }
    if (c === "~") {
      out += "~";
      continue;
    }
    if (c === "[") {
      if (pat.indexOf("]", i + 2) > 0) inClass = true;
      else {
        out += "\\[";
        continue;
      }
    }
    if (c === "*" && (out === "" || out.endsWith("^"))) {
      out += "\\*";
      continue;
    }
    out += c;
  }
  if (zs >= 0 || ze >= 0) {
    const a = zs >= 0 ? zs : 0;
    const b = ze >= 0 ? ze : out.length;
    const pre = out.slice(0, a);
    const mid = out.slice(a, b);
    const post = out.slice(b);
    out = (pre ? `(?<=${pre})` : "") + mid + (post ? `(?=${post})` : "");
  }
  return { source: out, ignoreCase };
}

export function escapeRe(s: string): string {
  return s.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");
}

export function buildRegex(pat: string, opts: { ignorecase: boolean; smartcase: boolean }, global = true): RegExp | null {
  const t = translateVimRegex(pat);
  let ic = t.ignoreCase;
  if (ic === null) {
    ic = opts.ignorecase;
    if (ic && opts.smartcase && /[A-Z]/.test(pat.replace(/\\./g, ""))) ic = false;
  }
  try {
    return new RegExp(t.source, (global ? "g" : "") + (ic ? "i" : "") + "mu");
  } catch {
    try {
      return new RegExp(t.source, (global ? "g" : "") + (ic ? "i" : "") + "m");
    } catch {
      return null;
    }
  }
}

/** Expands a :s replacement for one match. */
export function expandReplacement(rep: string, m: RegExpExecArray, prevRep: string): string {
  let out = "";
  let caseOne: "u" | "l" | null = null;
  let caseAll: "U" | "L" | null = null;
  const push = (s: string) => {
    for (const ch of s) {
      let c = ch;
      if (caseOne) {
        c = caseOne === "u" ? c.toUpperCase() : c.toLowerCase();
        caseOne = null;
      } else if (caseAll) c = caseAll === "U" ? c.toUpperCase() : c.toLowerCase();
      out += c;
    }
  };
  for (let i = 0; i < rep.length; i++) {
    const c = rep[i];
    if (c === "\\" && i + 1 < rep.length) {
      const n = rep[++i];
      if (/[0-9]/.test(n)) push(m[Number(n)] ?? "");
      else if (n === "n" || n === "r") out += "\n";
      else if (n === "t") out += "\t";
      else if (n === "u" || n === "l") caseOne = n;
      else if (n === "U" || n === "L") caseAll = n;
      else if (n === "e" || n === "E") caseAll = null;
      else push(n);
      continue;
    }
    if (c === "&") {
      push(m[0]);
      continue;
    }
    if (c === "~") {
      push(prevRep);
      continue;
    }
    push(c);
  }
  return out;
}
