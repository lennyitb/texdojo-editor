// Checks the ⌘Q flow without a server: fakes an unsaved file, stubs the dialogs with the
// given answers, quits, and reports whether the app went away. A successful save-and-quit
// needs a server, so it is not covered here.
// Usage: npm run build && xvfb-run -a node scripts/quit-smoke.mjs   (or plain node on a Mac)
import { _electron as electron } from "playwright";

const dir = new URL("..", import.meta.url).pathname;
async function trial(name, dirty, responses) {
  const app = await electron.launch({ args: ["--no-sandbox", dir], cwd: dir, env: { ...process.env, TEXDOJO_URL: "http://127.0.0.1:9", TEXDOJO_TOKEN: "x" } });
  const win = await app.firstWindow();
  await win.waitForTimeout(1500);
  await app.evaluate(({ dialog }, responses) => {
    globalThis.__calls = [];
    const r = [...responses];
    dialog.showMessageBox = async (_w, o) => (globalThis.__calls.push(o.message), { response: r.shift() ?? 0 });
    dialog.showMessageBoxSync = (_w, o) => (globalThis.__calls.push("unload prompt: " + o.message), 1);
  }, responses);
  if (dirty) await win.evaluate(() => window.__td.files.set("main.tex", { path: "main.tex", editor: { text: "a" }, saved: "b" }));
  let exited = false;
  app.process().on("exit", () => (exited = true));
  await app.evaluate(({ app }) => app.quit());
  for (let i = 0; i < 40 && !exited; i++) await new Promise((r) => setTimeout(r, 100));
  const calls = exited ? "" : JSON.stringify(await app.evaluate(() => globalThis.__calls));
  console.log(`${name}: ${exited ? "quit" : "still open"} ${calls}`);
  if (!exited) app.process().kill("SIGKILL");
}
await trial("clean", false, []);
// with no server the save fails, so these reach the one dialog quitting can show
await trial("unsaved, save fails, Cancel", true, [0]);
await trial("unsaved, save fails, Quit Without Saving", true, [1]);
