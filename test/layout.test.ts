import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { byId, COMMANDS } from "../src/shared/commands";
import { allBarItems, LAYOUT, layoutJson, tooltip } from "../src/shared/layout";

const menuIds = LAYOUT.menus.flatMap((m) => m.items.filter((e): e is string => typeof e === "string" && e !== "-"));

describe("layout", () => {
  it("names only commands that exist, each with a menu title", () => {
    for (const id of menuIds) {
      expect(byId.has(id), id).toBe(true);
      expect(byId.get(id)!.title, `${id} needs a title to sit in a menu`).toBeTruthy();
    }
    for (const i of allBarItems()) if (i.command) expect(byId.has(i.command), `${i.id} → ${i.command}`).toBe(true);
  });

  it("puts each command in one menu at most", () => {
    expect(menuIds.filter((x, i) => menuIds.indexOf(x) !== i)).toEqual([]);
  });

  it("puts every ⌘ key in a menu, so it works in both apps", () => {
    // a native app's key equivalents live in its menus
    for (const c of COMMANDS) if (c.accel) expect(menuIds, `${c.id} (${c.accel})`).toContain(c.id);
  });

  it("keeps the ⌘E, ⌘K and ⌘N bindings", () => {
    expect(byId.get("focus-editor")!.accel).toBe("CmdOrCtrl+E");
    expect(byId.get("focus-chat")!.accel).toBe("CmdOrCtrl+K");
    expect(byId.get("normal-mode")!.accel).toBe("CmdOrCtrl+N");
  });

  it("has unique bar ids, and a symbol for every toolbar button", () => {
    const ids = allBarItems().map((i) => i.id);
    expect(ids.filter((x, i) => ids.indexOf(x) !== i)).toEqual([]);
    for (const i of LAYOUT.toolbar) if (i.kind === "button" || i.kind === "title") expect(i.symbol, i.id).toBeTruthy();
  });

  it("writes tooltips with the command's keys", () => {
    expect(tooltip(LAYOUT.toolbar.find((i) => i.id === "brand-btn")!)).toBe("Home (␣ w, ⌘⇧H)");
    expect(tooltip(LAYOUT.toolbar.find((i) => i.id === "doc-btn")!)).toBe("Documents (␣ d, ⌘O)");
    expect(tooltip(LAYOUT.pdfTools.find((i) => i.id === "zoom-out")!)).toBe("Zoom out (-)");
  });

  it("matches docs/layout.json (run npm run layout)", () => {
    expect(readFileSync(new URL("../docs/layout.json", import.meta.url), "utf8")).toBe(layoutJson());
  });

  it("leaves the bars out of index.html", () => {
    const html = readFileSync(new URL("../src/renderer/index.html", import.meta.url), "utf8");
    for (const i of allBarItems()) expect(html, i.id).not.toContain(`id="${i.id}"`);
  });
});
