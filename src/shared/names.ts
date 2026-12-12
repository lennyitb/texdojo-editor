// File names for what leaves the app. The server's texdojo_api::pdf_file_name does the same,
// so a PDF saved from the editor and one from `texdojo open` carry one name.

/** An exported PDF's name: the friendly name without characters file systems refuse, or the slug. */
export function pdfFileName(title: string, slug: string): string {
  let out = "";
  for (const c of title.trim()) {
    if (c === ":") out += " -";
    else if (c === "/" || c === "\\" || c === "|") out += "-";
    else if ("*?\"<>".includes(c)) continue;
    else if (/[\u0000-\u001f\u007f]/.test(c)) out += " ";
    else out += c;
  }
  let name = out.split(/\s+/).filter(Boolean).join(" ").replace(/^[. ]+|[. ]+$/g, "");
  const chars = [...name];
  if (chars.length > 120) name = chars.slice(0, 120).join("").trimEnd();
  return `${name || slug}.pdf`;
}

/** Whether `s` is a valid short path name: 1-40 of a-z, 0-9 and -, not starting or ending with -. */
export function validSlug(s: string): boolean {
  return s.length > 0 && s.length <= 40 && /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(s);
}
