import { describe, expect, it } from "vitest";
import { CASES } from "./cases.js";
import { makeCase, oracle, runEngine } from "./oracle.js";

const cases = CASES.map(([text, keys, setup]) => makeCase(text, keys, setup));
const expected = oracle(cases);

describe("vim engine vs neovim", () => {
  it("has neovim results for every case (run with nvim installed to refresh)", () => {
    expect(expected.size).toBe(cases.length);
  });

  const visible = (s: string) => s.replace(/\n/g, "⏎");
  for (const c of cases) {
    const exp = expected.get(c.id);
    if (!exp) continue;
    it(`${visible(c.lines.join("\n")).slice(0, 40)} :: ${c.keys}`, () => {
      const got = runEngine(c, false);
      expect({ lines: got.lines, cursor: got.cursor, reg: got.reg, regtype: got.regtype }).toEqual({
        lines: exp.lines,
        cursor: exp.cursor,
        reg: exp.reg,
        regtype: exp.regtype,
      });
    });
  }
});
