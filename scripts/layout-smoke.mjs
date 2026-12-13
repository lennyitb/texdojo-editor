// Drives the built app through the layout work: the ␣ overlay, file and preview tabs, the
// Files / Outline panel, the history drawer, the chat's title bar and composer, and Edit in
// place on a figure. Usage: node scripts/layout-smoke.mjs <figure line> <outdir>
// (opens the first recent document; the figure line is one inside a figure of its main file)
import { _electron as electron } from "playwright";

const [line = "15", out = "."] = process.argv.slice(2);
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
const shot = (name) => win.screenshot({ path: `${out}/${name}.png` });
const msg = () => win.locator("#message").innerText().catch(() => "");
const editor = async () => {
  await win.click(".ed:not([hidden]) .cm-content");
  await win.keyboard.press("Escape");
};
const ex = async (cmd) => {
  await win.keyboard.type(":" + cmd);
  await win.keyboard.press("Enter");
};
const tabs = (sel) => win.locator(`${sel} .file-tab .tab-name`).allInnerTexts();

await step("open the document", async () => {
  await win.keyboard.press("1");
  await win.waitForSelector(".cm-editor", { timeout: 20000 });
  await editor();
  return { files: await tabs("#file-tabs"), preview: await tabs("#preview-tabs") };
});
await shot("01-open");

await step("␣ and a pause shows the overlay", async () => {
  await win.keyboard.press(" ");
  await win.waitForSelector(".leader-overlay:not([hidden])", { timeout: 3000 });
  const groups = await win.locator(".leader-overlay .lo-title").allInnerTexts();
  await shot("02-overlay");
  await win.keyboard.press(" ");
  await win.waitForTimeout(150);
  const jump = await win.locator(".leader-overlay .lo-key").allInnerTexts();
  await win.keyboard.press("Escape");
  await win.waitForTimeout(150);
  await win.keyboard.press("Escape");
  return { groups, jump: jump.slice(0, 5), hidden: await win.locator(".leader-overlay").isHidden() };
});

await step("␣ typed quickly never shows it", async () => {
  await win.keyboard.type(" e");
  await win.waitForTimeout(1300);
  return { hidden: await win.locator(".leader-overlay").isHidden() };
});

await step("␣o opens the panel; Tab switches to Files", async () => {
  await win.keyboard.type(" o");
  await win.waitForSelector(".outline:not([hidden])");
  const outline = await win.locator(".ol-item .ol-label").allInnerTexts();
  await shot("03-outline");
  await win.keyboard.press("Tab");
  await win.waitForTimeout(150);
  const files = await win.locator(".ol-files-list .ol-file").allInnerTexts();
  await shot("04-files");
  // open plots/: l on the folder, then j and l on the file
  const rows = await win.locator(".ol-files-list .ol-file").allInnerTexts();
  const dir = rows.findIndex((r) => r.includes("plots"));
  await win.keyboard.press("g");
  await win.keyboard.press("g");
  for (let i = 0; i < dir; i++) await win.keyboard.press("j");
  await win.keyboard.press("l");
  await win.keyboard.press("j");
  await win.keyboard.press("l");
  await win.waitForTimeout(500);
  return { outline, files, open: await tabs("#file-tabs"), panel: await win.locator(".outline").isVisible() };
});
await shot("05-two-tabs");

await step("gt / gT and :q on file tabs", async () => {
  await editor();
  await win.keyboard.type("gt");
  await win.waitForTimeout(200);
  const a = await win.locator("#file-tabs .file-tab.active .tab-name").innerText();
  await win.keyboard.type("gT");
  await win.waitForTimeout(200);
  const b = await win.locator("#file-tabs .file-tab.active .tab-name").innerText();
  await ex("q");
  await win.waitForTimeout(400);
  return { a, b, after: await tabs("#file-tabs") };
});

await step("␣l opens the Build log tab, ␣l again goes back", async () => {
  await editor();
  await win.keyboard.type(" l");
  await win.waitForTimeout(300);
  const log = await win.locator("#log-view").isVisible();
  const active = await win.locator("#preview-tabs .file-tab.active .tab-name").innerText();
  await shot("06-log-tab");
  await win.keyboard.type("gT");
  await win.waitForTimeout(300);
  const back = await win.locator("#preview-tabs .file-tab.active .tab-name").innerText();
  return { log, active, back };
});

await step("history drawer", async () => {
  await editor();
  await win.keyboard.type(" h");
  await win.waitForTimeout(800);
  const rows = await win.locator("#drawer-body .hist").allInnerTexts();
  await shot("07-history");
  await win.keyboard.type(" h");
  return rows.slice(0, 6).map((r) => r.replace(/\s+/g, " "));
});

await step("Claude sidebar: a chat with a markdown reply, folded tools and an AI title", async () => {
  await editor();
  await win.keyboard.type(" c");
  await win.waitForTimeout(800);
  await shot("08-chat-new");
  await win.keyboard.type("MD make the sweep plot taller with a grid");
  await win.keyboard.press("Enter");
  await win.waitForSelector(".msg-agent .md li", { timeout: 120000 });
  await win.waitForFunction(() => /Taller sweep/.test(document.querySelector("#chat-head")?.textContent ?? ""), null, { timeout: 60000 }).catch(() => {});
  await win.waitForTimeout(1500);
  await shot("09-chat-reply");
  return {
    head: await win.locator("#chat-head").innerText(),
    activity: await win.locator(".activity-line").allInnerTexts(),
    turns: await win.locator(".turn-row").allInnerTexts(),
    controls: await win.locator("#chat-controls").innerText(),
    code: await win.locator(".msg-agent pre.md-code").count(),
  };
});

await step("the activity row unfolds", async () => {
  await win.locator(".activity-line").first().click();
  await win.waitForTimeout(200);
  return await win.locator(".activity .msg-tool").count();
});

await step(":Chats opens the menu; :RenameChat renames", async () => {
  await win.click("#agent-input .cm-content");
  await win.keyboard.press("Escape");
  await ex("Chats");
  await win.waitForSelector(".chat-menu", { timeout: 3000 });
  await shot("10-chat-menu");
  const items = await win.locator(".chat-menu-item .chat-title").allInnerTexts();
  await win.keyboard.press("Escape");
  await win.click("#agent-input .cm-content");
  await win.keyboard.press("Escape");
  await ex("RenameChat Sweep plot tweaks");
  await win.waitForTimeout(800);
  return { items, head: await win.locator("#chat-head").innerText() };
});

await step(`:EditInPlace on the figure at line ${line}`, async () => {
  await editor();
  await ex(line);
  const t0 = Date.now();
  await ex("EditInPlace");
  await win.waitForFunction(() => [...document.querySelectorAll("#preview-tabs .file-tab .tab-name")].some((e) => /Figure · \d/.test(e.textContent ?? "")), null, { timeout: 120000 });
  await win.waitForSelector(".pdf-page canvas", { timeout: 30000 });
  await win.waitForTimeout(600);
  await shot("11-edit-in-place");
  return { secs: (Date.now() - t0) / 1000, tabs: await tabs("#preview-tabs"), msg: await msg() };
});

await step("an edit in the figure rebuilds just the figure", async () => {
  await editor();
  // the circuit's label: change RC to R C (a visible change)
  await win.keyboard.type("/{RC}");
  await win.keyboard.press("Enter");
  await win.keyboard.type("lli ");
  await win.keyboard.press("Escape");
  const t0 = Date.now();
  await win.waitForFunction(() => [...document.querySelectorAll("#preview-tabs .file-tab .tab-name")].some((e) => /building/.test(e.textContent ?? "")), null, { timeout: 15000 });
  await win.waitForFunction(() => [...document.querySelectorAll("#preview-tabs .file-tab .tab-name")].some((e) => /Figure · \d/.test(e.textContent ?? "")), null, { timeout: 60000 });
  await win.waitForTimeout(600);
  await shot("12-edit-rebuilt");
  return { secs: (Date.now() - t0) / 1000, tabs: await tabs("#preview-tabs") };
});

await step(":EditInPlace again stops", async () => {
  await ex("EditInPlace");
  await win.waitForTimeout(500);
  return { tabs: await tabs("#preview-tabs"), msg: await msg() };
});

await step("history folds the board commits", async () => {
  await editor();
  await win.keyboard.type(" h");
  await win.waitForTimeout(1000);
  await shot("13-history-after");
  return (await win.locator("#drawer-body .hist").allInnerTexts()).slice(0, 6).map((r) => r.replace(/\s+/g, " "));
});

const errs = logs.filter((l) => /pageerror|\[error\]/i.test(l)).slice(0, 10);
if (errs.length) console.log(errs.join("\n"));
await app.close();
process.exit(failed ? 1 : 0);
