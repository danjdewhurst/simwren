// Inline compiled ES modules so even a file: URL needs no server or package imports.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join, posix } from "node:path";
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, readFileSync, writeFileSync } from "node:fs";

const read = path => readFileSync(path, "utf8");
/** An error that the author can correct. Its message is enough, so the command prints no stack. */
class Refusal extends Error {}
const moduleUrl = code => "data:text/javascript;base64," + Buffer.from(code).toString("base64");

// These entries talk to a server or read its files. The exported file has neither.
const live = ["simwren/client", "simwren/assets", "simwren/rooms", "simwren/voice"];
// Node's own parser lists the static imports. It does not run the module.
const parse = `
  import { readFileSync } from "node:fs";
  import { SourceTextModule } from "node:vm";
  console.log(JSON.stringify(JSON.parse(readFileSync(0, "utf8")).map(code => {
    try {
      const module = new SourceTextModule(code);
      return module.moduleRequests?.map(r => r.specifier) ?? module.dependencySpecifiers;
    } catch (error) {
      if (error instanceof SyntaxError) return null;
      throw error;
    }
  })));
`;
/** List the static imports of each source, or null for a source with a syntax error. */
function staticImports(sources) {
  const flags = ["--experimental-vm-modules", "--disable-warning=ExperimentalWarning", "--input-type=module"];
  // A preload from the caller could write to stdout, which carries the result.
  const options = { encoding: "utf8", input: JSON.stringify(sources), env: { ...process.env, NODE_OPTIONS: "" }, maxBuffer: 2 ** 26 };
  return JSON.parse(execFileSync(process.execPath, [...flags, "--eval", parse], options));
}
function importsOf(path) {
  const code = read(path);
  // The parser omits import(). The lookahead skips comments before the name, but it does not hide a later import().
  const found = [...code.matchAll(/(?<![.\w$])import\s*\((?=(?:\s|\/\/.*|\/\*[^]*?\*\/)*(.*))/g)];
  // An @ after the word breaks a real import(), but not the same text in a comment or a string.
  const broken = found.map(({ index }) => code.slice(0, index + 6) + "@" + code.slice(index + 6));
  const [names, ...lists] = staticImports([code, ...broken]);
  if (!names) throw new Error(`Node.js cannot parse ${path}.`);
  found.forEach(([, rest], i) => {
    // Accept only a fixed name.
    if (!lists[i]) names.push(/^(["'`])([^"'`$\\]+)\1\s*[,)]/.exec(rest)?.[2] ?? `import(${rest}`);
  });
  return names;
}
/** Give each static import in `names` its new name. Other text can look like an import, so the parser decides. */
function rename(code, names) {
  const found = [...code.matchAll(/(\b(?:from|import)\s*)(["'])(\.\.?\/[^"'\n]*)\2/g)].filter(([, , , name]) => names.has(name));
  const put = ({ 0: all, 1: start, index }, name) => code.slice(0, index) + start + JSON.stringify(name) + code.slice(index + all.length);
  const mark = "play:marked";
  // A real import gives the mark to the parser. Text in a string or a comment does not.
  const lists = staticImports(found.map(match => put(match, mark)));
  // Start at the end, so each earlier index stays correct.
  for (const match of found.filter((_, i) => lists[i]?.includes(mark)).reverse()) code = put(match, names.get(match[3]));
  return code;
}
// A data: URL has no folder, so each game module gets a fixed name in the import map.
const nameOf = file => new URL(file, "play:/").href;
/**
 * Return a data: URL for the client and for each module that the game reaches, except the replaced connection. Follow the same
 * relative imports as `simwren dev`: plain paths to compiled modules, but not simwren.ts.
 */
function embed(stage) {
  const modules = {};
  const seen = new Set();
  const imported = new Set();
  function add(file, rules) {
    if (seen.has(file)) return;
    seen.add(file);
    const path = join(stage, file);
    const local = new Map();
    for (const name of importsOf(path)) {
      const stop = reason => {
        throw new Refusal(`Cannot export the import "${name}" in ${file.replace(/js$/, "ts")}. ${reason}`);
      };
      if (/^\.\.?\//.test(name)) {
        const target = posix.join(posix.dirname(file), name);
        if (target === "simwren.js") stop("Move the shared code into another module. Use import type for types.");
        if (/[%?#\\\t\r\n]/.test(name) || !/\.m?js$/.test(name) || target.startsWith("../") || !existsSync(join(stage, target))) {
          stop("The file can hold only TypeScript modules inside the game directory.");
        }
        local.set(name, nameOf(target));
        imported.add(target);
        add(target, rules);
        continue;
      }
      if (name === "simwren/client" && !rules) continue;
      if (Object.hasOwn(modules, name) && !live.includes(name)) continue;
      if (!/^simwren(\/|$)/.test(name)) {
        stop("Only simwren modules and your own modules can go in the file. Use import type for types.");
      }
      if (live.includes(name)) stop("This module needs a server.");
      let sdk;
      try {
        sdk = fileURLToPath(import.meta.resolve(name));
      } catch {
        stop("The installed SDK has no such module.");
      }
      if (!sdk.endsWith(".js")) stop("This is not a JavaScript module.");
      if (importsOf(sdk).length) stop("This module loads other modules, so the file cannot hold it.");
      modules[name] = moduleUrl(read(sdk));
    }
    if (local.size) {
      writeFileSync(path, rename(read(path), local));
      const left = importsOf(path).find(name => local.has(name));
      if (left) throw new Refusal(`Cannot export the import "${left}" in ${file.replace(/js$/, "ts")}. Write it as a plain import statement.`);
    }
    // Equal data: URLs share one module, so the name keeps two files with the same code apart.
    modules[nameOf(file)] = moduleUrl(`${read(path)}\n//# sourceURL=${nameOf(file)}\n`);
  }
  // The rules go first, because they cannot use the connection.
  add("game.js", true);
  add("client.js", false);
  const start = nameOf("client.js");
  const client = modules[start];
  // The page starts this module by its data: URL. Name it too only if another module imports it.
  if (!imported.has("client.js")) delete modules[start];
  return { client, modules, files: [...seen].sort() };
}

mkdirSync("dist", { recursive: true });
const stage = mkdtempSync("dist/.export-");
try {
  const tsc = fileURLToPath(new URL("./bin/tsc", import.meta.resolve("typescript/package.json")));
  try {
    execFileSync(process.execPath, [tsc, "--outDir", stage], { stdio: "inherit" });
  } catch (error) {
    // Without an exit status, the compiler did not run to its end.
    if (!error.status) throw error;
    throw new Refusal("TypeScript compilation failed. Correct the errors above, then export again.");
  }
  const { client, modules, files } = embed(stage);
  const adapter = moduleUrl(`
    import { game } from "${nameOf("game.js")}";
    export function connect(render) {
      let state = game.initial();
      let pending = null;
      let tick = 0;
      let sent = 0;
      // A host sends JSON, so the client never shares an object with the rules.
      const copy = value => JSON.parse(JSON.stringify(value));
      const show = () => {
        const view = game.view ? game.view(state, 0) : state;
        render(copy({ slot: 0, connected: [true], state: view, tick, ack: sent }));
      };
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
        queue(copy(move));
        return ++sent;
      } };
    }
  `);
  const html = read("index.html");
  const tag = /(<script\b[^>]*\btype=["']?importmap\b[^>]*>)([^]*?)(<\/script>)/i;
  const map = JSON.parse(html.match(tag)?.[2] ?? "{}");
  if (map.imports?.["simwren/client"] !== "/simwren-client.js" || !html.includes('"/client.js"')) {
    throw new Refusal("Restore the /simwren-client.js and /client.js entries in index.html before export.");
  }
  // The file has no server, so drop each URL that starts at its root.
  const kept = Object.entries(map.imports).filter(([, url]) => !url.startsWith("/"));
  map.imports = { ...Object.fromEntries(kept), "simwren/client": adapter, ...modules };
  const output = html
    // An escaped < cannot end the script element.
    .replace(tag, (_, open, _map, close) => open + JSON.stringify(map).replaceAll("<", "\\u003c") + close)
    .replace('"/client.js"', () => JSON.stringify(client));
  const file = join(stage,"play.html");
  writeFileSync(file, output + "\n<!--\n" + read("SIMWREN-NOTICE") + "-->\n", {flag:"wx"});
  renameSync(file,"dist/play.html");
  console.error(`The file holds these game modules, so every player can read them: ${files.join(", ")}.`);
} catch (error) {
  if (!(error instanceof Refusal)) throw error;
  console.error(`Error: ${error.message}`);
  process.exitCode = 1;
} finally {
  rmSync(stage, {recursive:true,force:true});
}
