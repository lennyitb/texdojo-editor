// Puts a native release at the top of its channel in Sparkle's appcast. The feed keeps one
// release per channel: the newest full release and the newest test build.
//   node scripts/appcast.mjs <appcast.xml> <version> <build> <url> <signature attributes>
// The signature attributes are what Sparkle's sign_update prints. The file is made if missing.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const escape = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** `old` is the feed so far, or "". A version with a suffix (0.3.0-beta.1) is a test build. */
export function appcast(old, { version, build, url, signature, date }) {
  if (!/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(version)) throw new Error(`Not a version: ${version}`);
  if (!/^\d+$/.test(build)) throw new Error(`Not a build number: ${build}`);
  if (!/^sparkle:edSignature="[A-Za-z0-9+/=]+" length="\d+"$/.test(signature)) throw new Error("Not a signature from sign_update");
  const test = version.includes("-");
  const item = [
    "    <item>",
    `      <title>${version}</title>`,
    `      <pubDate>${date.toUTCString()}</pubDate>`,
    ...(test ? ["      <sparkle:channel>test</sparkle:channel>"] : []),
    `      <sparkle:version>${build}</sparkle:version>`,
    `      <sparkle:shortVersionString>${version}</sparkle:shortVersionString>`,
    "      <sparkle:minimumSystemVersion>26.0</sparkle:minimumSystemVersion>",
    `      <enclosure url="${escape(url)}" type="application/octet-stream" ${signature}/>`,
    "    </item>",
  ].join("\n");
  const kept = (old.match(/ {4}<item>[\s\S]*?<\/item>/g) ?? []).filter((i) => i.includes("<sparkle:channel>test<") !== test);
  return `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0" xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle">
  <channel>
    <title>TeX dojo native</title>
${[item, ...kept].join("\n")}
  </channel>
</rss>
`;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [file, version, build, url, signature] = process.argv.slice(2);
  if (!signature) throw new Error("Usage: node scripts/appcast.mjs <appcast.xml> <version> <build> <url> <signature attributes>");
  writeFileSync(file, appcast(existsSync(file) ? readFileSync(file, "utf8") : "", { version, build, url, signature: signature.trim(), date: new Date() }));
}
