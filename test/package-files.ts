import { globSync, readFileSync, statSync } from "node:fs";
import { matchesGlob, sep } from "node:path";

/** Expand `files` in package.json into the files that npm packs. The package test compares them with a real archive. */
export function packageFiles(): string[] {
  const entries: string[] = JSON.parse(readFileSync("package.json", "utf8")).files;
  const excluded = entries.filter(entry => entry.startsWith("!")).map(entry => entry.slice(1));
  return entries
    .filter(entry => !entry.startsWith("!"))
    .flatMap(entry => (statSync(entry).isDirectory() ? globSync(entry + "/**/*") : entry))
    .map(file => file.split(sep).join("/"))
    .filter(file => !excluded.some(pattern => matchesGlob(file, pattern)) && statSync(file).isFile());
}
