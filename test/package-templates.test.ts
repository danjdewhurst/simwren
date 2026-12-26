import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { copyPackage } from "./package-fixture.ts";
import { emitOnly, linkStarter, skipLibraries, tools } from "./starter-fixture.ts";

// Moves that lose each game.
const losses: Record<string, string[]> = {
  platformer: ["right", "right"],
  rpg: Array(5).fill("strike"),
  shooter: Array(14).fill("fire"),
  survival: Array(4).fill("chop"),
};
const genres = Object.keys(losses);

test("packaged templates compile, play and export", async t => {
  const directory = copyPackage(t);
  const run = (cwd: string, ...args: string[]) =>
    execFileSync(process.execPath, args, { cwd, encoding: "utf8", timeout: 30000 });
  const config = readFileSync("templates/starter/tsconfig.json", "utf8");
  const packed: typeof import("../src/cli/create.ts") = await import(
    pathToFileURL(join(directory, "node_modules/simwren/dist/src/cli/create.js")).href
  );
  for (const [i, genre] of genres.entries()) {
    // One launch shows that the installed command runs.
    if (i === 0) run(directory, "node_modules/.bin/simwren", "create", genre, "--template", genre);
    else {
      const options = new Map([["template", genre]]);
      const created = await packed.createCommand.run({ argument: join(directory, genre), options });
      assert(created.ok, genre);
    }
    assert.equal(readFileSync(join(directory, genre, "tsconfig.json"), "utf8"), config, genre);
    linkStarter(join(directory, genre));
  }
  // One program checks every template and the package declarations with the unchanged project options. The checkout
  // build has checked the default library with the same target and types.
  writeFileSync(
    join(directory, "tsconfig.json"),
    JSON.stringify({
      extends: "./platformer/tsconfig.json",
      compilerOptions: { rootDir: ".", outDir: "built" },
      include: genres.map(genre => `${genre}/*.ts`),
    }),
  );
  run(directory, join(tools[0] ?? "", "bin/tsc"), "--skipDefaultLibCheck");

  for (const genre of genres) {
    const load = (file: string) => import(pathToFileURL(join(directory, "built", genre, file)).href);
    const { default: project } = await load("simwren.js");
    const { summary } = project.playtest();
    assert.equal(summary.gameId, genre);
    assert.equal(summary.repeatable, true, genre);
    assert.equal(summary.report.result, "won", genre);
    const loss = losses[genre] ?? [];
    // The project lists every move, so fuzz reaches those that the solution leaves out.
    const { commands } = project.fuzz();
    for (const move of [...loss, "reset"]) assert(commands[move].accepted > 0, `${genre}: ${move}`);

    const { game } = await load("game.js");
    for (const invalid of [null, {}, ["reset"], "cheat", 42]) assert(!game.accepts(invalid));
    let state = game.initial();
    for (const move of loss) {
      assert(game.accepts(move));
      const previous = structuredClone(state);
      const next = game.step(state, [move]);
      assert.deepEqual(state, previous);
      assert.notEqual(state, next);
      state = next;
    }
    assert.equal(state.result, "lost", genre);
    assert.deepEqual(game.step(state, [null]), state);
    assert.deepEqual(game.step(state, ["reset"]), game.initial());

    const cwd = join(directory, genre);
    // One export compiles with the type checks of the project. The program above checked the other templates.
    if (genre === genres[0]) skipLibraries(cwd);
    else emitOnly(cwd);
    const html = join(cwd, "index.html");
    writeFileSync(html, readFileSync(html, "utf8").replace("</body>", "</BODY>"));
    run(cwd, "export.mjs");
    const standalone = readFileSync(join(cwd, "dist/play.html"), "utf8");
    assert.match(standalone, /data:text\/javascript;base64,/);
    assert.doesNotMatch(standalone, /\/client\.js|\/simwren-client\.js|\{\{/);
    assert.match(standalone, /MIT License/);
  }
});
