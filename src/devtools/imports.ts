import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";

// V8 parses each module and lists its static imports. Nothing links or runs the module.
const importLister = `
import { text } from "node:stream/consumers";
import { SourceTextModule } from "node:vm";
const list = source => {
  try {
    const module = new SourceTextModule(source);
    // Early Node 24 releases have only dependencySpecifiers.
    return { imports: module.moduleRequests?.map(request => request.specifier) ?? module.dependencySpecifiers };
  } catch (error) {
    if (error instanceof SyntaxError) return { error: error.message };
    throw error;
  }
};
console.log(JSON.stringify(JSON.parse(await text(process.stdin)).map(list)));
`;

type ImportList = { imports: string[] } | { error: string };

/** List the static imports of each source in a child process, because the module API of node:vm needs a flag. */
export function listImports(sources: string[]) {
  return new Promise<ImportList[] | undefined>(done => {
    const child = execFile(
      process.execPath,
      ["--experimental-vm-modules", "--no-warnings", "--input-type=module", "-e", importLister],
      {
        // A preload from the caller could write to stdout, which carries the result.
        env: { ...process.env, NODE_OPTIONS: "" },
        timeout: 15_000,
        killSignal: "SIGKILL",
        maxBuffer: 16 * 1024 * 1024,
      },
      (error, stdout) => {
        try {
          done(error ? undefined : JSON.parse(stdout));
        } catch {
          done(undefined);
        }
      },
    );
    // A child that stops early closes its input. The callback reports that failure.
    child.stdin?.on("error", () => {}).end(JSON.stringify(sources));
  });
}

/** Read the names in an inline import map. Return undefined for a map that this check cannot judge. */
function mappedNames(html: string) {
  const [, attributes = "", text = ""] =
    /<script\b([^>]*\btype\s*=\s*["']?importmap\b[^>]*)>([\s\S]*?)<\/script>/i.exec(
      html.replace(/<!--[\s\S]*?-->/g, ""),
    ) ?? [];
  if (!attributes) return [];
  try {
    const { imports = {}, scopes } = JSON.parse(text);
    return scopes || /\bsrc\s*=/i.test(attributes) ? undefined : Object.keys(imports);
  } catch {
    return undefined;
  }
}

/**
 * Name each static import of dist/client.js that the page cannot load, with the change that fixes it. `served`
 * lists the URL paths of the default host. The check says nothing about a file that it cannot read or parse.
 */
export async function clientImportWarnings(served: readonly string[]) {
  const [code, html] = await Promise.all(
    ["dist/client.js", "index.html"].map(file => readFile(file, "utf8").catch(() => undefined)),
  );
  if (code === undefined || html === undefined) return [];
  const list = (await listImports([code]))?.[0];
  if (!list || "error" in list) return [];
  const names = mappedNames(html);
  const warnings: string[] = [];
  for (const name of new Set(list.imports)) {
    const mapped = names?.some(key => name === key || (key.endsWith("/") && name.startsWith(key)));
    if (mapped) continue;
    let fix: string;
    if (/^\.{0,2}\//.test(name)) {
      if (served.includes(new URL(name, "http://localhost/client.js").pathname)) continue;
      fix = "Move the code into client.ts. For types, use import type.";
    } else {
      // A URL loads without a map. An unreadable map can still hold the name.
      if (!names || URL.canParse(name)) continue;
      const path = `/${name.replace("/", "-")}.js`;
      fix =
        name.startsWith("simwren/") && served.includes(path)
          ? `Add "${name}": "${path}" to the import map in index.html.`
          : "The default page has no file for this module. Remove the import. For types, use import type.";
    }
    warnings.push(`The page cannot load "${name}", which client.ts imports. ${fix}`);
  }
  return warnings;
}
