// Inline compiled ES modules so even a file: URL needs no server or package imports.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { mkdirSync, mkdtempSync, renameSync, rmSync, readFileSync, writeFileSync } from "node:fs";

const read = path => readFileSync(path, "utf8");
const moduleUrl = code => "data:text/javascript;base64," + Buffer.from(code).toString("base64");
mkdirSync("dist", { recursive: true });
const stage = mkdtempSync("dist/.export-");
try {
  const tsc = fileURLToPath(new URL("./bin/tsc", import.meta.resolve("typescript/package.json")));
  execFileSync(process.execPath, [tsc, "--outDir", stage], { stdio: "inherit" });
  const adapter = moduleUrl(`
    import { game } from "${moduleUrl(read(join(stage,"game.js")))}";
    export function connect(render) {
      let state = game.initial();
      let pending = null;
      render({ state });
      setInterval(() => {
        state = game.step(state, [pending]);
        pending = null;
        render({ state });
      }, game.tickMs);
      return { send(move) {
        if (move === null || (game.inputPolicy === "first" && pending !== null)) return;
        if (game.normalizeInput) {
          if (!game.accepts(move)) return;
          move = game.normalizeInput(move);
        }
        if (move !== null && game.accepts(move) && (!game.legal || game.legal(state, 0, move))) pending = move;
      } };
    }
  `);
  const html = read("index.html");
  for (const path of ["/simwren-client.js", "/client.js"]) {
    if (!html.includes(`"${path}"`)) throw new Error(`Restore the ${path} entry in index.html before export.`);
  }
  const output = html
    .replace('"/simwren-client.js"', JSON.stringify(adapter))
    .replace('"/client.js"', JSON.stringify(moduleUrl(read(join(stage,"client.js")))));
  const file = join(stage,"play.html");
  writeFileSync(file, output + "\n<!--\n" + read("SIMWREN-NOTICE") + "-->\n", {flag:"wx"});
  renameSync(file,"dist/play.html");
} finally {
  rmSync(stage, {recursive:true,force:true});
}
