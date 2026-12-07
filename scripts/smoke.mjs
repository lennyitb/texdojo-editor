// Drives the built app against the configured server: opens a document, checks the PDF,
// reverse and forward sync, and the vim editor. Usage: node scripts/smoke.mjs <doc> <outdir>
import { _electron as electron } from "playwright";

const [doc = "", out = "."] = process.argv.slice(2);
const app = await electron.launch({ args: ["."], env: { ...process.env } });
const win = await app.firstWindow();
const logs = [];
win.on("console", (m) => logs.push(`[${m.type()}] ${m.text()}`));
win.on("pageerror", (e) => logs.push(`[pageerror] ${e.message}`));
await win.setViewportSize({ width: 1440, height: 900 }).catch(() => {});
await win.waitForTimeout(1500);
await win.screenshot({ path: `${out}/01-start.png` });

const step = async (name, fn) => {
  try {
    const r = await fn();
    console.log(`ok   ${name}${r !== undefined ? ": " + JSON.stringify(r) : ""}`);
  } catch (e) {
    console.log(`FAIL ${name}: ${e.message}`);
  }
};

await step("documents palette", async () => {
  if (await win.locator("#overlay").isHidden()) await win.click("#doc-btn");
  await win.waitForSelector("#palette-list .item");
  return (await win.locator("#palette-list .item .label").allInnerTexts()).slice(0, 8).map((s) => s.split("\n")[0]);
});
if (doc) {
  await step("open " + doc, async () => {
    await win.fill("#palette-input", doc);
    await win.keyboard.press("Enter");
    await win.waitForSelector(".cm-editor", { timeout: 20000 });
    try {
      await win.waitForSelector(".pdf-page canvas", { timeout: 8000 });
    } catch {
      await win.click(".cm-content");
      await win.keyboard.type(" b");
      const t0 = Date.now();
      await win.waitForSelector(".pdf-page canvas", { timeout: 300000 });
      console.log(`     built in ${((Date.now() - t0) / 1000).toFixed(1)} s: ${await win.locator("#build-status").innerText()}`);
    }
    return await win.locator("#status-file").innerText();
  });
}
await win.waitForTimeout(800);
await win.screenshot({ path: `${out}/02-open.png` });

await step("vim motions", async () => {
  await win.click(".cm-content");
  await win.keyboard.press("Escape");
  await win.keyboard.type("gg");
  await win.keyboard.type("10j");
  await win.keyboard.type("w");
  return await win.locator("#status-pos").innerText();
});
await step("forward sync (space j)", async () => {
  await win.keyboard.type(" j");
  await win.waitForTimeout(900);
  const n = await win.locator(".pdf-hl").count();
  return { highlights: n, note: await win.locator("#pdf-note").innerText() };
});
await win.screenshot({ path: `${out}/03-forward.png` });

await step("reverse sync (double-click page text)", async () => {
  const page = win.locator(".pdf-page").first();
  const box = await page.boundingBox();
  await win.mouse.dblclick(box.x + box.width * 0.4, box.y + box.height * 0.45);
  await win.waitForTimeout(500);
  return { pos: await win.locator("#status-pos").innerText(), file: await win.locator("#status-file").innerText(), msg: await win.locator("#message").innerText() };
});
await win.screenshot({ path: `${out}/04-reverse.png` });

await step("easymotion labels", async () => {
  await win.keyboard.press("Escape");
  await win.keyboard.type("  w");
  await win.waitForTimeout(200);
  const n = await win.locator(".cm-vim-label").count();
  await win.screenshot({ path: `${out}/05-labels.png` });
  await win.keyboard.press("Escape");
  return { labels: n };
});
await step("visual + undo", async () => {
  await win.keyboard.type("Vj");
  const vis = await win.locator(".cm-vim-visual-line").count();
  await win.keyboard.press("Escape");
  await win.keyboard.type("x");
  const dirty = await win.locator("#dirty").isVisible();
  await win.keyboard.type("u");
  const clean = await win.locator("#dirty").isHidden();
  return { visualLines: vis, dirtyAfterX: dirty, cleanAfterU: clean };
});
await step("theme toggle", async () => {
  await win.keyboard.type(" t");
  await win.waitForTimeout(300);
  await win.screenshot({ path: `${out}/06-terminal.png` });
  await win.keyboard.type(" t");
  return await win.evaluate(() => document.body.dataset.theme);
});
await step("drawer log", async () => {
  await win.keyboard.type(" q");
  await win.waitForTimeout(300);
  await win.screenshot({ path: `${out}/07-problems.png` });
  return await win.locator("#drawer-body").innerText().then((t) => t.slice(0, 300));
});

console.log("--- console");
console.log(logs.slice(-30).join("\n"));
await app.close();
