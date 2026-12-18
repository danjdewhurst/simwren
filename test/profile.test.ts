import assert from "node:assert/strict";
import test from "node:test";
import { capture, limit, tickTimer } from "../examples/studio/profile.ts";
import { graphics } from "../examples/studio/timeline.ts";
import { hostedPlayerGame } from "../examples/studio/player-game.ts";
import { sample } from "../examples/studio/sample.ts";
import { parseProject } from "../src/project3d.ts";

test("step includes physics but physics excludes dispatch", () => {
  let time = 0;
  const clock = tickTimer(() => time);
  const { timing } = clock.measure(() => {
    time += 10;
    clock.physics(true);
    time += 3;
    clock.physics(false);
    time += 15;
    clock.physics(true);
    time += 2;
    clock.physics(false);
  });
  assert.deepEqual(timing, { stepMs: 30, physicsMs: 5 });
});
test("capture retains only bounded numeric counters, with unavailable GPU and memory", () => {
  const log = capture(true);
  for (let i = 0; i < limit; i++) log.finish(i);
  const state = { secret: "private", timing: { stepMs: 5, physicsMs: 2, name: "player" } };
  log.snapshot(1, state);
  log.snapshot(1, state);
  log.snapshot(2, state);
  log.traffic("rx", 1024);
  log.traffic("tx", 10);
  log.finish(17, 1048576);
  const data = JSON.parse(log.json());
  assert.equal(data.frames.length, limit);
  assert.equal(data.frames[0].frameMs, 1);
  assert.equal(data.frames[0].heapMiB, null);
  assert.deepEqual(data.frames.at(-1), {
    frameMs: 17,
    ticks: 2,
    stepMs: 10,
    physicsMs: 4,
    rx: 1024,
    tx: 10,
    renderMs: 0,
    calls: 0,
    gpuMs: null,
    heapMiB: 1,
  });
  assert(!log.json().includes("private") && !log.json().includes("player"));
});
test("development timing leaves hosted simulation and default snapshots intact", () => {
  const project = parseProject(sample);
  const normal = hostedPlayerGame(project);
  const dev = hostedPlayerGame(project, true);
  const next = normal.step(normal.initial(), [null, null]);
  const measured = dev.step(dev.initial(), [null, null]);
  assert.deepEqual(measured, next);
  const view: ReturnType<typeof dev.view> & { timing?: import("../examples/studio/profile.ts").Timing } =
    dev.view(measured, 0);
  assert("timing" in view && view.timing && view.timing.stepMs >= view.timing.physicsMs);
  const { timing, ...rest } = view;
  assert.deepEqual(rest, normal.view(next, 0));
});
test("delayed GPU results stay with their draw and disjoint queries are discarded", () => {
  let remaining = Infinity;
  let disjoint = false,
    available = false,
    deleted = 0;
  const gl = {
    getExtension: () => ({ TIME_ELAPSED_EXT: 1, GPU_DISJOINT_EXT: 2 }),
    createQuery: () => ({}),
    beginQuery() {},
    endQuery() {},
    deleteQuery() {
      deleted++;
    },
    QUERY_RESULT_AVAILABLE: 3,
    QUERY_RESULT: 4,
    getParameter: () => disjoint,
    getQueryParameter: (_: unknown, k: number) => (k === 3 ? available && remaining-- > 0 : 2e6),
  };
  const gpu = graphics(gl as unknown as WebGL2RenderingContext);
  const log = capture(false);
  gpu.render(log.current, () => 42);
  log.finish(12);
  gpu.poll();
  assert.equal(log.frames[0]?.gpuMs, null);
  available = true;
  gpu.poll();
  assert.equal(log.frames[0]?.gpuMs, 2);
  assert.equal(log.frames[0]?.calls, 42);
  gpu.render(log.current, () => 2);
  disjoint = true;
  gpu.poll();
  assert.equal(log.current.gpuMs, null);
  assert.equal(deleted, 2);
  disjoint = false;
  log.finish(10);
  gpu.render(log.current, () => 1);
  gpu.render(log.current, () => 1);
  remaining = 1;
  gpu.poll();
  assert.equal(log.current.gpuMs, null);
  remaining = Infinity;
  gpu.poll();
  assert.equal(log.current.gpuMs, 4);
  log.finish(10);
  for (let i = 0; i < 17; i++) gpu.render(log.current, () => 1);
  gpu.poll();
  assert.equal(log.current.gpuMs, null);
});
