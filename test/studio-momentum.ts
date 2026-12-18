import assert from "node:assert/strict";
import { once } from "node:events";
import { statSync } from "node:fs";
import { chromium } from "playwright-core";
import { createGame } from "../examples/studio/game.ts";
import { momentum } from "../examples/studio/momentum.ts";
import { createStudioHost } from "../examples/studio/serve.ts";

const frames = Array.from({ length: 240 }, (_, i) => [i < 8 ? { x: 1, z: 0 } : null, null]);
const game = createGame(momentum);
let state = game.initial();
const trace = frames.map(frame => {
  state = game.step(state, frame);
  return state;
});
function measure(rules: typeof game, inputs: typeof frames) {
  const run = () => {
    let current = rules.initial();
    for (const frame of inputs) current = rules.step(current, frame);
    return current;
  };
  for (let i = 0; i < 10; i++) run();
  const start = performance.now();
  for (let i = 0; i < 100; i++) run();
  return ((performance.now() - start) * 1000) / (100 * inputs.length);
}
const nodeUs = measure(game, frames);
// Existing server-only integration, different scene. Measure full replay state.
const { game: yard } = await import("../examples/lantern-yard/game.ts");
let reference = yard.initial();
for (let i = 0; i < 20; i++) reference = yard.step(reference, [null, null]);
const start = performance.now();
for (let i = 0; i < 240; i++) reference = yard.step(reference, [null, null]);
const rapier = {
  nodeUs: ((performance.now() - start) * 1000) / 240,
  finalBytes: Buffer.byteLength(JSON.stringify(reference)),
  moduleBytes: statSync(new URL(import.meta.resolve("@dimforge/rapier3d-deterministic-compat"))).size,
};
const { server, sockets } = createStudioHost(momentum);
const browser = await chromium.launch({ executablePath: process.env.CHROME });
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const page = await browser.newPage();
  await page.route("**/", route =>
    route.fulfill({ contentType: "text/html", body: "<title>Benchmark</title>" }),
  );
  await page.goto("http://127.0.0.1:" + address.port);
  const replay = await page.evaluate(
    async ({ momentum, frames }) => {
      const path = "/game.js";
      const { createGame } = (await import(path)) as typeof import("../examples/studio/game.ts");
      const game = createGame(momentum);
      let state = game.initial();
      return frames.map(frame => {
        state = game.step(state, frame);
        return state;
      });
    },
    { momentum, frames },
  );
  assert.deepEqual(replay, trace);
  const chromeUs = await page.evaluate(
    `import("/game.js").then(m=>(${measure.toString()})(m.createGame(${JSON.stringify(momentum)}),${JSON.stringify(frames)}))`,
  );
  console.log({
    rapier,
    chrome: browser.version(),
    node: process.version,
    nodeUs,
    chromeUs,
    peakBytes: Math.max(...trace.map(s => Buffer.byteLength(JSON.stringify(s)))),
  });
} finally {
  await browser.close();
  sockets.close();
  server.close();
}
