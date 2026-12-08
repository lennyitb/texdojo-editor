// Rewrites the README's command table from src/shared/commands.ts. Usage: npm run keys
import { build } from "esbuild";
import { readFileSync, writeFileSync } from "node:fs";

const root = new URL("..", import.meta.url).pathname;
const out = await build({ entryPoints: [`${root}src/shared/commands.ts`], bundle: true, write: false, format: "esm", platform: "node" });
const mod = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString("base64")}`);
const readme = `${root}README.md`;
const s = readFileSync(readme, "utf8");
const next = s.replace(/<!-- keys:start -->[\s\S]*?<!-- keys:end -->/, `<!-- keys:start -->\n${mod.keyTable()}\n<!-- keys:end -->`);
if (next === s) console.log("README key table already up to date");
else {
  writeFileSync(readme, next);
  console.log("README key table rewritten");
}
