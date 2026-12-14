// Drives the built app through document classes: the welcome screen's c, the explorer in
// thumbnails and list, opening a class (construction look, specimen bar), a specimen build,
// Compare, and :Class in a document.
// Usage: node scripts/class-smoke.mjs <class name> <document slug> <outdir>
import { _electron as electron } from "playwright";

const [cls = "twocol", docSlug = "paper", out = "."] = process.argv.slice(2);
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
const msg = () => win.locator("#message").first().innerText().catch(() => "");

await step("welcome screen has Document classes on c", async () => {
  await win.waitForSelector(".actions", { timeout: 20000 });
  await win.screenshot({ path: `${out}/class-01-welcome.png` });
  return await win.locator(".action").allInnerTexts();
});

await step("c opens the explorer in thumbnails", async () => {
  await win.keyboard.press("c");
  await win.waitForSelector(".class-grid", { timeout: 10000 });
  await win.waitForTimeout(2500);
  await win.screenshot({ path: `${out}/class-02-thumbs.png` });
  return await win.locator(".class-card .card-title").allInnerTexts();
});

await step("v switches to the list", async () => {
  await win.keyboard.press("v");
  await win.waitForSelector(".class-list", { timeout: 5000 });
  await win.screenshot({ path: `${out}/class-03-list.png` });
  const rows = await win.locator(".class-row:not(.head)").allInnerTexts();
  await win.keyboard.press("v");
  return rows.map((r) => r.replace(/\s+/g, " "));
});

await step(`open class ${cls}`, async () => {
  const card = win.locator(".class-card", { hasText: cls }).first();
  await card.click();
  await win.waitForSelector(".cm-editor", { timeout: 20000 });
  await win.waitForSelector("#specimen-bar:not([hidden])", { timeout: 20000 });
  await win.waitForTimeout(1500);
  await win.screenshot({ path: `${out}/class-04-open.png` });
  return { badge: await win.locator("#class-badge").innerText(), construction: await win.evaluate(() => document.body.classList.contains("construction")), bar: (await win.locator("#specimen-bar").innerText()).replace(/\s+/g, " ") };
});

await step("specimen tab builds and shows the specimen", async () => {
  await win.locator("#preview-tabs .file-tab", { hasText: "Specimen" }).click();
  await win.waitForSelector(".pdf-page canvas", { timeout: 60000 });
  await win.waitForFunction(() => !document.body.classList.contains("specimen-building"), null, { timeout: 60000 });
  await win.waitForTimeout(1200);
  await win.screenshot({ path: `${out}/class-05-specimen.png` });
  return { pages: await win.locator(".pdf-page").count(), msg: await msg(), problems: await win.locator(".spec-problems").innerText() };
});

await step(":Specimen math switches", async () => {
  await win.click(".ed:not([hidden]) .cm-content");
  await win.keyboard.press("Escape");
  await win.keyboard.type(":Specimen math");
  await win.keyboard.press("Enter");
  await win.waitForFunction(() => /math/.test(document.querySelector("#preview-tabs")?.textContent ?? ""), null, { timeout: 10000 });
  await win.waitForTimeout(500);
  await win.waitForFunction(() => !document.body.classList.contains("specimen-building"), null, { timeout: 60000 });
  await win.waitForTimeout(1500);
  await win.screenshot({ path: `${out}/class-06-math.png` });
  return { tab: await win.locator("#preview-tabs .file-tab.active").innerText(), problems: await win.locator(".spec-problems").innerText(), msg: await msg() };
});

await step("Compare shows every variant", async () => {
  await win.locator("#specimen-bar button", { hasText: "Compare" }).click();
  await win.waitForSelector(".compare-overlay", { timeout: 60000 });
  await win.waitForTimeout(2500);
  await win.screenshot({ path: `${out}/class-07-compare.png` });
  const n = await win.locator(".compare-card").count();
  await win.keyboard.press("Escape");
  return n;
});

await step(":set noconstruction turns the look off", async () => {
  await win.click(".ed:not([hidden]) .cm-content");
  await win.keyboard.press("Escape");
  await win.keyboard.type(":set noconstruction");
  await win.keyboard.press("Enter");
  await win.waitForTimeout(300);
  const off = await win.evaluate(() => !document.body.classList.contains("construction"));
  await win.screenshot({ path: `${out}/class-08-noconstruction.png` });
  await win.keyboard.type(":set construction");
  await win.keyboard.press("Enter");
  return { off, msg: await msg() };
});

await step(`:Class in document ${docSlug}`, async () => {
  await win.keyboard.press("Meta+O").catch(() => {});
  await win.keyboard.type(":Docs");
  await win.keyboard.press("Enter");
  await win.waitForSelector(".doc-rows", { timeout: 10000 });
  const titles = await win.locator(".doc-row:not(.head) .s").allInnerTexts();
  await win.locator(".doc-row", { hasText: docSlug }).first().dblclick();
  await win.waitForSelector(".cm-editor", { timeout: 20000 });
  await win.waitForTimeout(1500);
  await win.click(".ed:not([hidden]) .cm-content");
  await win.keyboard.press("Escape");
  await win.keyboard.type(":Class");
  await win.keyboard.press("Enter");
  await win.waitForTimeout(1200);
  await win.screenshot({ path: `${out}/class-09-doc.png` });
  return { classHiddenFromAll: !titles.includes(cls), msg: await msg(), chips: await win.locator("#class-chips").innerText() };
});

console.log(logs.filter((l) => /error|pageerror/i.test(l)).slice(0, 10).join("\n"));
await app.close();
process.exit(failed ? 1 : 0);
