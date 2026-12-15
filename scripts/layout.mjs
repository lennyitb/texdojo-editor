// Writes docs/layout.json from src/shared/layout.ts: the menus, toolbar and bars with every
// command resolved, for the native macOS app. Usage: npm run layout
import { build } from "esbuild";
import { readFileSync, writeFileSync, existsSync } from "node:fs";

const root = new URL("..", import.meta.url).pathname;
const out = await build({ entryPoints: [`${root}src/shared/layout.ts`], bundle: true, write: false, format: "esm", platform: "node" });
const mod = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString("base64")}`);
const file = `${root}docs/layout.json`;
const next = mod.layoutJson();
if (existsSync(file) && readFileSync(file, "utf8") === next) console.log("docs/layout.json already up to date");
else {
  writeFileSync(file, next);
  console.log("docs/layout.json written");
}
