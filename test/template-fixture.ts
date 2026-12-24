import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { linkSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { npm } from "./guide-npm.ts";
import { installPackage } from "./package-fixture.ts";

export function testTemplates(losses: Record<string, string[]>) {
  test(`installed templates compile, play and export: ${Object.keys(losses).join(", ")}`, t => {
    const { directory } = installPackage(t);
    const bin = join(directory, "node_modules/.bin/simwren");
    for (const [genre, loss] of Object.entries(losses)) {
      const cwd = join(directory, genre);
      execFileSync(bin, ["create", cwd, "--template", genre], { cwd: directory });
      npm(
        cwd,
        "install",
        "--no-save",
        resolve("node_modules/typescript"),
        resolve("node_modules/@types/node"),
      );
      const options = { cwd, encoding: "utf8", timeout: 30000 } as const;
      const check = JSON.parse(execFileSync(bin, ["check", "--json"], options));
      assert.equal(check.repeatable, true);
      assert.equal(check.report.result, "won");
      assert.deepEqual(JSON.parse(execFileSync(bin, ["playtest", "--json"], options)), check);
      // The project lists every move, so fuzz reaches those that the solution leaves out.
      const { commands } = JSON.parse(execFileSync(bin, ["fuzz", "--json"], options));
      for (const move of [...loss, "reset"]) assert(commands[move].accepted > 0, `${genre}: ${move}`);
      const target = join(cwd, "dist/play.html");
      const original = join(cwd, "previous.html");
      writeFileSync(original, "previous");
      linkSync(original, target);
      const html = join(cwd, "index.html");
      writeFileSync(html, readFileSync(html, "utf8").replace("</body>", "</BODY>"));
      execFileSync(process.execPath, ["export.mjs"], options);
      assert.equal(readFileSync(original, "utf8"), "previous");
      if (genre === "platformer") {
        const saved = readFileSync(target);
        renameSync(join(cwd, "client.ts"), join(cwd, "scene.ts"));
        assert.notEqual(spawnSync(process.execPath, ["export.mjs"], options).status, 0);
        assert.deepEqual(readFileSync(target), saved);
      }
      const standalone = readFileSync(join(cwd, "dist/play.html"), "utf8");
      assert.match(standalone, /data:text\/javascript;base64,/);
      assert.doesNotMatch(standalone, /\/client\.js|\/simwren-client\.js|\{\{/);
      assert.match(standalone, /MIT License/);
      execFileSync(
        process.execPath,
        [
          "--input-type=module",
          "--eval",
          `
      import assert from "node:assert/strict";
      import {game} from "./dist/game.js";
      for (const invalid of [null,{},["reset"],"cheat",42]) assert(!game.accepts(invalid));
      let state=game.initial();
      for (const move of ${JSON.stringify(loss)}) {
        assert(game.accepts(move));
        const previous=structuredClone(state);
        const next=game.step(state,[move]);
        assert.deepEqual(state,previous);
        assert.notEqual(state,next);
        state=next;
      }
      assert.equal(state.result,"lost");
      assert.deepEqual(game.step(state,[null]),state);
      assert.deepEqual(game.step(state,["reset"]),game.initial());
    `,
        ],
        options,
      );
    }
  });
}
