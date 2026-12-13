// Rewrites the command table in docs/usage.md from src/shared/commands.ts. Usage: npm run keys
import { build } from "esbuild";
import { readFileSync, writeFileSync } from "node:fs";

const root = new URL("..", import.meta.url).pathname;
const out = await build({ entryPoints: [`${root}src/shared/commands.ts`], bundle: true, write: false, format: "esm", platform: "node" });
const mod = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString("base64")}`);
const readme = `${root}docs/usage.md`;
const s = readFileSync(readme, "utf8");
const next = s.replace(/<!-- keys:start -->[\s\S]*?<!-- keys:end -->/, `<!-- keys:start -->\n${mod.keyTable()}\n<!-- keys:end -->`);
if (next === s) console.log("Key table in docs/usage.md already up to date");
else {
  writeFileSync(readme, next);
  console.log("Key table in docs/usage.md rewritten");
}
