// Inline compiled ES modules so even a file: URL needs no server or package imports.
import { readFileSync, writeFileSync } from "node:fs";

const read = path => readFileSync(path, "utf8");
const moduleUrl = code => "data:text/javascript;base64," + Buffer.from(code).toString("base64");
const adapter = moduleUrl(`
  import { game } from "${moduleUrl(read("dist/game.js"))}";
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
      if (game.accepts(move) && (!game.legal || game.legal(state, 0, move))) pending = move;
    } };
  }
`);
const html = read("index.html");
for (const path of ["/simwren-client.js", "/client.js"]) {
  if (!html.includes(`"${path}"`)) throw new Error(`Restore the ${path} entry in index.html before export.`);
}
writeFileSync("dist/play.html", html
  .replace('"/simwren-client.js"', JSON.stringify(adapter))
  .replace('"/client.js"', JSON.stringify(moduleUrl(read("dist/client.js"))))
  .replace("</body>", () => `<!--\n${read("SIMWREN-NOTICE")}-->\n</body>`));
