// Bundles the web parts of the native macOS app into mac/Web/, which Xcode copies into the app.
// mac/build.sh runs it before xcodebuild.
import { build } from "esbuild";
import { copyFileSync, mkdirSync, rmSync } from "node:fs";

const out = "mac/Web";
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
await build({
  entryPoints: { editor: "src/web/editor-entry.ts", chat: "src/web/chat-entry.ts" },
  outdir: out,
  bundle: true,
  platform: "browser",
  format: "iife",
  target: "safari26",
  logLevel: "info",
});
// a module, since pdf.ts finds its worker through import.meta.url
await build({
  entryPoints: { pdf: "src/web/pdf-entry.ts" },
  outdir: out,
  bundle: true,
  platform: "browser",
  format: "esm",
  target: "safari26",
  logLevel: "info",
});
copyFileSync("src/web/pdf.html", `${out}/pdf.html`);
copyFileSync("node_modules/pdfjs-dist/build/pdf.worker.min.mjs", `${out}/pdf.worker.min.mjs`);
copyFileSync("src/web/editor.html", `${out}/editor.html`);
copyFileSync("src/web/chat.html", `${out}/chat.html`);
copyFileSync("src/renderer/app.css", `${out}/app.css`);
// the welcome title's face: app.css finds it at ./fonts/, the app registers it at launch
mkdirSync(`${out}/fonts`, { recursive: true });
copyFileSync("src/renderer/fonts/Rosarivo-Regular.ttf", `${out}/fonts/Rosarivo-Regular.ttf`);
