import { describe, expect, it } from "vitest";
// @ts-expect-error a plain script
import { appcast } from "../scripts/appcast.mjs";

const signature = 'sparkle:edSignature="QUJD+/=" length="12"';
const release = (version: string, build: string) => ({ version, build, url: `https://x.test/${version}.zip?a&b`, signature, date: new Date(0) });
const versions = (xml: string) => [...xml.matchAll(/<sparkle:shortVersionString>(.*?)</g)].map((m) => m[1]);

describe("appcast", () => {
  it("keeps the newest release of each channel", () => {
    let xml = appcast("", release("0.2.0", "1"));
    expect(xml).not.toContain("sparkle:channel");
    xml = appcast(xml, release("0.3.0-beta.1", "2"));
    xml = appcast(xml, release("0.3.0-beta.2", "3"));
    expect(versions(xml)).toEqual(["0.3.0-beta.2", "0.2.0"]);
    xml = appcast(xml, release("0.3.0", "4"));
    expect(versions(xml)).toEqual(["0.3.0", "0.3.0-beta.2"]);
    expect(xml.match(/<sparkle:channel>test</g)).toHaveLength(1);
    expect(xml).toContain("0.3.0.zip?a&amp;b");
  });

  it("refuses what would break the feed", () => {
    expect(() => appcast("", release("main", "1"))).toThrow();
    expect(() => appcast("", { ...release("1.0.0", "1"), signature: "" })).toThrow();
  });
});
