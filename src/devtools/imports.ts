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

const origin = "http://localhost";

/** Resolve a specifier or an import map key as a browser does. A bare name stays as it is. */
function resolveName(name: string, base: string) {
  if (!/^\.{0,2}\//.test(name) && !URL.canParse(name)) return name;
  return URL.canParse(name, origin + base) ? new URL(name, origin + base).href : undefined;
}

/** Read the names in the inline import map. Return undefined for a page that this check cannot judge. */
function mappedNames(html: string) {
  const tags = [
    ...html.replace(/<!--[\s\S]*?-->/g, "").matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi),
  ];
  const maps = tags.filter(([, attributes = ""]) => /\btype\s*=\s*["']?importmap\b/i.test(attributes));
  const [tag] = maps;
  if (!tag) return [];
  try {
    const { imports = {}, scopes } = JSON.parse(tag[2] ?? "");
    if (maps.length > 1 || scopes || /\bsrc\s*=/i.test(tag[1] ?? "")) return undefined;
    return Object.keys(imports).map(key => resolveName(key, "/"));
  } catch {
    return undefined;
  }
}

/**
 * Name each static import of dist/client.js that the default page cannot load, with the change that fixes it.
 * `served` lists the script paths of the default hosts. The check trusts the target of a mapped name. It says
 * nothing about a file or an import map that it cannot read.
 */
export async function clientImportWarnings(served: readonly string[]) {
  const [code, html] = await Promise.all(
    ["dist/client.js", "index.html"].map(file => readFile(file, "utf8").catch(() => undefined)),
  );
  const mapped = html === undefined ? undefined : mappedNames(html);
  if (code === undefined || !mapped) return [];
  const list = (await listImports([code]))?.[0];
  if (!list || "error" in list) return [];
  const warnings: string[] = [];
  for (const name of new Set(list.imports)) {
    const target = resolveName(name, "/client.js");
    if (
      !target ||
      mapped.some(key => key && (key === target || (key.endsWith("/") && target.startsWith(key))))
    )
      continue;
    let fix: string;
    if (target === name && !URL.canParse(name)) {
      const path = `/${name.replace("/", "-")}.js`;
      fix =
        name.startsWith("simwren/") && served.includes(path)
          ? `Add "${name}": "${path}" to the import map in index.html.`
          : "The default page has no file for this module. Remove the import. For types, use import type.";
    } else {
      const path = target.startsWith(`${origin}/`) ? target.slice(origin.length) : undefined;
      // Another site or a declared asset can serve the module.
      if (!path || path.startsWith("/assets/") || served.includes(path)) continue;
      fix = "Move the code into client.ts. For types, use import type.";
    }
    warnings.push(`The page cannot load "${name}", which client.ts imports. ${fix}`);
  }
  return warnings;
}
