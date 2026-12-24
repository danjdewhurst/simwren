import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { puzzle } from "../examples/studio/two-switch.ts";

test("platform packages validate projects and start independently of the checkout", t => {
  const dir = mkdtempSync(join(tmpdir(), "studio-platform-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const project = join(dir, "project.json");
  const out = join(dir, "out");
  function build(target: string) {
    return spawnSync(process.execPath, ["dist/examples/studio/platform/build.js", project, out, target], {
      encoding: "utf8",
      env: {},
    });
  }
  writeFileSync(project, JSON.stringify({ ...puzzle, assets: [] }));
  const invalid = build("linux");
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /Unknown asset at .*objects\[0\]/);
  writeFileSync(project, JSON.stringify(puzzle));
  assert.match(build("android").stderr, /Set ANDROID_BUILD_TOOLS/);
  const result = build("linux");
  assert.equal(result.status, 0, result.stderr);
  assert.notEqual(build("linux").status, 0);
  const tar = join(out, "linux.tar.gz");
  const extraction = spawnSync("tar", ["-xzf", tar, "-C", dir], { encoding: "utf8" });
  assert.equal(extraction.status, 0, extraction.stderr);
  const launcher = spawnSync(process.execPath, ["launcher.mjs"], {
    cwd: join(dir, "game"),
    env: { CHROME_PATH: join(dir, "missing"), PORT: "3185" },
    encoding: "utf8",
    timeout: 10000,
  });
  // The packaged game starts before the launcher looks for Chrome.
  assert.match(launcher.stdout, /Game ready on port 3185/);
  assert.equal(launcher.status, 1);
  assert.match(launcher.stderr, /Cannot launch game/);
  const level = JSON.parse(readFileSync(join(dir, "game/level.json"), "utf8"));
  assert.equal(level.name, puzzle.name);
});
