import { describe, expect, it } from "vitest";
import { skipDraft } from "../src/shared/drafts";

const start = "2026-12-18T10:00:00Z";
const t = Date.parse(start);

describe("skipDraft: Claude's draft only when it is news", () => {
  it("accept edits and nothing typed since the turn began: no draft", () => {
    expect(skipDraft("auto", start, 0)).toBe(true);
    expect(skipDraft("auto", start, t - 1000)).toBe(true);
  });
  it("an edit since the turn began: the draft shows", () => {
    expect(skipDraft("auto", start, t + 1000)).toBe(false);
  });
  it("manual mode, or a turn it can't place: the draft shows", () => {
    expect(skipDraft("manual", start, 0)).toBe(false);
    expect(skipDraft("auto", null, 0)).toBe(false);
    expect(skipDraft(undefined, start, 0)).toBe(false);
  });
});
