import assert from "node:assert/strict";

/** Every developer route of `simwren dev`, old and new, with the methods it serves. */
export const devRoutes = [
  "status",
  "events",
  "debugger",
  "seats",
  "devtools/overlay.js",
  "devtools/debugger.js",
  "devtools/model.js",
  "devtools/seats.js",
  "testing/trace.js",
  "overlay.js",
  "debugger.js",
  "trace",
  "live",
  "restart",
  "client-error",
  "tick?trace=0&n=0",
  "replay",
];

const request = (method: string): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  ...(method === "POST" ? { body: "{}" } : {}),
});

/** A page overlay stamp: the overlay path and the boot id with the build generation. */
export const overlayTag = (generation = 1) =>
  new RegExp(
    `<script type="module" src="/simwren-dev/devtools/overlay\\.js" data-simwren-boot="[0-9a-f-]{36}" data-simwren-generation="${generation}"></script>$`,
  );

/**
 * Assert that a host answers every developer route exactly like an unknown path, for GET and POST,
 * and that its page loads no overlay.
 */
export async function assertNoDevRoutes(base: string) {
  assert.doesNotMatch(await (await fetch(`${base}/`)).text(), /simwren-dev/);
  for (const method of ["GET", "POST"]) {
    const unknown = await fetch(`${base}/no-such-route`, request(method));
    const expected = {
      status: unknown.status,
      type: unknown.headers.get("content-type"),
      body: await unknown.text(),
    };
    assert(expected.status >= 400, `${method} /no-such-route ${expected.status}`);
    for (const path of devRoutes) {
      const response = await fetch(`${base}/simwren-dev/${path}`, request(method));
      const actual = {
        status: response.status,
        type: response.headers.get("content-type"),
        body: await response.text(),
      };
      assert.deepEqual(actual, expected, `${method} /simwren-dev/${path}`);
    }
  }
}
