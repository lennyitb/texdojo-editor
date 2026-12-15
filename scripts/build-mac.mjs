// Bundles the web parts of the native macOS app into mac/Web/, which Xcode copies into the app.
// mac/build.sh runs it before xcodebuild.
import { build } from "esbuild";
import { copyFileSync, mkdirSync, rmSync } from "node:fs";

const out = "mac/Web";
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
await build({
  entryPoints: { editor: "src/web/editor-entry.ts" },
  outdir: out,
  bundle: true,
  platform: "browser",
  format: "iife",
  target: "safari26",
  logLevel: "info",
});
copyFileSync("src/web/editor.html", `${out}/editor.html`);
copyFileSync("src/renderer/app.css", `${out}/app.css`);
