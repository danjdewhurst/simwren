import assert from "node:assert/strict";
import test from "node:test";
import type { Page } from "playwright-core";
import { downloadFrom, serveStudio } from "./studio-browser/fixture.ts";

test("a Studio port conflict rejects without interrupting the first host", async t => {
  const host = await serveStudio();
  t.after(() => host.close());
  await assert.rejects(serveStudio(undefined, host.port), { code: "EADDRINUSE" });
  const response = await fetch(`http://127.0.0.1:${host.port}/project.json`);
  assert.equal(response.status, 200);
  await response.json();
});

test("a failed Studio click also handles a later download rejection", async () => {
  let close!: (error: Error) => void;
  const page = {
    waitForEvent: () =>
      new Promise((_, reject) => {
        close = reject;
      }),
    locator: () => ({
      async click() {
        throw new Error("click failed");
      },
    }),
  } as unknown as Page;
  await assert.rejects(downloadFrom(page, "#export"), /click failed/);
  close(new Error("context closed"));
  // An unhandled rejection would fail this test on the next turn.
  await new Promise(resolve => setImmediate(resolve));
});
