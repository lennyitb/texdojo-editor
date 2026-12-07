// Bundles the Electron main process, the preload bridge and the renderer into dist/.
import { build, context } from "esbuild";
import { copyFileSync, mkdirSync } from "node:fs";

const watch = process.argv.includes("--watch");
mkdirSync("dist/renderer", { recursive: true });

const common = { bundle: true, sourcemap: true, logLevel: "info", target: "es2022" };
const configs = [
  { ...common, entryPoints: ["src/main/main.ts"], outfile: "dist/main.cjs", platform: "node", format: "cjs", external: ["electron"] },
  { ...common, entryPoints: ["src/main/preload.ts"], outfile: "dist/preload.cjs", platform: "node", format: "cjs", external: ["electron"] },
  { ...common, entryPoints: ["src/renderer/app.ts"], outfile: "dist/renderer/app.js", platform: "browser", format: "esm" },
];

copyFileSync("src/renderer/index.html", "dist/renderer/index.html");
copyFileSync("src/renderer/app.css", "dist/renderer/app.css");
mkdirSync("dist/renderer/fonts", { recursive: true });
copyFileSync("src/renderer/fonts/Rosarivo-Regular.ttf", "dist/renderer/fonts/Rosarivo-Regular.ttf");
copyFileSync("node_modules/pdfjs-dist/build/pdf.worker.min.mjs", "dist/renderer/pdf.worker.min.mjs");

if (watch) {
  for (const c of configs) await (await context(c)).watch();
} else {
  await Promise.all(configs.map((c) => build(c)));
}
