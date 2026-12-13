// Drives the built app while another client changes the document on the server, the way an
// MCP edit does: the editor must reload clean files, merge into unsaved edits, mark clashes,
// and reload by hand with ␣r. Usage (TEXDOJO_URL and TEXDOJO_TOKEN set, a document whose
// main.tex is the article template):
//   node scripts/reload-smoke.mjs <doc> <outdir>
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron } from "playwright";

const [doc = "feed", out = "."] = process.argv.slice(2);
const { TEXDOJO_URL: url, TEXDOJO_TOKEN: token } = process.env;
const auth = { Authorization: `Bearer ${token}` };

async function head() {
  return (await (await fetch(`${url}/documents/${doc}`, { headers: auth })).json()).head;
}
async function serverText() {
  const r = await fetch(`${url}/documents/${doc}/archive`, { headers: auth });
  const dir = mkdtempSync(join(tmpdir(), "td-"));
  writeFileSync(join(dir, "a.tgz"), Buffer.from(await r.arrayBuffer()));
  return execFileSync("tar", ["xzOf", join(dir, "a.tgz"), "main.tex"]).toString();
}
/** Changes main.tex on the server as another client would (a sync whose base is the head). */
async function remoteEdit(fn, message) {
  const base = await head();
  const text = fn(await serverText());
  const dir = mkdtempSync(join(tmpdir(), "td-"));
  mkdirSync(join(dir, ".texdojo"));
  writeFileSync(join(dir, ".texdojo/sync.json"), JSON.stringify({ base, delete: [], message }));
  writeFileSync(join(dir, "main.tex"), text);
  execFileSync("tar", ["czf", join(dir, "up.tgz"), "-C", dir, ".texdojo/sync.json", "main.tex"]);
  const { readFileSync } = await import("node:fs");
  const r = await fetch(`${url}/documents/${doc}/files`, { method: "PUT", headers: { ...auth, "Content-Type": "application/gzip" }, body: readFileSync(join(dir, "up.tgz")) });
  if (!r.ok) throw new Error(`remote edit: ${r.status} ${await r.text()}`);
}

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
    console.log(`FAIL ${name}: ${e.message}`);
  }
};
const editorText = () => win.locator(".ed:not([hidden]) .cm-content").first().innerText();
const status = async () => {
  await win.waitForTimeout(400);
  return win.locator("#message").innerText().catch(() => "");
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
const vim = async (keys) => {
  await win.locator(".ed:not([hidden]) .cm-content").first().click();
  await win.keyboard.press("Escape");
  await win.keyboard.type(keys);
  await win.keyboard.press("Escape");
  await win.waitForTimeout(300);
};

const TEMPLATE = ["\\documentclass{article}", "\\usepackage{fontspec}", "", "\\title{Untitled}", "\\author{}", "", "\\begin{document}", "\\maketitle", "", "Start writing here.", "", "\\end{document}", ""].join("\n");
await remoteEdit(() => TEMPLATE, "Reset for the reload smoke test").catch(() => {});

await step("open " + doc, async () => {
  await win.keyboard.press(process.platform === "darwin" ? "Meta+o" : "Control+o");
  await win.waitForSelector("#palette-list .item, #home .doc, #home [data-slug]", { timeout: 10000 }).catch(() => {});
  if (await win.locator("#palette-input").isVisible()) {
    await win.fill("#palette-input", doc);
    await win.keyboard.press("Enter");
  } else await win.getByText(doc, { exact: false }).first().click();
  await win.waitForSelector(".cm-editor", { timeout: 20000 });
  await until("the text", async () => (await editorText()).includes("Start writing here."));
  // these steps need edits that stay unsaved (autosave-smoke.mjs covers autosave)
  await vim(":set noautosave\r");
});

await step("clean file reloads by itself after a remote edit", async () => {
  await remoteEdit((t) => t.replace("Start writing here.", "Claude wrote this over MCP."), "MCP edit");
  await until("the new text", async () => (await editorText()).includes("Claude wrote this over MCP."));
  return await status();
});
await win.screenshot({ path: `${out}/reload-1-clean.png` });

await step("unsaved edits merge with a remote edit to other lines", async () => {
  await vim("ggO% my unsaved note");
  await remoteEdit((t) => t.replace("\\title{Untitled}", "\\title{Merged}"), "MCP edit 2");
  await until("the merge", async () => {
    const t = await editorText();
    return t.includes("\\title{Merged}") && t.includes("% my unsaved note");
  });
  const dirty = await win.locator("#dirty").innerText().catch(() => "");
  return { status: await status(), dirty };
});
await win.screenshot({ path: `${out}/reload-2-merged.png` });

await step("a clash keeps both versions between markers, and save refuses", async () => {
  await vim("gg/Claude wrote\rccmy line");
  await remoteEdit((t) => t.replace("Claude wrote this over MCP.", "Claude changed it again."), "MCP edit 3");
  await until("markers", async () => {
    const t = await editorText();
    return t.includes("<<<<<<<") && t.includes("my line") && t.includes("Claude changed it again.");
  });
  const s1 = await status();
    await vim(":w\r");
  await win.waitForTimeout(500);
  return { onClash: s1, onSave: await status() };
});
await win.screenshot({ path: `${out}/reload-3-clash.png` });

await step("resolving and saving reaches the server", async () => {
  // delete the marker block, keep "my line"
  await vim("gg/^<<<<<<<\rdd/^=======\rd/^>>>>>>>\rdd");
  await vim(":w\r");
  await until("the save", async () => (await serverText()).includes("my line"));
  const t = await serverText();
  return { markers: t.includes("<<<<<<<"), note: t.includes("% my unsaved note"), title: t.includes("\\title{Merged}") };
});

await step("a build someone else starts reloads the PDF", async () => {
  await until("the editor's own build", async () => !/Building|running/i.test(await win.locator("#build-status").innerText().catch(() => "")), 120000);
  const pages = async () => (await win.locator("#pdf-info").innerText().catch(() => "")).match(/of (\d+)/)?.[1];
  const before = await pages();
  await remoteEdit((t) => t.replace("\\end{document}", "\\newpage\nA new page from MCP.\n\\end{document}"), "MCP edit 4");
  const r = await fetch(`${url}/documents/${doc}/builds`, { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: "{}" });
  await r.text();
  const after = await until("the new PDF", async () => {
    const n = await pages();
    return n && n !== before ? n : null;
  }, 30000);
  return { before, after };
});
await win.screenshot({ path: `${out}/reload-4-pdf.png` });

await step("␣r reloads by hand", async () => {
  await vim(" r");
  await until("a reply", async () => /Up to date|Reloaded/.test(await status()));
  return await status();
});
await win.screenshot({ path: `${out}/reload-5-manual.png` });

const errs = logs.filter((l) => /error/i.test(l));
if (errs.length) console.log(errs.slice(0, 10).join("\n"));
await app.close();
process.exit(failed ? 1 : 0);
