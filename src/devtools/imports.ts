import { execFile } from "node:child_process";
import { open, readFile, realpath } from "node:fs/promises";
import { isBuiltin } from "node:module";
import { join, posix, resolve } from "node:path";
import { noFollow } from "../server/assets.ts";
import type { ClientModules } from "../server/client-files.ts";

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

/** The lists of the last walk by source. Most rebuilds change no client module, so they need no child process. */
let known = new Map<string, ImportList>();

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

/** Read a file in dist without following a link. Return undefined for a link at any level or anything but a file. */
export async function readModule(file: string) {
  const path = join(await realpath("."), "dist", file);
  if ((await realpath(path).catch(() => "")) !== path) return undefined;
  const handle = await open(path, noFollow).catch(() => undefined);
  try {
    return (await handle?.stat())?.isFile() ? await handle?.readFile() : undefined;
  } finally {
    await handle?.close();
  }
}

export interface ClientImports {
  modules: ClientModules;
  /** Each static import that the default page cannot load, with the change that fixes it. */
  warnings: string[];
}

/** The public SDK entries that load Node built-ins or ws. A test compares this list with the package. */
export const serverEntries = ["balance", "project", "server", "spectators"].map(name => `simwren/${name}`);
const serverOnly = (name: string) => isBuiltin(name) || name === "ws" || serverEntries.includes(name);

/** The warning for a check that cannot run. */
export const unchecked = "Cannot check the imports of client.ts, so the page can miss game modules.";

/** The TypeScript source of a compiled module, for messages. */
const sourceOf = (file: string) => file.replace(/js$/, "ts");

/**
 * Follow the static relative imports of dist/client.js and read each game module that the page needs. `emitted`
 * lists the files that this compile wrote, and `served` lists the script paths of the default hosts, which win.
 * The walk refuses simwren.ts, a module with a server import, a link and any path outside dist. It ignores import().
 *
 * The check trusts the target of a mapped name. Without a readable import map it warns only about game modules.
 */
export async function clientImports(
  emitted: readonly string[],
  served: readonly string[],
): Promise<ClientImports> {
  const [client, html] = await Promise.all(
    ["dist/client.js", "index.html"].map(file => readFile(file).catch(() => undefined)),
  );
  const modules = new Map<string, Uint8Array>();
  // An empty client imports nothing.
  if (!client?.length) return { modules, warnings: [] };
  const mapped = html && mappedNames(html.toString("utf8"));
  const compiled = new Set(emitted.map(file => resolve(file)));
  const warnings = new Set<string>();
  const seen = new Set(["client.js"]);

  /** Explain why the page cannot have the module at this path in dist. Return undefined for a module to read. */
  function refusal(name: string, file: string, path: string) {
    if (/[%?#\\\t\r\n]/.test(name) || !/\.m?js$/.test(name))
      return "The host serves only plain paths to the .ts and .mts modules of the game.";
    if (file.startsWith("../")) return "Move the module into the game directory. For types, use import type.";
    if (file === "simwren.js")
      return "The host never serves simwren.ts. Move the shared code into another module. For types, use import type.";
    if (!compiled.has(resolve("dist", file)))
      return `This build did not emit dist/${file}. Write the module in TypeScript and include it in tsconfig.json.`;
    if (served.includes(path) || path.startsWith("/simwren-dev/"))
      return `The host uses ${path} for its own file. Rename the module.`;
    return undefined;
  }

  const before = known;
  const listed = new Map<string, ImportList>();
  known = listed;
  /** List the imports of each source. Only a source that the last walk did not read starts a process. */
  async function importsOf(sources: string[]) {
    const added = sources.filter(source => !before.has(source));
    const lists = added.length ? await listImports(added) : [];
    if (!lists) return undefined;
    return sources.map(source => {
      const list = before.get(source) ?? lists[added.indexOf(source)];
      if (list) listed.set(source, list);
      return list;
    });
  }

  // Each round reads the files that the previous round found, with the warning to give if one is unsuitable.
  let found = [{ file: "client.js", bytes: client, warn: (_fix: string) => {} }];
  while (found.length) {
    const lists = await importsOf(found.map(({ bytes }) => bytes.toString("utf8")));
    if (!lists) {
      warnings.add(unchecked);
      break;
    }
    const next: typeof found = [];
    for (const [index, { file: from, bytes, warn }] of found.entries()) {
      const list = lists[index];
      if (!list || "error" in list) {
        warn('Node.js cannot parse the module. Set "target" to "ES2023" in tsconfig.json.');
        continue;
      }
      const names = new Set(list.imports);
      if (from !== "client.js") {
        const server = list.imports.find(serverOnly);
        if (server) {
          warn(
            `The module imports "${server}", which only the server has, so the host does not serve it. Move the shared code into a module without that import. For types, use import type.`,
          );
          continue;
        }
        modules.set(from, bytes);
      }
      for (const name of names) {
        const target = resolveName(name, new URL(`./${from}`, `${origin}/`).pathname);
        if (
          !target ||
          mapped?.some(key => key && (key === target || (key.endsWith("/") && target.startsWith(key))))
        )
          continue;
        const relative = /^\.\.?\//.test(name);
        const report = (fix: string) => {
          // Without a readable import map, only the refusal of a game module is certain.
          if (mapped || relative)
            warnings.add(`The page cannot load "${name}", which ${sourceOf(from)} imports. ${fix}`);
        };
        // A node: name is a valid URL, but only the server has the module.
        if (target === name && (serverOnly(name) || !URL.canParse(name))) {
          const path = `/${name.replace("/", "-")}.js`;
          report(
            name.startsWith("simwren/") && served.includes(path)
              ? `Add "${name}": "${path}" to the import map in index.html.`
              : from === "client.js"
                ? "The default page has no file for this module. Remove the import. For types, use import type."
                : "The default page has no file for this module. Move the code that the page needs into a module without this import.",
          );
          continue;
        }
        const path = target.startsWith(`${origin}/`) ? target.slice(origin.length) : undefined;
        // Another site can serve the module.
        if (!path) continue;
        const file = relative ? posix.join(posix.dirname(from), name) : "";
        if (seen.has(file)) continue;
        // The host or a declared asset can serve a path that this build did not write.
        if (!compiled.has(resolve("dist", file)) && (path.startsWith("/assets/") || served.includes(path)))
          continue;
        const fix = relative
          ? refusal(name, file, path)
          : "Import a game module by a relative path, such as ./game.ts. For types, use import type.";
        if (fix) {
          report(fix);
          continue;
        }
        seen.add(file);
        const body = await readModule(file);
        if (body) next.push({ file, bytes: body, warn: report });
        else report(`dist/${file} is not a regular file inside dist. Replace a symbolic link with the file.`);
      }
    }
    found = next;
  }
  return { modules, warnings: [...warnings] };
}
