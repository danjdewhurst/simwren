// Inline compiled ES modules so even a file: URL needs no server or package imports.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { mkdirSync, mkdtempSync, renameSync, rmSync, readFileSync, writeFileSync } from "node:fs";

const read = path => readFileSync(path, "utf8");
const moduleUrl = code => "data:text/javascript;base64," + Buffer.from(code).toString("base64");

// These entries talk to a server or read its files. The exported file has neither.
const live = ["simwren/client", "simwren/assets", "simwren/rooms", "simwren/voice"];
// Node's own parser lists the static imports. It does not run the module.
const parse = `
  import { readFileSync } from "node:fs";
  import { SourceTextModule } from "node:vm";
  const module = new SourceTextModule(readFileSync(process.argv[1], "utf8"));
  console.log(JSON.stringify(module.moduleRequests?.map(r => r.specifier) ?? module.dependencySpecifiers));
`;
function importsOf(path) {
  const flags = ["--experimental-vm-modules", "--disable-warning=ExperimentalWarning", "--input-type=module"];
  // A preload from the caller could write to stdout, which carries the result.
  const options = { encoding: "utf8", env: { ...process.env, NODE_OPTIONS: "" } };
  const names = JSON.parse(execFileSync(process.execPath, [...flags, "--eval", parse, path], options));
  // The parser omits import(). Ignore whole-line comments and accept only a fixed name.
  const code = read(path).replace(/^\s*\/\/.*$/gm, "");
  // The lookahead finds each import() on a line.
  for (const [, rest] of code.matchAll(/(?<![.\w$])import\s*\(\s*(?=([^\n]*))/g)) {
    names.push(/^(["'`])([^"'`$\\]+)\1\s*[,)]/.exec(rest)?.[2] ?? `import(${rest}`);
  }
  return names;
}
/** Return a data: URL for each SDK module that the game imports, except the replaced connection. */
function embed(stage) {
  const modules = {};
  for (const file of ["game", "client"]) {
    for (const name of importsOf(join(stage, file + ".js"))) {
      if (Object.hasOwn(modules, name) || (file === "client" && name === "simwren/client")) continue;
      const stop = reason => {
        throw new Error(`Cannot export the import "${name}" in ${file}.ts. ${reason}`);
      };
      if (!/^simwren(\/|$)/.test(name)) {
        stop("Only simwren modules can go in the file. Move the code into this file. Use import type for types.");
      }
      if (live.includes(name)) stop("This module needs a server.");
      let path;
      try {
        path = fileURLToPath(import.meta.resolve(name));
      } catch {
        stop("The installed SDK has no such module.");
      }
      if (!path.endsWith(".js")) stop("This is not a JavaScript module.");
      if (importsOf(path).length) stop("This module loads other modules, so the file cannot hold it.");
      modules[name] = moduleUrl(read(path));
    }
  }
  return modules;
}

mkdirSync("dist", { recursive: true });
const stage = mkdtempSync("dist/.export-");
try {
  const tsc = fileURLToPath(new URL("./bin/tsc", import.meta.resolve("typescript/package.json")));
  execFileSync(process.execPath, [tsc, "--outDir", stage], { stdio: "inherit" });
  const modules = embed(stage);
  const adapter = moduleUrl(`
    import { game } from "${moduleUrl(read(join(stage,"game.js")))}";
    export function connect(render) {
      let state = game.initial();
      let pending = null;
      let tick = 0;
      let sent = 0;
      const show = () => render({ slot: 0, connected: [true], state, tick, ack: sent });
      show();
      setInterval(() => {
        state = game.step(state, [pending]);
        pending = null;
        tick++;
        show();
      }, game.tickMs);
      function queue(move) {
        if (move === null || (game.inputPolicy === "first" && pending !== null)) return;
        if (game.normalizeInput) {
          if (!game.accepts(move)) return;
          move = game.normalizeInput(move);
        }
        if (move !== null && game.accepts(move) && (!game.legal || game.legal(state, 0, move))) pending = move;
      }
      return { send(move) {
        queue(move);
        return ++sent;
      } };
    }
  `);
  const html = read("index.html");
  const tag = /(<script\b[^>]*\btype=["']?importmap\b[^>]*>)([^]*?)(<\/script>)/i;
  const map = JSON.parse(html.match(tag)?.[2] ?? "{}");
  if (map.imports?.["simwren/client"] !== "/simwren-client.js" || !html.includes('"/client.js"')) {
    throw new Error("Restore the /simwren-client.js and /client.js entries in index.html before export.");
  }
  // The file has no server, so drop each URL that starts at its root.
  const kept = Object.entries(map.imports).filter(([, url]) => !url.startsWith("/"));
  map.imports = { ...Object.fromEntries(kept), "simwren/client": adapter, ...modules };
  const output = html
    // An escaped < cannot end the script element.
    .replace(tag, (_, open, _map, close) => open + JSON.stringify(map).replaceAll("<", "\\u003c") + close)
    .replace('"/client.js"', () => JSON.stringify(moduleUrl(read(join(stage,"client.js")))));
  const file = join(stage,"play.html");
  writeFileSync(file, output + "\n<!--\n" + read("SIMWREN-NOTICE") + "-->\n", {flag:"wx"});
  renameSync(file,"dist/play.html");
} finally {
  rmSync(stage, {recursive:true,force:true});
}
