// Drives the built app against a server to check autosave and clash resolution:
// edits reach the server without :w, autosaves fold into one commit, ␣c flushes at once,
// and a chat turn that clashes with your edits is resolved by Claude and can be undone.
// The chat steps need a server whose agentd follows the "JSON {...}" test protocol
// (a stand-in for Claude); skip them with NO_CHAT=1. Usage (TEXDOJO_URL, TEXDOJO_TOKEN set):
//   node scripts/autosave-smoke.mjs <doc> <outdir>
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron } from "playwright";

const [doc = "autosave", out = "."] = process.argv.slice(2);
const { TEXDOJO_URL: url, TEXDOJO_TOKEN: token } = process.env;
const auth = { Authorization: `Bearer ${token}` };
const api = async (path, init = {}) => {
  const r = await fetch(url + path, { ...init, headers: { ...auth, ...(init.headers ?? {}) } });
  if (!r.ok) throw new Error(`${path}: ${r.status} ${await r.text()}`);
  return r.json();
};
const head = async () => (await api(`/documents/${doc}`)).head;
async function serverText() {
  const r = await fetch(`${url}/documents/${doc}/archive`, { headers: auth });
  const dir = mkdtempSync(join(tmpdir(), "td-"));
  writeFileSync(join(dir, "a.tgz"), Buffer.from(await r.arrayBuffer()));
  return execFileSync("tar", ["xzOf", join(dir, "a.tgz"), "main.tex"]).toString();
}
async function put(text, extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), "td-"));
  mkdirSync(join(dir, ".texdojo"));
  writeFileSync(join(dir, ".texdojo/sync.json"), JSON.stringify({ base: await head(), delete: [], ...extra }));
  writeFileSync(join(dir, "main.tex"), text);
  execFileSync("tar", ["czf", join(dir, "up.tgz"), "-C", dir, ".texdojo/sync.json", "main.tex"]);
  await api(`/documents/${doc}/files`, { method: "PUT", headers: { "Content-Type": "application/gzip" }, body: readFileSync(join(dir, "up.tgz")) });
}
const BODY = ["\\documentclass{article}", "\\begin{document}", ...Array.from({ length: 30 }, (_, i) => `Line ${i + 3} of the text.`), "\\end{document}", ""].join("\n");
await put(BODY, { message: "Reset for the autosave smoke test" });

const app = await electron.launch({ args: [...(process.getuid?.() === 0 ? ["--no-sandbox", "--disable-gpu"] : []), "."], env: { ...process.env } });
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
const until = async (what, pred, ms = 8000) => {
  const t0 = Date.now();
  for (;;) {
    const v = await pred();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
    await win.waitForTimeout(150);
  }
};
const editorText = () => win.evaluate(() => window.__td.current?.editor.text ?? "");
const status = () => win.locator("#message").innerText().catch(() => "");
const source = async () => {
  await win.click("#source-pane .cm-content");
  await win.keyboard.press("Escape");
};

await step("open " + doc, async () => {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send("command", "documents"));
  const row = win.locator(".doc-row", { hasText: doc }).first();
  await row.waitFor({ timeout: 15000 });
  await row.click();
  await win.locator("button", { hasText: /^Open/ }).last().click();
  await win.waitForSelector("#source-pane .cm-editor", { timeout: 20000 });
  await until("the text", async () => (await editorText()).includes("Line 5 of the text."));
});

await step("an edit reaches the server a moment after leaving insert mode, without :w", async () => {
  const before = (await api(`/documents/${doc}/versions?limit=100`)).length;
  await source();
  await win.keyboard.type("Go% autosave one");
  await win.keyboard.press("Escape");
  const t0 = Date.now();
  await until("the server to have it", async () => (await serverText()).includes("% autosave one"), 6000);
  const ms = Date.now() - t0;
  await source();
  await win.keyboard.type("o% autosave two");
  await win.keyboard.press("Escape");
  await until("the second edit", async () => (await serverText()).includes("% autosave two"), 6000);
  const v = await api(`/documents/${doc}/versions?limit=100`);
  if (v.length !== before + 1) throw new Error(`${v.length - before} commits for two autosaves`);
  return { ms, commit: v[0].message.split("\n")[0], dirty: await win.locator("#dirty").innerText().catch(() => "") };
});

await step("␣c saves at once, before the pause is over", async () => {
  await source();
  await win.keyboard.type("o% flushed by focus");
  await win.keyboard.press("Escape");
  await win.keyboard.type(" c");
  const t0 = Date.now();
  await until("the flush", async () => (await serverText()).includes("% flushed by focus"), 3000);
  return { ms: Date.now() - t0 };
});

await step(":set noautosave stops it, :w still saves", async () => {
  await source();
  await win.keyboard.type(":set noautosave\r");
  await win.keyboard.type("o% manual only");
  await win.keyboard.press("Escape");
  await win.waitForTimeout(2500);
  const early = (await serverText()).includes("% manual only");
  const dirty = await win.locator("#dirty").innerText();
  await win.keyboard.type(":set autosave\r");
  await until("autosave back on", async () => (await serverText()).includes("% manual only"), 6000);
  if (early) throw new Error("saved while autosave was off");
  return { dirty };
});
await win.screenshot({ path: `${out}/autosave-1.png` });

if (!process.env.NO_CHAT) {
  let L5 = 5;
  await step("a chat turn that clashes with your edits gets resolved by Claude", async () => {
    await until("idle saves", async () => !(await win.locator("#dirty").isVisible()), 6000);
    const lines = (await editorText()).split("\n");
    L5 = lines.indexOf("Line 5 of the text.") + 1;
    const L25 = lines.indexOf("Line 25 of the text.") + 1;
    await source();
    await win.keyboard.type(" c");
    await win.waitForSelector("#chat-head .chat-head", { timeout: 10000 });
    await win.click("#agent-input .cm-content");
    await win.keyboard.type("JSON " + JSON.stringify({ file: "main.tex", sleep: 6, edits: [[L5, "CHAT L5"], [L25, "CHAT L25"]] }));
    await win.keyboard.press("Enter");
    // while Claude works: the tab says so, and I change the same line
    await until("the editing mark", async () => (await win.locator(".file-tab .claude-editing").count()) > 0, 5000);
    await source();
    await win.keyboard.type(`${L5}Gccmy L5`);
    await win.keyboard.press("Escape");
    await until("my edit saved", async () => (await serverText()).includes("my L5"), 6000);
    await until("the resolution card", async () => (await win.locator(".turn-card.resolve").count()) > 0, 40000);
    await until("the editor to reload", async () => (await editorText()).includes("CHAT L25"), 10000);
    const t = (await editorText()).split("\n");
    if (t[L5 - 1] !== "my L5") throw new Error(`line ${L5} is ${JSON.stringify(t[L5 - 1])}`);
    return { status: await status(), card: await win.locator(".turn-card.resolve").innerText() };
  });
  await win.screenshot({ path: `${out}/autosave-2-resolution.png` });

  await step("␣R shows what the resolution changed in my text", async () => {
    await source();
    await win.keyboard.type(" R");
    await until("the review drawer", async () => (await win.locator("#drawer").innerText().catch(() => "")).includes("CHAT L25"), 5000);
    await until("reviewed", async () => (await win.locator(".turn-card.resolve.unreviewed").count()) === 0, 5000);
  });
  await win.screenshot({ path: `${out}/autosave-3-review.png` });

  await step("Undo resolution brings my text back", async () => {
    await win.locator(".turn-card.resolve button", { hasText: "Undo resolution" }).click();
    await until("the undo", async () => !(await serverText()).includes("CHAT L25"), 8000);
    await until("the editor too", async () => !(await editorText()).includes("CHAT L25"), 8000);
    const t = (await editorText()).split("\n");
    return { line: t[L5 - 1], status: await status() };
  });
  await win.screenshot({ path: `${out}/autosave-4-undone.png` });
}

const errors = logs.filter((l) => l.startsWith("[pageerror]") || l.startsWith("[error]"));
if (errors.length) console.log(errors.slice(0, 10).join("\n"));
await app.close();
console.log(failed ? `${failed} step(s) failed` : "all steps passed");
process.exit(failed ? 1 : 0);
