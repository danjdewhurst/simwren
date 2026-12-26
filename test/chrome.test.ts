import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { chosenParts, chromePath, launchChrome } from "./chrome.ts";

test("Chrome paths prefer CHROME_PATH, accept CHROME and preserve Playwright defaults", () => {
  assert.equal(chromePath({}), undefined);
  assert.equal(chromePath({ CHROME_PATH: "", CHROME: "" }), undefined);
  assert.equal(chromePath({ CHROME: "legacy" }), resolve("legacy"));
  assert.equal(chromePath({ CHROME_PATH: "with spaces" }), resolve("with spaces"));
  assert.equal(chromePath({ CHROME_PATH: "", CHROME: "legacy" }), resolve("legacy"));
  assert.equal(chromePath({ CHROME_PATH: "preferred", CHROME: "legacy" }), resolve("preferred"));
});

test("Chrome paths follow POSIX symlinks before parent segments", {
  skip: process.platform === "win32",
}, t => {
  const root = mkdtempSync(resolve(tmpdir(), "chrome-link-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const target = join(root, "target");
  const bin = join(target, "bin");
  mkdirSync(bin, { recursive: true });
  const link = join(root, "link");
  symlinkSync(bin, link);
  for (const path of [link, relative(process.cwd(), link)]) {
    const selected = chromePath({ CHROME_PATH: path + "/.." });
    assert(selected);
    assert.equal(realpathSync.native(selected), realpathSync.native(target));
  }
});

test("a missing Chrome reports the selected path and retains the launch error", async t => {
  const previous = process.env.CHROME_PATH;
  t.after(() => {
    if (previous === undefined) delete process.env.CHROME_PATH;
    else process.env.CHROME_PATH = previous;
  });
  process.env.CHROME_PATH = resolve("package.json", "missing-chrome");
  const cause = new Error("missing executable");
  const launch = t.mock.method(chromium, "launch", async () => {
    throw cause;
  });
  const args = ["--enable-unsafe-swiftshader"];
  await assert.rejects(launchChrome({ args }), error => {
    assert(error instanceof Error);
    assert.match(error.message, /missing-chrome.*CHROME_PATH/);
    assert.equal(error.cause, cause);
    return true;
  });
  assert.deepEqual(
    launch.mock.calls.map(call => call.arguments),
    [[{ args, executablePath: process.env.CHROME_PATH }]],
  );
});

test("a browser check refuses an unknown part before it starts Chrome", () => {
  const parts = ["solo", "duo", "still"];
  assert.deepEqual(chosenParts(parts, []), parts);
  assert.deepEqual(chosenParts(parts, ["still", "solo"]), ["solo", "still"]);
  assert.throws(() => chosenParts(parts, ["solo", "Duo"]), /Unknown part: Duo\. Choose solo, duo, still\./);
  for (const [name, part] of [
    ["harbour", "Solo"],
    ["lantern-leap", "sol"],
    ["example-rooms", "wildwood"],
    ["seats", "Memory"],
  ] as const) {
    const { status, stderr } = spawnSync(process.execPath, [`test/${name}-browser.ts`, part], {
      encoding: "utf8",
      // No check can pass without Chrome, so this test never opens a window.
      env: { ...process.env, CHROME_PATH: resolve("package.json", "missing-chrome") },
    });
    assert.equal(status, 1, name);
    assert(stderr.includes(`Unknown part: ${part}. Choose `), `${name}: ${stderr}`);
  }
});
