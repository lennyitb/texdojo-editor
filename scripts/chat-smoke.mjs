// Drives the built app's Claude panel against a real server (TEXDOJO_URL/TEXDOJO_TOKEN):
// new chat, a turn merged into main and pulled into the editor, undo turn, manual mode,
// files dropped in, and an attached folder in the file tree.
// Usage: node scripts/chat-smoke.mjs <doc> <outdir> [folder-to-attach]
// Spends a little of the server's Claude credential (uses Haiku at low effort).
import { _electron as electron } from "playwright";

const [doc = "", out = ".", folder = ""] = process.argv.slice(2);
if (!doc) throw new Error("usage: chat-smoke.mjs <doc> <outdir> [folder]");
const app = await electron.launch({ args: ["."], env: { ...process.env } });
const win = await app.firstWindow();
const logs = [];
win.on("console", (m) => logs.push(`[${m.type()}] ${m.text()}`));
win.on("pageerror", (e) => logs.push(`[pageerror] ${e.message}`));
await win.setViewportSize({ width: 1440, height: 900 }).catch(() => {});
await win.waitForTimeout(1500);

let failed = 0;
const step = async (name, fn) => {
  try {
    const r = await fn();
    console.log(`ok   ${name}${r !== undefined ? ": " + JSON.stringify(r) : ""}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}: ${e.message.split("\n")[0]}`);
  }
};
const shot = (n) => win.screenshot({ path: `${out}/${n}.png` });
const editorText = () => win.evaluate(() => window.__td.current?.editor.text ?? "");
const marker = `% chat smoke ${Date.now() % 100000}`;

await step("open " + doc, async () => {
  // the documents screen (File › Documents): pick the row by its slug, then Enter opens it
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send("command", "documents"));
  const row = win.locator(".doc-row", { hasText: doc }).first();
  await row.waitFor({ timeout: 15000 });
  await row.click();
  await win.locator("button", { hasText: /^Open/ }).last().click();
  await win.waitForSelector("#source-pane .cm-editor", { timeout: 20000 });
  return await win.locator("#status-file").innerText();
});

await step("␣c opens Claude with the chat list", async () => {
  await win.click("#source-pane .cm-content");
  await win.keyboard.press("Escape");
  await win.keyboard.type(" c");
  await win.waitForSelector("#chat-head .chat-head", { timeout: 10000 });
  return { chats: await win.locator(".chat-row").count(), mode: await win.locator("#mode").innerText() };
});
await shot("10-chat-list");

await step("model and effort pickers", async () => {
  await win.selectOption("#chat-head select[title=Model]", "claude-haiku-5-5");
  await win.selectOption("#chat-head select[title=Effort]", "low");
  return await win.locator("#chat-head .accept").innerText();
});

await step("new chat: a turn merges into main and reaches the editor", async () => {
  await win.click("#agent-input .cm-content");
  await win.keyboard.type(`Append the line '${marker}' as the last line of main.tex using printf in a shell command. Reply 'done'.`);
  await win.keyboard.press("Enter");
  await win.waitForSelector(".turn-card.merged", { timeout: 120000 });
  await win.waitForFunction((m) => window.__td.current?.editor.text.includes(m), marker, { timeout: 30000 });
  return { tools: await win.locator(".msg-tool").count(), turn: await win.locator(".turn-card").first().innerText() };
});
await shot("11-turn-merged");

await step("tool call expands", async () => {
  await win.locator(".msg-tool .tool-line").first().click();
  return (await win.locator(".msg-tool pre").first().innerText()).slice(0, 80);
});

await step("turn diff opens in the review drawer", async () => {
  await win.locator(".turn-card button", { hasText: "Diff" }).first().click();
  await win.waitForSelector("#drawer-body .diff");
  return (await win.locator("#drawer-body .diff .add").allInnerTexts()).slice(0, 3);
});
await shot("12-turn-diff");

await step("undo turn reverts main and the editor follows", async () => {
  await win.locator(".turn-card button", { hasText: "Undo turn" }).first().click();
  await win.waitForSelector(".turn-card.reverted", { timeout: 20000 });
  await win.waitForFunction((m) => !window.__td.current?.editor.text.includes(m), marker, { timeout: 20000 });
  return (await editorText()).trim().split("\n").slice(-1)[0];
});

await step("␣a switches the chat to manual", async () => {
  await win.click("#agent-input .cm-content");
  await win.keyboard.press("Escape");
  await win.keyboard.type(" a");
  await win.waitForTimeout(800);
  return await win.locator("#chat-head .accept").innerText();
});

await step("manual turn stays on the branch, then accept edits merges it", async () => {
  await win.click("#agent-input .cm-content");
  await win.keyboard.type(`Create a file smoke.txt containing '${marker}' using printf. Reply 'ok'.`);
  await win.keyboard.press("Enter");
  await win.waitForFunction(() => document.querySelectorAll(".turn-card").length >= 2 && !document.querySelector(".chat-working"), null, { timeout: 120000 });
  const before = await win.evaluate(() => [...document.querySelectorAll(".turn-card")].map((e) => e.className));
  await win.click("#chat-head .accept");
  await win.waitForFunction(() => document.querySelectorAll(".turn-card.merged").length >= 1, null, { timeout: 30000 });
  await win.waitForFunction(() => Object.keys(window.__td.texts).includes("smoke.txt"), null, { timeout: 20000 });
  return { before, after: await win.locator("#chat-head .accept").innerText() };
});
await shot("13-manual-then-accept");

await step("chat list shows both chats states", async () => {
  await win.waitForTimeout(3000);
  console.log("     runs:", JSON.stringify(await win.evaluate(() => window.__chats().chats.slice(0, 2).map((c) => ({ busy: c.busy, runs: c.runs.map((r) => [r.id.slice(4, 10), r.status]) })))));
  await win.click("#chat-head button[title='All chats']");
  return (await win.locator(".chat-row").allInnerTexts()).slice(0, 3).map((t) => t.replace(/\n/g, " | "));
});

await step("files added through the drop path commit to the document", async () => {
  const r = await win.evaluate(async () => {
    const S = window.__td;
    return await window.texdojo.addFiles(S.doc.id, ["/tmp/chat-smoke-drop.csv"]);
  });
  return r.added;
});

if (folder) {
  await step("attached folder shows in the file tree, read-only, and ejects", async () => {
    await win.evaluate(async (f) => window.texdojo.attachVolume(window.__td.doc.id, f), folder);
    await win.click("#source-pane .cm-content");
    await win.keyboard.press("Escape");
    await win.keyboard.type(" o");
    await win.waitForSelector(".ol-file.vol", { timeout: 10000 });
    await win.locator(".ol-file.vol .vol-toggle").first().click();
    await win.waitForSelector(".ol-file.ro");
    await shot("14-volume-tree");
    const rows = await win.locator(".ol-file.ro").allInnerTexts();
    await win.locator(".ol-file.vol .eject").first().click();
    await win.waitForFunction(() => !document.querySelector(".ol-file.vol"), null, { timeout: 10000 });
    return rows;
  });
}

await shot("15-end");
const errs = logs.filter((l) => l.startsWith("[error]") || l.startsWith("[pageerror]"));
if (errs.length) console.log(errs.slice(0, 10).join("\n"));
await app.close();
process.exit(failed ? 1 : 0);
