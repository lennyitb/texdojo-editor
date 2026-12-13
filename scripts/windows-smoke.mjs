// Drives two windows against a server with two documents titled Alpha and Beta (slugs alpha,
// beta): one window per document, ⌘⇧N, ⌘W escalation, saves landing in the right document.
// Usage: TEXDOJO_URL=… TEXDOJO_TOKEN=… node scripts/windows-smoke.mjs <outdir>
import { _electron as electron } from "playwright";
const [out = "."] = process.argv.slice(2);
const { TEXDOJO_URL: url, TEXDOJO_TOKEN: token } = process.env;
const app = await electron.launch({ args: [".", "--no-sandbox"], env: { ...process.env } });
const logs = [];
const watchLogs = (w, n) => { w.on("console", (m) => m.type() === "error" && logs.push(`[w${n}] ${m.text()}`)); w.on("pageerror", (e) => logs.push(`[w${n} pageerror] ${e.message}`)); };
const w1 = await app.firstWindow(); watchLogs(w1, 1);
await w1.waitForSelector(".recent-card", { timeout: 20000 });
const step = async (name, fn) => { try { const r = await fn(); console.log(`ok   ${name}${r !== undefined ? ": " + JSON.stringify(r) : ""}`); } catch (e) { console.log(`FAIL ${name}: ${e.message}`); } };
const titles = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => w.isVisible()).map((w) => w.getTitle()));
const focused = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getFocusedWindow()?.getTitle() ?? null);
const cmd = (title, c) => app.evaluate(({ BrowserWindow }, [t, c]) => BrowserWindow.getAllWindows().find((w) => w.getTitle() === t)?.webContents.send("command", c), [title, c]);

await step("open Alpha in window 1", async () => {
  await w1.locator(".recent-card", { hasText: "Alpha" }).click();
  await w1.waitForSelector(".cm-editor", { timeout: 20000 });
  await w1.waitForTimeout(500);
  return await titles();
});
let w2;
await step("⌘⇧N opens a second window on the welcome screen", async () => {
  const p = app.waitForEvent("window");
  await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.find((i) => i.label === "File").submenu.items.find((i) => i.label === "New Window").click());
  w2 = await p; watchLogs(w2, 2);
  await w2.waitForSelector(".recent-card", { timeout: 20000 });
  return { titles: await titles(), welcome: await w2.locator(".welcome").isVisible() };
});
await step("opening Alpha from window 2 brings window 1 forward", async () => {
  await w2.locator(".recent-card", { hasText: "Alpha" }).click();
  await w2.waitForTimeout(800);
  return { w2HasEditor: await w2.locator(".cm-editor").count(), w2Welcome: await w2.locator(".welcome").isVisible(), focused: await focused() };
});
await w1.screenshot({ path: `${out}/w1.png` });
await w2.screenshot({ path: `${out}/w2-welcome.png` });
await step("open Beta in window 2", async () => {
  await w2.locator(".recent-card", { hasText: "Beta" }).click();
  await w2.waitForSelector(".cm-editor", { timeout: 20000 });
  await w2.waitForTimeout(500);
  return { titles: await titles(), w1File: await w1.locator("#status-file").innerText(), w2File: await w2.locator("#status-file").innerText() };
});
await step("window 1 on welcome still holds Alpha: opening it from window 2 shows window 1's editor", async () => {
  await cmd("Alpha", "home");
  await w1.waitForTimeout(300);
  const before = await w1.locator(".welcome").isVisible();
  await cmd("Beta", "documents");
  await w2.waitForTimeout(500);
  await w2.keyboard.type("/Alpha");
  await w2.waitForTimeout(300);
  await w2.keyboard.press("Enter");
  await w2.waitForTimeout(800);
  return { w1WelcomeBefore: before, w1WelcomeAfter: await w1.locator(".welcome").isVisible(), w2Title: await w2.evaluate(() => document.title), focused: await focused() };
});
await step("edit + save in window 2 (Beta) lands in Beta only", async () => {
  await cmd("Beta", "focus-editor");
  await cmd("Beta", "show-document");
  await w2.waitForTimeout(300);
  await w2.locator(".cm-content:visible").first().click();
  await w2.keyboard.press("Escape");
  await w2.keyboard.type("ggOhello from window two");
  await w2.keyboard.press("Escape");
  await w2.keyboard.type(":w\n");
  await w2.waitForTimeout(2500);
  const r = await fetch(`${url}/documents/beta/versions`, { headers: { authorization: `Bearer ${token}` } });
  const r2 = await fetch(`${url}/documents/alpha/versions`, { headers: { authorization: `Bearer ${token}` } });
  return { beta: (await r.json())[0].message, alpha: (await r2.json())[0].message };
});
await step("⌘W in window 2 escalates: welcome, then the window closes", async () => {
  await cmd("Beta", "close");
  await w2.waitForTimeout(400);
  const welcome = await w2.locator(".welcome").isVisible();
  const closed = w2.waitForEvent("close", { timeout: 5000 }).then(() => true).catch(() => false);
  await cmd("Beta", "close");
  return { welcome, closed: await closed, titles: await titles() };
});
await step("Beta can now open in window 1", async () => {
  await cmd("Alpha", "home");
  await w1.waitForTimeout(300);
  await w1.locator(".recent-card", { hasText: "Beta" }).click();
  await w1.waitForSelector(".cm-editor", { timeout: 20000 });
  await w1.waitForTimeout(600);
  return await titles();
});
console.log(logs.length ? logs.join("\n") : "no console errors");
await app.close();
