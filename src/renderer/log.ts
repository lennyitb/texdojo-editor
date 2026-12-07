// Reads a TeX log for errors and warnings with their files and lines.
//
// TeX prints "(./file.tex" when it opens a file and ")" when it closes it, so a stack of open
// files gives the file for each message. Errors start with "!" and name their line in a
// following "l.<n>" line; warnings name theirs in "on input line <n>" or "at lines a--b".

export interface Diagnostic {
  kind: "error" | "warning";
  file: string | null;
  /** 1-based, or null when the log gives none. */
  line: number | null;
  text: string;
}

const FILE_RE = /\((\.?\/?[^\s()]+\.(?:tex|sty|cls|bib|bbl|aux|toc|def|cfg|clo|ltx|lua|tikz|pgf))/g;

export function relPath(p: string): string {
  let s = p.startsWith("/work/") ? p.slice(6) : p;
  while (s.startsWith("./")) s = s.slice(2);
  return s;
}

export function parseLog(log: string): Diagnostic[] {
  // TeX wraps log lines at 79 characters; join the wrapped pieces back.
  const raw = log.split(/\r?\n/);
  const lines: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    let l = raw[i];
    while (l.length === 79 && i + 1 < raw.length) l += raw[++i];
    lines.push(l);
  }
  const out: Diagnostic[] = [];
  const stack: (string | null)[] = [];
  const top = () => {
    for (let i = stack.length - 1; i >= 0; i--) if (stack[i]) return stack[i];
    return null;
  };
  const seen = new Set<string>();
  const push = (d: Diagnostic) => {
    const k = `${d.kind}:${d.file}:${d.line}:${d.text}`;
    if (!seen.has(k)) {
      seen.add(k);
      out.push(d);
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.startsWith("!")) {
      let text = l.slice(1).trim();
      let line: number | null = null;
      for (let j = i + 1; j < Math.min(lines.length, i + 30); j++) {
        const m = /^l\.(\d+)\s?(.*)$/.exec(lines[j]);
        if (m) {
          line = Number(m[1]);
          if (m[2]) text += `  (${m[2].trim()})`;
          break;
        }
      }
      push({ kind: "error", file: localFile(top()), line, text });
      continue;
    }
    const fe = /^(\.?\/?[^\s:]+\.tex):(\d+):\s*(.*)$/.exec(l);
    if (fe) {
      push({ kind: "error", file: relPath(fe[1]), line: Number(fe[2]), text: fe[3] });
      continue;
    }
    const w = /^(?:LaTeX|Package [\w-]+|Class [\w-]+) Warning:\s*(.*)$/.exec(l);
    if (w) {
      let text = w[1];
      for (let j = i + 1; j < lines.length && /^\(\S+\)\s/.test(lines[j]); j++) text += " " + lines[j].replace(/^\(\S+\)\s+/, "");
      const m = /on input line (\d+)\.?/.exec(text);
      push({ kind: "warning", file: localFile(top()), line: m ? Number(m[1]) : null, text: text.replace(/\s+/g, " ").trim() });
    }
    const box = /^(Overfull|Underfull) \\[hv]box (.*?)(?:in paragraph |in alignment |detected )at lines? (\d+)(?:--(\d+))?/.exec(l);
    if (box && box[1] === "Overfull") {
      push({ kind: "warning", file: localFile(top()), line: Number(box[3]), text: `${box[1]} box ${box[2].trim()}` });
    }

    // track files; parentheses in messages are rare enough to ignore
    let k = 0;
    while (k < l.length) {
      const c = l[k];
      if (c === "(") {
        FILE_RE.lastIndex = k;
        const m = FILE_RE.exec(l);
        if (m && m.index === k) {
          stack.push(m[1]);
          k += m[0].length;
          continue;
        }
        stack.push(null);
      } else if (c === ")") stack.pop();
      k++;
    }
  }
  return out;
}

function localFile(p: string | null): string | null {
  if (!p) return null;
  const r = relPath(p);
  // only files of the document (not /usr/local/texlive/...)
  return r.startsWith("/") ? null : r;
}
