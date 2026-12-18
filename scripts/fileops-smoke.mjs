// Rename, delete and new file against a server (POST /documents/{id}/files/ops): the ex
// commands, :UndoFile, file mode (␣x), and open tabs following renames and deletes made
// elsewhere (an agent, MCP, another window). Makes a fresh document titled "File ops test".
// Usage: TEXDOJO_URL=… TEXDOJO_TOKEN=… node scripts/fileops-smoke.mjs <outdir>
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron } from "playwright";

const [out = "."] = process.argv.slice(2);
const { TEXDOJO_URL: url, TEXDOJO_TOKEN: token } = process.env;
const auth = { Authorization: `Bearer ${token}` };
const api = async (path, init = {}) => {
  const r = await fetch(url + path, { ...init, headers: { ...auth, "Content-Type": "application/json", ...(init.headers ?? {}) } });
  if (!r.ok) throw new Error(`${path}: ${r.status} ${await r.text()}`);
  return r.json();
};
const slug = `fo-${Date.now().toString(36)}`;
const doc = await api("/documents", { method: "POST", body: JSON.stringify({ title: "File ops test", slug }) });
const ops = (o) => api(`/documents/${slug}/files/ops`, { method: "POST", body: JSON.stringify({ ops: o }) });
const MAIN = "\\documentclass{article}\n\\begin{document}\n\\input{sections/intro}\n\\end{document}\n";
{
  const dir = mkdtempSync(join(tmpdir(), "td-"));
  mkdirSync(join(dir, ".texdojo"));
  writeFileSync(join(dir, ".texdojo/sync.json"), JSON.stringify({ base: doc.head, delete: [] }));
  writeFileSync(join(dir, "main.tex"), MAIN);
  execFileSync("tar", ["czf", join(dir, "up.tgz"), "-C", dir, ".texdojo/sync.json", "main.tex"]);
  const r = await fetch(`${url}/documents/${slug}/files`, { method: "PUT", headers: { ...auth, "Content-Type": "application/gzip" }, body: readFileSync(join(dir, "up.tgz")) });
  if (!r.ok) throw new Error(await r.text());
}
await ops([
  { op: "create", path: "sections/intro.tex", text: "Intro text.\n" },
  { op: "create", path: "sections/other.tex", text: "Other text.\n" },
  { op: "create", path: "sections/gone.tex", text: "Gone text.\n" },
]);
const serverFile = async (path) => {
  const r = await fetch(`${url}/documents/${slug}/archive`, { headers: auth });
  const dir = mkdtempSync(join(tmpdir(), "td-"));
  writeFileSync(join(dir, "a.tgz"), Buffer.from(await r.arrayBuffer()));
  try {
    return execFileSync("tar", ["xzOf", join(dir, "a.tgz"), path], { stdio: ["ignore", "pipe", "ignore"] }).toString();
  } catch {
    return null;
  }
};

const app = await electron.launch({ args: [...(process.getuid?.() === 0 ? ["--no-sandbox", "--disable-gpu"] : []), "."], env: { ...process.env } });
const w = await app.firstWindow();
const logs = [];
w.on("pageerror", (e) => logs.push(e.message));
await w.setViewportSize({ width: 1440, height: 900 }).catch(() => {});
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
const until = async (what, pred, ms = 10000) => {
  const t0 = Date.now();
  for (;;) {
    const v = await pred();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
    await w.waitForTimeout(150);
  }
};
const state = () =>
  w.evaluate(() => {
    const S = window.__td;
    return { current: S.current?.path ?? null, tabs: [...S.files.keys()], text: S.current?.editor.text ?? "", dirty: S.current ? S.current.editor.text !== S.current.saved : false, main: S.doc?.main };
  });
const status = () => w.locator("#message").innerText().catch(() => "");
const keys = async (s) => {
  await w.locator(".cm-content:visible").first().focus();
  await w.keyboard.press("Escape");
  await w.keyboard.type(s);
};

await step("open the document", async () => {
  // the newest document is the first recent card
  const card = w.locator(".recent-card", { hasText: "File ops test" }).first();
  await card.waitFor({ timeout: 20000 });
  await card.click();
  await w.waitForSelector("#source-pane .cm-editor", { timeout: 20000 });
  await until("this run's document", async () => w.evaluate((s) => window.__td.doc?.slug === s, slug));
  return (await until("main.tex", async () => (await state()).current === "main.tex" && (await state()))).current;
});

await step(":e a section, type, :Move renames it with the edit and the \\input", async () => {
  await keys(":e sections/intro.tex\n");
  await until("intro open", async () => (await state()).current === "sections/intro.tex");
  await keys("ggIEdited. ");
  await w.keyboard.press("Escape");
  await keys(":Move opening.tex\n");
  await until("the tab to follow", async () => (await state()).current === "sections/opening.tex");
  const s = await state();
  if (!s.text.startsWith("Edited. Intro text.")) throw new Error(`text ${JSON.stringify(s.text)}`);
  const onServer = await serverFile("sections/opening.tex");
  if (!onServer?.startsWith("Edited. Intro text.")) throw new Error(`server has ${JSON.stringify(onServer)}`);
  if (await serverFile("sections/intro.tex")) throw new Error("the old file is still there");
  const main = await serverFile("main.tex");
  if (!main.includes("\\input{sections/opening}")) throw new Error(`main.tex: ${main}`);
  return { tabs: s.tabs, message: await status() };
});

await step("main.tex's open tab shows the updated \\input", async () => {
  await keys(":e main.tex\n");
  await until("main.tex", async () => (await state()).text.includes("\\input{sections/opening}"));
  return (await state()).current;
});

await step(":UndoFile puts the name back", async () => {
  await keys(":e sections/opening.tex\n");
  await until("opening", async () => (await state()).current === "sections/opening.tex");
  await keys(":UndoFile\n");
  await until("the old name", async () => (await state()).current === "sections/intro.tex");
  if (!(await serverFile("main.tex")).includes("\\input{sections/intro}")) throw new Error("\\input not put back");
  return await status();
});

await step("a rename elsewhere: the open tab follows with its unsaved edits", async () => {
  await keys(":set noautosave\n");
  await keys("GoMore, not saved.");
  await w.keyboard.press("Escape");
  await ops([{ op: "move", from: "sections/intro.tex", to: "chapters/one.tex" }]);
  await until("the tab to follow", async () => (await state()).current === "chapters/one.tex", 15000);
  const s = await state();
  if (!s.dirty || !s.text.includes("More, not saved.")) throw new Error(`lost the edit: ${JSON.stringify(s)}`);
  return { message: await status(), tabs: s.tabs };
});

await step("a delete elsewhere: a clean tab closes", async () => {
  await keys(":e sections/other.tex\n");
  await until("other", async () => (await state()).current === "sections/other.tex");
  await keys(":e chapters/one.tex\n");
  await ops([{ op: "delete", path: "sections/other.tex" }]);
  await until("the tab to close", async () => !(await state()).tabs.includes("sections/other.tex"), 15000);
  return (await state()).tabs;
});

await step("a delete elsewhere: a tab with unsaved edits stays, :w brings the file back", async () => {
  await keys(":e sections/gone.tex\n");
  await until("gone", async () => (await state()).current === "sections/gone.tex");
  await keys("ggIKeep me. ");
  await w.keyboard.press("Escape");
  await ops([{ op: "delete", path: "sections/gone.tex" }]);
  await until("the warning", async () => /deleted/.test(await status()), 15000);
  const s = await state();
  if (s.current !== "sections/gone.tex" || !s.dirty) throw new Error(`tab: ${JSON.stringify(s)}`);
  await keys(":w\n");
  await until("the file back", async () => (await serverFile("sections/gone.tex"))?.startsWith("Keep me."));
  return await status();
});

await step(":NewFile opens the new file; :Delete removes it", async () => {
  await keys(":set autosave\n");
  await keys(":NewFile notes/todo.tex\n");
  await until("the new tab", async () => (await state()).current === "notes/todo.tex");
  if ((await serverFile("notes/todo.tex")) !== "") throw new Error("not on the server");
  await keys(":Delete\n");
  await until("the tab to close", async () => !(await state()).tabs.includes("notes/todo.tex"));
  if ((await serverFile("notes/todo.tex")) !== null) throw new Error("still on the server");
  return await status();
});

await step(":Delete on the main file is refused", async () => {
  await keys(":Delete main.tex\n");
  await w.waitForTimeout(400);
  if ((await serverFile("main.tex")) === null) throw new Error("deleted it");
  return await status();
});

await step("␣x: file mode opens the files list; r asks for the new name on the ex line", async () => {
  await keys(" x");
  await w.waitForSelector(".outline:not([hidden])", { timeout: 4000 });
  await w.locator(".ol-files-list").focus();
  await w.screenshot({ path: `${out}/fileops-mode.png` });
  await w.keyboard.press("r");
  await w.waitForTimeout(300);
  const ex = await w.evaluate(() => window.__td.current?.editor.vim.cmdline?.text ?? null);
  await w.keyboard.press("Escape");
  if (!ex?.startsWith("Move ")) throw new Error(`ex line ${JSON.stringify(ex)}`);
  return ex;
});

await w.screenshot({ path: `${out}/fileops.png` });
if (logs.length) console.log("page errors:", logs);
await app.close();
process.exit(failed ? 1 : 0);
