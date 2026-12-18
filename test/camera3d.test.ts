import assert from "node:assert/strict";
import { test } from "node:test";
import * as T from "three";
import { createCameraDirector, type CameraKey } from "../src/client/camera3d.ts";
import { orbitRig, orbitZoom, updateView } from "../examples/wildwood/scene.ts";
import { game, gems, type State, type Move } from "../examples/wildwood/game.ts";
import { createTraceRecorder } from "../src/testing/trace.ts";
import { replayTrace } from "../src/testing/replay.ts";

const origin = { x: 0, y: 0, z: 0 };
const start = { seconds: 0, position: origin, yaw: 0, pitch: 0, fov: 40 };
const end = { seconds: 4, position: { ...origin, x: 32 }, yaw: Math.PI, pitch: 0, fov: 80 };
const keys: CameraKey[] = [
  start,
  { ...end, transition: "smooth" },
  { ...start, seconds: 5, transition: "cut" },
  { ...end, seconds: 6 },
];
function rig() {
  const camera = new T.PerspectiveCamera(58);
  const director = createCameraDirector(camera, T);
  return { camera, director, tick: (seconds: number) => director.update(origin, [], seconds) };
}

test("ease, hold, cut and linear interpolation restore the fixed shot on completion", () => {
  const { camera, director, tick } = rig();
  director.select({ mode: "fixed", pose: { ...start, position: { ...origin, x: 12 }, yaw: 0.7 } });
  const saved = camera.clone();
  const projection = camera.projectionMatrix.clone();
  director.play(keys);
  tick(1);
  assert.equal(camera.position.x, 5);
  assert.equal(camera.fov, 46.25);
  assert(Math.abs(camera.rotation.y - (Math.PI * 5) / 32) < 1e-10);
  assert(!projection.equals(camera.projectionMatrix));
  tick(3.99);
  assert.equal(camera.position.x, 32);
  tick(0.01);
  assert.equal(camera.position.x, 0);
  tick(0.5);
  assert.equal(camera.position.x, 16);
  tick(2);
  assert(!director.playing);
  assert(camera.position.equals(saved.position));
  assert(camera.quaternion.equals(saved.quaternion));
  assert.equal(camera.fov, saved.fov);
  assert(projection.equals(camera.projectionMatrix));
});

test("replace and skip pause the same orbit, then return to the configured follow view", () => {
  const { camera, director, tick } = rig();
  director.follow.orbit(1, 0);
  director.select({
    mode: "orbit",
    center: origin,
    radius: 4,
    pitch: 0,
    yaw: 0,
    radiansPerSecond: Math.PI / 2,
    fov: 60,
  });
  tick(1);
  const saved = camera.clone();
  assert.equal(saved.position.x, 4);
  director.play(keys);
  tick(2);
  director.play([start, end]);
  director.stop();
  director.stop();
  assert(camera.position.equals(saved.position));
  assert(camera.quaternion.equals(saved.quaternion));
  assert.equal(camera.fov, 60);
  tick(1);
  assert.equal(camera.position.z, -4);
  director.play(keys);
  director.select({ mode: "follow" });
  tick(1);
  assert(!director.playing);
  assert.equal(camera.fov, 58);
  assert.equal(director.follow.yaw, 1);
  assert(camera.position.x > 0);
});

test("invalid replacements preserve an active timeline", () => {
  const { director, tick } = rig();
  director.play(keys);
  for (const bad of [
    [],
    [start],
    [end, start],
    [start, start],
    [start, { ...end, fov: 180 }],
    [start, { ...end, yaw: NaN }],
  ]) {
    assert.throws(() => director.play(bad), RangeError);
  }
  const sparse = [start];
  sparse.length = 2;
  assert.throws(() => director.play(sparse), RangeError);
  assert.throws(() => tick(-1), RangeError);
  assert(director.playing);
});

test("two local views and a fresh director mid-tour leave Wildwood replay unchanged", () => {
  let state = game.initial();
  const trace = createTraceRecorder<State, Move>("wildwood", "1", state);
  const a = rig();
  let b = rig();
  b.director.play(keys);
  for (let i = 0; i < 40; i++) {
    const inputs = [{ x: 0, z: -100, jump: 0, sprint: false }, null];
    state = game.step(state, inputs);
    trace.record(inputs, state);
    const [first, second] = state.players;
    assert(first && second);
    if (i === 20) {
      assert(b.director.playing);
      b = rig();
    }
    a.director.update(first, [], 0.04);
    b.director.update(second, [], 0.04);
    assert(!a.camera.position.equals(b.camera.position));
  }
  assert.equal(replayTrace(game, trace.snapshot(), "1").ok, true);
});

test("overflow of accumulated finite deltas ends playback", () => {
  const { director, tick } = rig();
  director.play([start, { ...end, seconds: 1.5e308 }]);
  tick(1e308);
  assert(director.playing);
  tick(1e308);
  assert(!director.playing);
});

test("portrait Orbit keeps the players and gems in frame through a full turn", () => {
  const { camera, director, tick } = rig();
  director.select(orbitRig);
  for (const aspect of [390 / 844, 1100 / 800]) {
    camera.aspect = aspect;
    camera.zoom = orbitZoom(aspect);
    camera.updateProjectionMatrix();
    for (let i = 0; i < 32; i++) {
      tick(Math.PI / 16 / orbitRig.radiansPerSecond);
      camera.updateMatrixWorld();
      for (const p of [...game.initial().players, ...gems]) {
        const point = new T.Vector3(p.x, p.y, p.z).project(camera);
        assert(Math.abs(point.x) < 1 && Math.abs(point.y) < 1 && Math.abs(point.z) < 1);
      }
    }
  }
});

test("portrait Follow probes obstacles with its own lens after Orbit", () => {
  const { camera, director, tick } = rig();
  camera.aspect = 390 / 844;
  camera.updateProjectionMatrix();
  const projection = camera.projectionMatrix.clone();
  director.select(orbitRig);
  updateView(camera, director, true, () => tick(0));
  assert(camera.zoom < 1);
  director.select({ mode: "follow" });
  updateView(camera, director, false, () => {
    assert(projection.equals(camera.projectionMatrix));
    tick(0);
  });
});
