import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Keep the text comparison from the layout study. It does not parse CSS or TypeScript.
export function signatures(html, client) {
  const markup = html.replace(/<!--[\s\S]*?-->|<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, "");
  const styles = Array.from(markup.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi), m => m[1]).join("\n");
  const blocks = Array.from(styles.matchAll(/\{([^{}]+)\}/g),
    match => match[1].replace(/\s/g, "").replace(/;+$/, ""));
  const lines = client.split(/\r?\n/).map(line => line.replace(/\s/g, "")).filter(line => line.length >= 20);
  return { blocks: new Set(blocks), lines: new Set(lines) };
}

function read(dir) {
  return signatures(readFileSync(join(dir, "index.html"), "utf8"), readFileSync(join(dir, "client.ts"), "utf8"));
}

export function overlap(template, project) {
  return {
    sharedStyleBlocks: template.blocks.intersection(project.blocks).size,
    sharedClientLines: template.lines.intersection(project.lines).size,
  };
}

if (import.meta.main) {
  const starter = fileURLToPath(new URL("../../../templates/starter/responsive/", import.meta.url));
  console.log(JSON.stringify(overlap(read(process.argv[3] ?? starter), read(process.argv[2]))));
}
