// Claude's replies as markdown: paragraphs, headings, lists, quotes, fenced code, inline code,
// bold, italic and links. Built as DOM nodes from text (never innerHTML), so raw HTML in a
// reply shows as text. Math stays as its TeX source.

type Kid = Node | string;

function el(tag: string, cls: string | null, ...kids: Kid[]): HTMLElement {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  for (const k of kids) e.append(k);
  return e;
}

/** Inline markdown: `code`, **bold**, *italic* / _italic_, [text](url). */
export function inline(text: string, onLink?: (url: string) => void): Kid[] {
  const out: Kid[] = [];
  const re = /(`+)([\s\S]*?[^`])\1(?!`)|\*\*([^*\n]+?)\*\*|__([^_\n]+?)__|\*([^*\s][^*\n]*?)\*|(?<![\w\\])_([^_\s][^_\n]*?)_(?!\w)|\[([^\]\n]+)\]\(([^)\s]+)\)/g;
  let at = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > at) out.push(text.slice(at, m.index));
    if (m[1]) out.push(el("code", null, m[2].replace(/^ (.*) $/, "$1")));
    else if (m[3] ?? m[4]) out.push(el("strong", null, ...inline(m[3] ?? m[4], onLink)));
    else if (m[5] ?? m[6]) out.push(el("em", null, ...inline(m[5] ?? m[6], onLink)));
    else {
      const a = el("a", null, ...inline(m[7], onLink)) as HTMLAnchorElement;
      const url = m[8];
      a.title = url;
      if (/^https?:\/\//.test(url)) {
        a.href = url;
        a.addEventListener("click", (e) => {
          e.preventDefault();
          onLink?.(url);
        });
      }
      out.push(a);
    }
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

const BULLET = /^(\s*)([-*+])\s+(.*)$/;
const ORDERED = /^(\s*)(\d+)[.)]\s+(.*)$/;

/** A reply as block elements. */
export function renderMarkdown(src: string, onLink?: (url: string) => void): HTMLElement {
  const root = el("div", "md");
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  let i = 0;
  const para: string[] = [];
  const flush = () => {
    if (!para.length) return;
    const p = el("p", null);
    para.forEach((l, k) => {
      if (k) p.append(/ {2}$|\\$/.test(para[k - 1]) ? el("br", null) : " ");
      p.append(...inline(l.replace(/ {2}$|\\$/, "").trim(), onLink));
    });
    root.append(p);
    para.length = 0;
  };
  while (i < lines.length) {
    const line = lines[i];
    const fence = /^\s*(```+|~~~+)\s*([\w+-]*)\s*$/.exec(line);
    if (fence) {
      flush();
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence[1])) body.push(lines[i++]);
      i++;
      const pre = el("pre", "md-code", el("code", fence[2] ? `lang-${fence[2]}` : null, body.join("\n")));
      root.append(pre);
      continue;
    }
    if (!line.trim()) {
      flush();
      i++;
      continue;
    }
    const head = /^(#{1,6})\s+(.*?)\s*#*$/.exec(line);
    if (head) {
      flush();
      root.append(el(`h${Math.min(6, head[1].length + 2)}`, null, ...inline(head[2], onLink)));
      i++;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flush();
      root.append(el("hr", null));
      i++;
      continue;
    }
    if (/^\s*>/.test(line)) {
      flush();
      const body: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) body.push(lines[i++].replace(/^\s*> ?/, ""));
      root.append(el("blockquote", null, ...renderMarkdown(body.join("\n"), onLink).childNodes));
      continue;
    }
    if (BULLET.test(line) || ORDERED.test(line)) {
      flush();
      root.append(list(lines, i, onLink, (next) => (i = next)));
      continue;
    }
    para.push(line);
    i++;
  }
  flush();
  return root;
}

/** A list starting at `start` (nested by indent); calls done with the line after it. */
function list(lines: string[], start: number, onLink: ((url: string) => void) | undefined, done: (next: number) => void): HTMLElement {
  const first = BULLET.exec(lines[start]) ?? ORDERED.exec(lines[start])!;
  const indent = first[1].length;
  const ordered = !BULLET.test(lines[start]);
  const ul = el(ordered ? "ol" : "ul", null);
  if (ordered && first[2] !== "1") ul.setAttribute("start", first[2]);
  let i = start;
  let li: HTMLElement | null = null;
  while (i < lines.length) {
    const l = lines[i];
    const m = BULLET.exec(l) ?? ORDERED.exec(l);
    if (m && m[1].length === indent && !BULLET.test(l) === ordered) {
      li = el("li", null, ...inline(m[3], onLink));
      ul.append(li);
      i++;
    } else if (m && m[1].length > indent && li) {
      li.append(list(lines, i, onLink, (n) => (i = n)));
    } else if (l.trim() && li && /^\s+/.test(l) && !m) {
      li.append(" ", ...inline(l.trim(), onLink));
      i++;
    } else break;
  }
  done(i);
  return ul;
}
