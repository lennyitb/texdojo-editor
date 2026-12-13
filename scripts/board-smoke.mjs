// Drives the built app on a document with snippet boards: ␣S on a figure opens (or makes) its
// board, checks the bar, the Current tile and the buttons over each page, duplicates and
// promotes a variant with the buttons, goes back with ␣S and returns with ␣s.
// Usage: node scripts/board-smoke.mjs <figure line> <outdir>   (the first recent document)
import { _electron as electron } from "playwright";

const [line = "11", out = "."] = process.argv.slice(2);
const app = await electron.launch({ args: [".", "--no-sandbox"], env: { ...process.env } });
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
    console.log(`FAIL ${name}: ${e.message}`);
  }
};
const msg = () => win.locator("#message, .message").first().innerText().catch(() => "");
const labels = () => win.locator(".pdf-snip-label").allInnerTexts();

await step("open the document", async () => {
  await win.keyboard.press("1");
  await win.waitForSelector(".cm-editor", { timeout: 20000 });
  await win.click(".ed:not([hidden]) .cm-content");
  await win.keyboard.press("Escape");
  return await win.locator("#status-pos").innerText().catch(() => "");
});

await step(`␣S on the figure at line ${line}`, async () => {
  await win.keyboard.type(`:${line}`);
  await win.keyboard.press("Enter");
  const t0 = Date.now();
  await win.keyboard.type(" S");
  await win.waitForSelector(".pdf-board-bar", { timeout: 30000 });
  await win.waitForSelector(".pdf-page canvas", { timeout: 30000 });
  await win.waitForTimeout(800);
  return { secs: (Date.now() - t0) / 1000, bar: await win.locator(".pdf-board-bar").innerText(), labels: await labels(), msg: await msg() };
});
await win.screenshot({ path: `${out}/board-01-open.png` });

await step("hover bar over a variant page", async () => {
  const page = win.locator(".pdf-page").nth(1);
  await page.hover();
  await win.waitForTimeout(300);
  await win.screenshot({ path: `${out}/board-02-hover.png` });
  return await page.locator(".pdf-tile-bar button").allInnerTexts();
});

await step("Duplicate button adds a variant and rebuilds", async () => {
  const before = (await labels()).length;
  const page = win.locator(".pdf-page").nth(1);
  await page.hover();
  await page.locator(".pdf-tile-bar button", { hasText: "Duplicate" }).click();
  await win.waitForFunction((n) => document.querySelectorAll(".pdf-snip-label").length > n, before, { timeout: 30000 });
  await win.waitForTimeout(500);
  return { labels: await labels(), msg: await msg() };
});

await step("Promote button puts the variant in the figure", async () => {
  const page = win.locator(".pdf-page").nth(1);
  await page.hover();
  await page.locator(".pdf-tile-bar button", { hasText: "Promote" }).click();
  await win.waitForFunction(() => /Promote|promot/i.test(document.querySelector("#message, .message")?.textContent ?? ""), null, { timeout: 30000 });
  await win.waitForTimeout(1500);
  return { msg: await msg(), labels: await labels() };
});
await win.screenshot({ path: `${out}/board-03-promoted.png` });

await step("␣S on the board goes back to the figure", async () => {
  await win.click(".ed:not([hidden]) .cm-content");
  await win.keyboard.press("Escape");
  await win.keyboard.type(" S");
  await win.waitForTimeout(1500);
  return { pos: await win.locator("#status-pos").innerText().catch(() => ""), bar: await win.locator(".pdf-board-bar").count() };
});

await step("␣s opens the last board again", async () => {
  await win.keyboard.press("Escape");
  await win.keyboard.type(" s");
  await win.waitForSelector(".pdf-board-bar", { timeout: 20000 });
  await win.waitForTimeout(800);
  return { bar: await win.locator(".pdf-board-bar .name").innerText(), labels: await labels() };
});

await step(":KeepOnly on the copy, then undo", async () => {
  await win.click(".ed:not([hidden]) .cm-content");
  await win.keyboard.press("Escape");
  await win.keyboard.type(":KeepOnly Original");
  await win.keyboard.press("Enter");
  await win.waitForTimeout(2500);
  const kept = await labels();
  return { kept, msg: await msg() };
});
await win.screenshot({ path: `${out}/board-04-keeponly.png` });

const errs = logs.filter((l) => /pageerror|\[error\]/i.test(l)).slice(0, 10);
if (errs.length) console.log(errs.join("\n"));
await app.close();
process.exit(failed ? 1 : 0);
