import { describe, expect, it } from "vitest";
import { pickRelease } from "../src/main/channel.js";

const r = (tag_name: string, prerelease = false, draft = false) => ({ tag_name, prerelease, draft });

describe("update channels", () => {
  // GitHub lists newest first; a stable release can come after a test build.
  const releases = [r("v0.4.0-beta.1", true, true), r("v0.3.0", false), r("v0.3.0-beta.2", true), r("v0.3.0-beta.1", true), r("v0.2.1")];

  it("stable takes the highest full release", () => {
    expect(pickRelease(releases, "stable")?.tag_name).toBe("v0.3.0");
    expect(pickRelease([r("v0.3.0-beta.1", true), r("v0.2.1")], "stable")?.tag_name).toBe("v0.2.1");
  });

  it("test takes the highest of both, skipping drafts", () => {
    expect(pickRelease(releases, "test")?.tag_name).toBe("v0.3.0");
    expect(pickRelease([r("v0.3.0-beta.2", true), r("v0.2.1")], "test")?.tag_name).toBe("v0.3.0-beta.2");
    expect(pickRelease([r("v0.3.0-beta.10", true), r("v0.3.0-beta.9", true)], "test")?.tag_name).toBe("v0.3.0-beta.10");
  });

  it("stable skips a prerelease version even if GitHub calls it a release", () => {
    expect(pickRelease([r("v0.3.0-rc.1"), r("v0.2.1")], "stable")?.tag_name).toBe("v0.2.1");
  });

  it("ignores tags that are not versions", () => {
    expect(pickRelease([r("nightly", true)], "test")).toBeUndefined();
  });
});
