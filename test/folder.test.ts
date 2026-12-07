import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scanFolder } from "../src/main/folder.js";

describe("scanFolder", () => {
  it("keeps source, drops build output and hidden files, finds the main file", () => {
    const d = mkdtempSync(join(tmpdir(), "fold-"));
    const w = (p: string, t = "x") => {
      mkdirSync(join(d, p, ".."), { recursive: true });
      writeFileSync(join(d, p), t);
    };
    w("report.tex", "% a lab\n\\documentclass{lennylab}\n");
    w("report.pdf");
    w("report.log");
    w("report.aux");
    w("report.synctex.gz");
    w(".latexmkrc", "$pdf_mode = 4;");
    w(".DS_Store");
    w(".git/HEAD");
    w("figures/plot.pdf");
    w("plots/styles.tex", "\\pgfplotsset{}");
    w("plots/__pycache__/x.pyc");
    w("notes/old.tex", "%\\documentclass{article}\n");
    const s = scanFolder(d);
    expect(s.files.map((f) => f.path).sort()).toEqual([".latexmkrc", "figures/plot.pdf", "notes/old.tex", "plots/styles.tex", "report.tex"]);
    expect(s.mains).toEqual(["report.tex"]);
    expect(s.engine).toBe("lualatex");
  });
});
