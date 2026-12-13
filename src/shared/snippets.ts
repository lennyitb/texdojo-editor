// Snippet documents: a file of \snippet{title} blocks, each built as its own small page.
// The same reading of the file as the server's (texdojo snippets.rs), for the editor's
// snippet commands: which snippet the cursor is in, its text, where a new one goes.

export interface SnippetSpan {
  /** Line of its \snippet command and its last line, from 1. */
  line: number;
  end: number;
  title: string;
}

/** The \snippet lines of a file, with the line each one ends on. */
export function parseSnippets(text: string): SnippetSpan[] {
  const lines = text.split("\n");
  const found: { line: number; title: string }[] = [];
  lines.forEach((raw, i) => {
    const l = raw.trimStart();
    if (!l.startsWith("\\snippet")) return;
    let rest = l.slice("\\snippet".length);
    if (/^[A-Za-z]/.test(rest)) return; // \snippets… is another command
    rest = rest.trimStart();
    if (rest.startsWith("[")) {
      const e = rest.indexOf("]");
      if (e < 0) return;
      rest = rest.slice(e + 1).trimStart();
    }
    let title = "";
    if (rest.startsWith("{")) {
      let depth = 0;
      let end = rest.length;
      for (let j = 0; j < rest.length; j++) {
        if (rest[j] === "{") depth++;
        else if (rest[j] === "}" && --depth === 0) {
          end = j;
          break;
        }
      }
      title = rest.slice(1, end).trim();
    }
    found.push({ line: i + 1, title });
  });
  const total = text.endsWith("\n") ? lines.length - 1 : lines.length;
  return found.map((f, i) => ({ ...f, end: i + 1 < found.length ? found[i + 1].line - 1 : Math.max(f.line, total) }));
}

/** The snippet holding `line` (from 1), if any. */
export function snippetAtLine(spans: SnippetSpan[], line: number): SnippetSpan | null {
  return spans.find((s) => s.line <= line && line <= s.end) ?? null;
}

/** A snippet's body: the lines after its \snippet line, without blank lines at either end. */
export function snippetBody(text: string, s: SnippetSpan): string {
  const lines = text.split("\n").slice(s.line, s.end);
  while (lines.length && !lines[0].trim()) lines.shift();
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  return lines.join("\n");
}

/**
 * Where a new snippet goes for a cursor on `line` (from 1): after the snippet the cursor is
 * in (or at the end), as `\snippet{title}` and an empty line to type in. Returns the 0-based
 * line to insert before, the text, and the 0-based line of the empty body line.
 */
export function newSnippet(text: string, line: number, title = ""): { at: number; insert: string; body: number } {
  const spans = parseSnippets(text);
  const cur = snippetAtLine(spans, line);
  const lines = text.split("\n");
  const last = text.endsWith("\n") ? lines.length - 1 : lines.length;
  let at = cur ? cur.end : last; // 0-based: before the line after the snippet
  // keep one blank line between snippets
  while (at > 0 && !lines[at - 1]?.trim() && at - 1 >= (cur?.line ?? 0)) at--;
  const insert = `\n\\snippet{${title}}\n\n`;
  return { at, insert, body: at + 2 };
}
