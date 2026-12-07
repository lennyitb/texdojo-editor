// Minimal tar (ustar + pax path headers) reader and writer, enough for the TeX dojo
// archive and sync endpoints. Gzip is done by the caller with node:zlib.

export interface TarEntry {
  path: string;
  data: Buffer;
}

const BLOCK = 512;

function readString(b: Buffer, off: number, len: number): string {
  const s = b.subarray(off, off + len);
  const z = s.indexOf(0);
  return s.subarray(0, z < 0 ? len : z).toString("utf8");
}

function readOctal(b: Buffer, off: number, len: number): number {
  const s = readString(b, off, len).trim();
  return s ? parseInt(s, 8) : 0;
}

function parsePax(data: Buffer): Record<string, string> {
  const out: Record<string, string> = {};
  let i = 0;
  while (i < data.length) {
    const sp = data.indexOf(0x20, i);
    if (sp < 0) break;
    const len = parseInt(data.subarray(i, sp).toString(), 10);
    if (!len) break;
    const rec = data.subarray(sp + 1, i + len - 1).toString("utf8");
    const eq = rec.indexOf("=");
    if (eq > 0) out[rec.slice(0, eq)] = rec.slice(eq + 1);
    i += len;
  }
  return out;
}

/** Regular files of a tar archive. Directories, links and the like are skipped. */
export function readTar(buf: Buffer): TarEntry[] {
  const out: TarEntry[] = [];
  let off = 0;
  let longName: string | null = null;
  let pax: Record<string, string> = {};
  while (off + BLOCK <= buf.length) {
    const h = buf.subarray(off, off + BLOCK);
    if (h.every((x) => x === 0)) break;
    const size = readOctal(h, 124, 12);
    const type = String.fromCharCode(h[156] || 48);
    const magic = readString(h, 257, 6);
    let name = readString(h, 0, 100);
    if (magic.startsWith("ustar")) {
      const prefix = readString(h, 345, 155);
      if (prefix) name = prefix + "/" + name;
    }
    const data = buf.subarray(off + BLOCK, off + BLOCK + size);
    off += BLOCK + Math.ceil(size / BLOCK) * BLOCK;
    if (type === "x") {
      pax = parsePax(data);
      continue;
    }
    if (type === "g") continue;
    if (type === "L") {
      longName = data.toString("utf8").replace(/\0+$/, "");
      continue;
    }
    const path = (pax.path ?? longName ?? name).replace(/^\.\//, "");
    longName = null;
    pax = {};
    if (type === "0" || type === "\0" || type === "7") out.push({ path, data: Buffer.from(data) });
  }
  return out;
}

function header(name: string, size: number, type: string, mtime: number): Buffer {
  const h = Buffer.alloc(BLOCK);
  h.write(name.slice(0, 100), 0, "utf8");
  h.write("0000644\0", 100);
  h.write("0000000\0", 108);
  h.write("0000000\0", 116);
  h.write(size.toString(8).padStart(11, "0") + "\0", 124);
  h.write(Math.floor(mtime).toString(8).padStart(11, "0") + "\0", 136);
  h.write("        ", 148);
  h.write(type, 156);
  h.write("ustar\0", 257);
  h.write("00", 263);
  let sum = 0;
  for (const x of h) sum += x;
  h.write(sum.toString(8).padStart(6, "0") + "\0 ", 148);
  return h;
}

function pad(data: Buffer): Buffer[] {
  const r = data.length % BLOCK;
  return r ? [data, Buffer.alloc(BLOCK - r)] : [data];
}

export function writeTar(entries: TarEntry[]): Buffer {
  const parts: Buffer[] = [];
  const now = Date.now() / 1000;
  for (const e of entries) {
    if (Buffer.byteLength(e.path) > 100) {
      const rec = (k: string, v: string) => {
        const body = ` ${k}=${v}\n`;
        let len = Buffer.byteLength(body);
        len += String(len).length;
        if (String(len).length !== String(len - String(len).length).length) len++;
        return `${len}${body}`;
      };
      const paxData = Buffer.from(rec("path", e.path));
      parts.push(header("PaxHeader", paxData.length, "x", now), ...pad(paxData));
    }
    parts.push(header(e.path, e.data.length, "0", now), ...pad(e.data));
  }
  parts.push(Buffer.alloc(BLOCK * 2));
  return Buffer.concat(parts);
}
