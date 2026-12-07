import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { writeZip } from "../src/main/zip.js";

describe("writeZip", () => {
  it("makes a zip that unzip reads back", () => {
    const dir = mkdtempSync(join(tmpdir(), "zip-"));
    const big = Buffer.from("\\section{A}\n".repeat(500));
    const rnd = Buffer.from(Array.from({ length: 300 }, (_, i) => (i * 97) % 256));
    writeFileSync(join(dir, "t.zip"), writeZip([
      { path: "doc/main.tex", data: big },
      { path: "doc/figures/é.bin", data: rnd },
      { path: "doc/empty.txt", data: Buffer.alloc(0) },
    ]));
    execFileSync("unzip", ["-q", "-t", join(dir, "t.zip")]);
    execFileSync("unzip", ["-q", join(dir, "t.zip"), "-d", join(dir, "out")]);
    expect(readFileSync(join(dir, "out/doc/main.tex")).equals(big)).toBe(true);
    expect(readFileSync(join(dir, "out/doc/figures/é.bin")).equals(rnd)).toBe(true);
  });
});
