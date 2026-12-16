/** A class's texdojo.toml with this list of specimens, put under [class] when it has none yet. */
export function withSpecimens(toml: string, names: string[]): string {
  const line = `specimens = [${names.map((x) => JSON.stringify(x)).join(", ")}]`;
  if (/^specimens\s*=.*$/m.test(toml)) return toml.replace(/^specimens\s*=.*$/m, () => line);
  if (/^\[class\]\s*$/m.test(toml)) return toml.replace(/^\[class\]\s*$/m, () => `[class]\n${line}`);
  return `${toml.replace(/\n*$/, "\n")}\n[class]\n${line}\n`;
}
