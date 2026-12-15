// :Unwrap against a server with one document titled "Unwrap test": the whole file, a range,
// a visual selection, and u to undo.
// Usage: TEXDOJO_URL=… TEXDOJO_TOKEN=… node scripts/unwrap-smoke.mjs <outdir>
import { _electron as electron } from "playwright";
const [out = "."] = process.argv.slice(2);
const app = await electron.launch({ args: [".", "--no-sandbox"], env: { ...process.env } });
const w = await app.firstWindow();
const logs = [];
w.on("pageerror", (e) => logs.push(e.message));
await w.waitForSelector(".recent-card", { timeout: 20000 });
await w.locator(".recent-card", { hasText: "Unwrap test" }).click();
await w.waitForSelector(".cm-editor", { timeout: 20000 });
await w.waitForTimeout(500);
let failed = 0;
const step = async (name, fn) => {
  try {
    console.log(`ok   ${name}: ${JSON.stringify(await fn())}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}: ${e.message}`);
  }
};
const TEXT = "\\documentclass{article}\n\\begin{document}\nOne\ntwo\nthree\n\nFour\nfive\n\\end{document}\n";
const set = () => w.evaluate((t) => window.__td.current.editor.setText(t), TEXT);
const get = () => w.evaluate(() => window.__td.current.editor.text);
const status = () => w.locator("#message").innerText().catch(() => "");
const keys = async (s) => {
  await w.locator(".cm-content:visible").first().focus();
  await w.keyboard.type(s);
};
const expect = (got, want) => {
  if (got !== want) throw new Error(`got ${JSON.stringify(got)}`);
  return got;
};
await step(":Unwrap joins the whole file", async () => {
  await set();
  await keys(":Unwrap\n");
  await w.waitForTimeout(800);
  expect(await get(), "\\documentclass{article}\n\\begin{document}\nOne two three\n\nFour five\n\\end{document}\n");
  return await status();
});
await step("u undoes it", async () => {
  await keys("u");
  await w.waitForTimeout(200);
  return expect(await get(), TEXT).length;
});
await step(":3,4Unwrap joins only those lines", async () => {
  await set();
  await keys(":3,4Unwrap\n");
  await w.waitForTimeout(800);
  return expect(await get(), "\\documentclass{article}\n\\begin{document}\nOne two\nthree\n\nFour\nfive\n\\end{document}\n");
});
await step("Vj:Unwrap on Four/five", async () => {
  await set();
  await keys("7GVj:Unwrap\n");
  await w.waitForTimeout(800);
  return expect(await get(), "\\documentclass{article}\n\\begin{document}\nOne\ntwo\nthree\n\nFour five\n\\end{document}\n");
});
await w.screenshot({ path: `${out}/unwrap.png` });
if (logs.length) console.log("page errors:", logs);
await app.close();
process.exit(failed ? 1 : 0);
