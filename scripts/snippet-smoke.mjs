// Drives the built app on a snippet document: builds it, checks the labelled pages and
// error cards, clicks a label, adds a snippet with ␣s and copies one with ␣y.
// Usage: node scripts/snippet-smoke.mjs <doc> <outdir>
import { _electron as electron } from "playwright";

const [doc = "", out = "."] = process.argv.slice(2);
const app = await electron.launch({ args: [".", "--no-sandbox"], env: { ...process.env } });
const win = await app.firstWindow();
const logs = [];
win.on("console", (m) => logs.push(`[${m.type()}] ${m.text()}`));
win.on("pageerror", (e) => logs.push(`[pageerror] ${e.message}`));
await win.setViewportSize({ width: 1440, height: 900 }).catch(() => {});
await win.waitForTimeout(1500);

const step = async (name, fn) => {
  try {
    const r = await fn();
    console.log(`ok   ${name}${r !== undefined ? ": " + JSON.stringify(r) : ""}`);
  } catch (e) {
    console.log(`FAIL ${name}: ${e.message}`);
  }
};

await step("open " + doc, async () => {
  await win.screenshot({ path: `${out}/snip-00-home.png` });
  await win.keyboard.press("1");
  await win.waitForSelector(".cm-editor", { timeout: 20000 });
  await win.click(".cm-content");
  await win.keyboard.press("Escape");
  const t0 = Date.now();
  await win.keyboard.type(" b");
  await win.waitForSelector(".pdf-snip-label", { timeout: 30000 });
  await win.waitForTimeout(1500);
  return { secs: (Date.now() - t0) / 1000, status: await win.locator("#build-status").innerText() };
});
await win.screenshot({ path: `${out}/snip-01-built.png` });

await step("labels, pages and cards", async () => ({
  labels: await win.locator(".pdf-snip-label").allInnerTexts(),
  pages: await win.locator(".pdf-page").count(),
  errors: await win.locator(".pdf-snip-error").allInnerTexts(),
  sizes: await win.locator(".pdf-page").evaluateAll((els) => els.map((e) => `${Math.round(e.getBoundingClientRect().width)}x${Math.round(e.getBoundingClientRect().height)}`)),
  status: await win.locator("#message, .message").first().innerText().catch(() => ""),
}));

await step("click a label jumps to its line", async () => {
  await win.locator(".pdf-snip-label").nth(2).click();
  await win.waitForTimeout(400);
  return await win.locator("#status-pos").innerText();
});

await step("reverse sync on a snippet page", async () => {
  const p = win.locator(".pdf-page").first();
  const b = await p.boundingBox();
  await win.mouse.dblclick(b.x + b.width / 2, b.y + b.height / 2);
  await win.waitForTimeout(500);
  return await win.locator("#status-pos").innerText();
});

await step("forward sync on a snippet (space j)", async () => {
  await win.click(".cm-content");
  await win.keyboard.press("Escape");
  await win.keyboard.type("gg");
  await win.keyboard.type("j");
  await win.keyboard.type(" j");
  await win.waitForTimeout(300);
  await win.waitForTimeout(600);
  const hl = win.locator(".pdf-hl").first();
  const hb = await hl.boundingBox();
  const page = await win.locator(".pdf-page").first().boundingBox();
  return { highlights: await win.locator(".pdf-hl").count(), inside: !!hb && hb.y >= page.y - 6 && hb.y + hb.height <= page.y + page.height + 6 && hb.x >= page.x - 6 };
});

await step("copy snippet LaTeX (space y)", async () => {
  await win.keyboard.press("Escape");
  await win.keyboard.type(" y");
  await win.waitForTimeout(300);
  return await app.evaluate(({ clipboard }) => clipboard.readText());
});

await step("copy snippet image (space Y)", async () => {
  await win.keyboard.type(" Y");
  await win.waitForTimeout(800);
  return await app.evaluate(async ({ clipboard }) => {
    const items = await clipboard.read();
    const out = [];
    for (const it of items) for (const t of it.types) out.push(t === "image/png" ? `png ${(await it.getType(t)).size} bytes` : t);
    return out;
  });
});

await step("new snippet (space s), type, save and build", async () => {
  await win.keyboard.press("Escape");
  await win.keyboard.type("G");
  await win.keyboard.type(" s");
  await win.keyboard.type("Added");
  await win.keyboard.press("Escape");
  await win.keyboard.type("jo");
  await win.keyboard.type("\\[ a^2 + b^2 = c^2 \\]");
  await win.keyboard.press("Escape");
  const before = await win.locator(".pdf-snip-label").count();
  const t0 = Date.now();
  await win.keyboard.type(" b");
  await win.waitForFunction((n) => document.querySelectorAll(".pdf-snip-label").length > n, before, { timeout: 30000 });
  await win.waitForTimeout(800);
  return { secs: (Date.now() - t0) / 1000, labels: await win.locator(".pdf-snip-label").allInnerTexts() };
});
await win.screenshot({ path: `${out}/snip-02-added.png` });

console.log(logs.filter((l) => /error|pageerror/i.test(l)).slice(0, 10).join("\n"));
await app.close();
