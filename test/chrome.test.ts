import { resolve } from "node:path";
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromePath, launchChrome } from "./chrome.ts";

test("Chrome paths prefer CHROME_PATH, accept CHROME and preserve Playwright defaults", () => {
  assert.equal(chromePath({}), undefined);
  assert.equal(chromePath({ CHROME_PATH: "", CHROME: "" }), undefined);
  assert.equal(chromePath({ CHROME: "legacy" }), resolve("legacy"));
  assert.equal(chromePath({ CHROME_PATH: "with spaces" }), resolve("with spaces"));
  assert.equal(chromePath({ CHROME_PATH: "", CHROME: "legacy" }), resolve("legacy"));
  assert.equal(chromePath({ CHROME_PATH: "preferred", CHROME: "legacy" }), resolve("preferred"));
});

test("a missing Chrome reports the selected path and retains the launch error", async t => {
  const previous = process.env.CHROME_PATH;
  t.after(() => {
    if (previous === undefined) delete process.env.CHROME_PATH;
    else process.env.CHROME_PATH = previous;
  });
  process.env.CHROME_PATH = resolve("package.json", "missing-chrome");
  await assert.rejects(launchChrome(), error => {
    assert(error instanceof Error);
    assert.match(error.message, /missing-chrome.*CHROME_PATH/);
    assert(error.cause instanceof Error);
    return true;
  });
});
