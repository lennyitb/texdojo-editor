import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { makeBridge, NATIVE_METHODS } from "../src/web/bridge";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

describe("native bridge", () => {
  it("has the same methods in Swift, and each one in the Electron preload", () => {
    const cases = /enum BridgeMethod[^{]*\{\s*case ([^\n]+)/.exec(read("mac/Sources/Bridge.swift"))![1];
    expect(cases.split(",").map((s) => s.trim())).toEqual([...NATIVE_METHODS]);
    const preload = read("src/main/preload.ts");
    for (const m of NATIVE_METHODS) expect(preload).toContain(`${m}: inv("${m}")`);
  });

  it("sends a call as its name and arguments, and parses the answer", async () => {
    const sent: unknown[] = [];
    const td = makeBridge(async (m) => {
      sent.push(m);
      return '{"commit":"abc","committed":true}';
    });
    expect(await td.save("d", { "main.tex": "x" }, [], "Edit main.tex")).toEqual({ commit: "abc", committed: true });
    expect(sent).toEqual([{ method: "save", args: ["d", { "main.tex": "x" }, [], "Edit main.tex"] }]);
  });

  it("rejects when Swift answers with an error", async () => {
    await expect(makeBridge(() => Promise.reject(new Error("Document is not open"))).pull("d")).rejects.toThrow("Document is not open");
  });
});
