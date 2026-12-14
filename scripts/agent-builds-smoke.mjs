// Drives the built app while Claude works on the document over MCP: the preview header shows
// Claude's build as it runs, then the page Claude looks at (with a mark on that page), a
// failed build in red, and Follow Claude (␣F) on and off. Usage (TEXDOJO_URL and TEXDOJO_TOKEN
// set; the owner token works at /mcp):
//   node scripts/agent-builds-smoke.mjs <outdir>
// It makes a fresh document for each run.
import { _electron as electron } from "playwright";

const [out = "."] = process.argv.slice(2);
const { TEXDOJO_URL: url, TEXDOJO_TOKEN: token } = process.env;
const auth = { Authorization: `Bearer ${token}` };
const doc = `agent${Date.now() % 1000000}`;
const title = `Agent smoke ${doc.slice(5)}`;
{
  const r = await fetch(`${url}/documents`, { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ title, slug: doc }) });
  if (!r.ok) throw new Error(`creating ${doc}: ${r.status}`);
  const b = await fetch(`${url}/documents/${doc}/builds`, { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: "{}" });
  await b.text();
}

let rpc = 0;
async function tool(name, args) {
  const r = await fetch(`${url}/mcp`, {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpc, method: "tools/call", params: { name, arguments: args } }),
  });
  const j = await r.json();
  if (j.error) throw new Error(`${name}: ${JSON.stringify(j.error)}`);
  return j.result.content.filter((c) => c.type === "text").map((c) => c.text).join("\n");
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
const until = async (what, pred, ms = 30000) => {
  const t0 = Date.now();
  for (;;) {
    const v = await pred();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
    await win.waitForTimeout(100);
  }
};
const pill = () => win.locator("#agent-pill").innerText().catch(() => "");

await step("open " + doc, async () => {
  await win.locator(".recent-card", { hasText: title }).first().click();
  await win.waitForSelector("#source-pane .cm-editor", { timeout: 20000 });
  await until("the PDF", async () => (await win.locator(".pdf-page").count()) > 0);
});

await step("Claude's build shows in the header while it runs", async () => {
  await tool("edit_file", { document: doc, path: "main.tex", old_text: "\\end{document}", new_text: "Claude added a line.\n\n\\end{document}" });
  await tool("compile", { document: doc, wait: false });
  const t = await until("the building pill", async () => {
    const p = await pill();
    return /building/.test(p) ? p : null;
  });
  await win.screenshot({ path: `${out}/agent-1-building.png` });
  return t;
});

await step("the page Claude looks at gets a mark and the header says so", async () => {
  await tool("view_pdf", { document: doc, page: 1 });
  const t = await until("the looking pill", async () => {
    const p = await pill();
    return /looking at p\. 1/.test(p) ? p : null;
  }).catch(async (e) => {
    throw new Error(`${e.message}; the header says ${JSON.stringify(await pill())}, marks: ${await win.locator(".claude-mark").count()}`);
  });
  await until("the page mark", async () => (await win.locator('.pdf-page[data-page="1"] .claude-mark').count()) === 1);
  await win.screenshot({ path: `${out}/agent-2-looking.png` });
  return t;
});

await step("␣F turns Follow Claude off and on", async () => {
  await win.locator(".pdf-scroll").click();
  await win.keyboard.press("Escape");
  await win.keyboard.press(" ");
  await win.keyboard.press("F");
  const off = await until("follow off", async () => !(await win.locator("#agent-pill .btn.on").count()));
  await win.keyboard.press(" ");
  await win.keyboard.press("F");
  const on = await until("follow on", async () => (await win.locator("#agent-pill .btn.on").count()) === 1);
  return { off, on };
});

await step("a failed build stays in the header in red with its error", async () => {
  await tool("edit_file", { document: doc, path: "main.tex", old_text: "Claude added a line.", new_text: "\\undefinedmacro" });
  await tool("compile", { document: doc, wait: false });
  const t = await until("the failed pill", async () => {
    const p = await pill();
    return /failed/.test(p) ? p : null;
  });
  if (!/Undefined control sequence/.test(t)) throw new Error(`no error in the pill: ${t}`);
  await win.screenshot({ path: `${out}/agent-3-failed.png` });
  await tool("edit_file", { document: doc, path: "main.tex", old_text: "\\undefinedmacro", new_text: "Fixed." });
  await tool("compile", { document: doc });
  return t;
});

const errs = logs.filter((l) => /pageerror|\[error\]/.test(l));
if (errs.length) console.log(errs.join("\n"));
await app.close();
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
