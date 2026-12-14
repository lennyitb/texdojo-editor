// Measures what the corners addon does on this Mac: for each title bar and toolbar style,
// the window's corner radius and where the traffic lights sit, plus a screenshot of the
// top left corner. Run on macOS after `npm run build`:
//   npx electron scripts/corners-check.cjs [out-dir]
const { app, BrowserWindow } = require("electron");
const { execFileSync } = require("node:child_process");
const { mkdirSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");

const out = process.argv.find((a, i) => i > 1 && !a.startsWith("-") && !a.endsWith(".cjs")) ?? "corners-check";
const addonFile = join(__dirname, "..", "dist", "native", "corners.node");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// each style's window is closed before the next opens; that must not quit the app
app.on("window-all-closed", () => {});

app.whenReady().then(async () => {
  mkdirSync(out, { recursive: true });
  const m = { exports: {} };
  process.dlopen(m, addonFile);
  const a = m.exports;
  const rows = [];
  const os = execFileSync("sw_vers", ["-productVersion"]).toString().trim();
  for (const titleBarStyle of ["hiddenInset", "hidden"]) {
    for (const style of ["none", "compact", "unified"]) {
      const win = new BrowserWindow({ x: 200, y: 200, width: 900, height: 560, titleBarStyle, backgroundColor: "#e9e8e3", show: true });
      await win.loadURL("data:text/html,<body style='margin:0;background:%23e9e8e3'><div style='height:40px;border-bottom:1px solid %23999'></div></body>");
      await sleep(400);
      const h = win.getNativeWindowHandle();
      const before = { radius: a.cornerRadius(h), lights: a.trafficLights(h) };
      if (style !== "none") a.setToolbar(h, style);
      await sleep(400);
      const after = { radius: a.cornerRadius(h), lights: a.trafficLights(h) };
      // what src/main/corners.ts does: pin the lights where AppKit put them
      if (style !== "none" && after.lights) win.setWindowButtonPosition({ x: after.lights.x, y: after.lights.y });
      win.setSize(1000, 640);
      await sleep(400);
      const resized = { radius: a.cornerRadius(h), lights: a.trafficLights(h) };
      const name = `${titleBarStyle}-${style}`;
      try {
        // the window's top left corner and a little desktop around it
        execFileSync("screencapture", ["-x", "-R", "170,170,260,140", join(out, `${name}.png`)]);
      } catch (e) {
        console.log("screencapture failed:", e.message);
      }
      if (style !== "none") {
        win.setFullScreen(true);
        await sleep(1500);
        a.setToolbar(h, "none");
        win.setFullScreen(false);
        await sleep(1500);
        a.setToolbar(h, style);
        await sleep(300);
      }
      const afterFullScreen = { radius: a.cornerRadius(h), lights: a.trafficLights(h) };
      rows.push({ name, before, after, resized, afterFullScreen });
      console.log(JSON.stringify({ name, before, after, resized, afterFullScreen }));
      win.destroy();
      await sleep(200);
    }
  }
  writeFileSync(join(out, "results.json"), JSON.stringify({ os, electron: process.versions.electron, rows }, null, 2));
  app.quit();
});
