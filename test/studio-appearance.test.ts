import { environmentAt } from "../src/environment.ts";
import assert from "node:assert/strict";
import test from "node:test";
import * as T from "three";
import { applyAppearance } from "../examples/studio/appearance.ts";
import { sample } from "../examples/studio/sample.ts";
import { momentum } from "../examples/studio/momentum.ts";
import { createGame } from "../examples/studio/game.ts";
import { parseLevel, type Appearance } from "../src/level3d.ts";
import { parseProject, projectLevel } from "../src/project3d.ts";

const appearance: Appearance = {
  sun: "east",
  shadows: "low",
  fog: "mist",
  particles: "snow",
  reduced: false,
};

test("appearance stays optional, validated and local to each linked scene", () => {
  assert(!("appearance" in parseLevel(sample)));
  for (const bad of [null, {}, ...Object.keys(appearance).map(key => ({ ...appearance, [key]: 42 }))]) {
    assert.throws(() => parseLevel({ ...sample, appearance: bad }), /appearance/);
  }
  const project = parseProject({ ...sample, appearance });
  const first = project.levels[0];
  assert(first);
  project.levels.push({ ...first, id: "night", name: "Night", appearance: { ...appearance, fog: "dusk" } });
  first.exits = [{ x: 1, z: 1, condition: "touch", destination: "night", spawn: 0 }];
  const copy = parseProject(JSON.parse(JSON.stringify(project)));
  assert.deepEqual(projectLevel(copy).appearance, appearance);
  assert.equal(projectLevel(copy, "night").appearance?.fog, "dusk");
  assert.throws(() => parseProject({ ...copy, appearance }), /inside levels/);
});

test("appearance preserves every replay tick", () => {
  const original = createGame(sample);
  const changed = createGame(parseLevel({ ...sample, appearance }));
  let a = original.initial(),
    b = changed.initial();
  assert.deepEqual(a, b);
  for (let i = 0; i < 96; i++) {
    const frame = [i < 12 ? { x: 0, z: -1 } : { x: 1, z: 0 }, null];
    a = original.step(a, frame);
    b = changed.step(b, frame);
    assert.deepEqual(a, b);
  }
});

test("weather is bounded and disposable and reduced scenes release shadows", () => {
  const renderer = { domElement: { style: {} }, shadowMap: { enabled: true } } as unknown as T.WebGLRenderer;
  const scene = new T.Scene();
  const sun = new T.DirectionalLight();
  for (const particles of ["snow", "fireflies"] as const) {
    const plateau = sample.heights.map(row => row.map(() => 3));
    const effect = applyAppearance(scene, sun, renderer, { ...appearance, particles }, false, plateau);
    assert(effect);
    assert.equal(sun.shadow.mapSize.x, 512);
    const mesh = scene.children[0];
    assert(mesh instanceof T.InstancedMesh);
    assert.equal(mesh.count, particles === "snow" ? 240 : 80);
    const start = mesh.instanceMatrix.array.slice();
    effect.update(0.1);
    assert.notDeepEqual(mesh.instanceMatrix.array, start);
    if (particles === "fireflies") {
      const pose = new T.Matrix4();
      for (let i = 0; i < mesh.count; i++) {
        mesh.getMatrixAt(i, pose);
        assert(new T.Vector3().setFromMatrixPosition(pose).y > 3);
      }
    }
    let releases = 0;
    for (const item of [mesh, mesh.geometry, mesh.material])
      item.addEventListener("dispose", () => releases++);
    effect.dispose();
    assert.equal(releases, 3);
    assert.equal(scene.children.length, 0);
  }
  sun.shadow.map = new T.WebGLRenderTarget(512, 512);
  let released = false;
  sun.shadow.map.addEventListener("dispose", () => {
    released = true;
  });
  assert.equal(applyAppearance(scene, sun, renderer, { ...appearance, reduced: true }, false), undefined);
  assert(released);
  assert.equal(sun.shadow.map, null);
  assert(!renderer.shadowMap.enabled);
  assert.equal(applyAppearance(scene, sun, renderer, appearance, true), undefined);
  assert(renderer.shadowMap.enabled);
  applyAppearance(scene, sun, renderer, undefined, false);
  assert.deepEqual(sun.position.toArray(), [-2, 21, 15]);
  assert.equal(scene.fog, null);
  assert.equal(sun.shadow.mapSize.x, 1024);
});

test("a scene effect cannot change a hinge release or its debris lifetime", () => {
  const yard = parseLevel({
    ...momentum,
    objects: [
      { asset: "crate", x: 3, z: 8 },
      {
        asset: "crate",
        x: 3,
        z: 10,
        role: "dynamic",
        joint: "hinge",
        anchorX: 0,
        anchorZ: -2,
        limit: 35,
        breakImpulse: 5,
      },
    ],
  });
  const clear = createGame(yard);
  const snow = createGame(parseLevel({ ...yard, appearance }));
  let a = clear.initial(),
    b = snow.initial();
  for (let tick = 0; tick < 20; tick++) {
    const inputs = [tick === 0 ? { x: 1, z: 0 } : null, null];
    a = clear.step(a, inputs);
    b = snow.step(b, inputs);
    assert.deepEqual(b, a);
    if (!tick) assert.equal(b.debris?.length, 1);
  }
  assert.equal(b.objects[1]?.broken, true);
  assert.deepEqual(b.debris, []);
});

test("the forecast controls sunlight and regional drift even without a base look", () => {
  const renderer = { domElement: { style: {} }, shadowMap: { enabled: true } } as unknown as T.WebGLRenderer;
  const scene = new T.Scene();
  const sun = new T.DirectionalLight();
  const sky = environmentAt(
    { ticksPerDay: 8, daysPerSeason: 1, weatherTicks: 8, seed: 42, westWind: 3, eastWind: -3 },
    6,
  );
  const snow = { ...sky, weather: "snow" as const };
  const effect = applyAppearance(scene, sun, renderer, undefined, false, undefined, snow);
  assert(effect);
  assert.equal(sun.intensity, 0.45);
  const particles = scene.children[0];
  assert(particles instanceof T.InstancedMesh);
  effect.update(0.1);
  const positions = particles.instanceMatrix.array.slice();
  effect.dispose();
  const calm = applyAppearance(scene, sun, renderer, undefined, false, undefined, {
    ...snow,
    wind: { west: 0, east: 0 },
  });
  assert(calm);
  calm.update(0.1);
  const still = scene.children[0];
  assert(still instanceof T.InstancedMesh);
  for (const i of [2, 1]) {
    const index = i * 16 + 12;
    assert.equal(
      Math.sign(Number(positions[index]) - Number(still.instanceMatrix.array[index])),
      i === 2 ? 1 : -1,
    );
  }
  calm.dispose();
  assert.equal(applyAppearance(scene, sun, renderer, undefined, true, undefined, snow), undefined);
  assert.equal(sun.intensity, 0.45);
  applyAppearance(scene, sun, renderer, undefined, false);
  assert.equal(sun.intensity, 2.25);
});

test("snow keeps its position and elapsed time across phase and wind changes", () => {
  const renderer = { domElement: { style: {} }, shadowMap: { enabled: true } } as unknown as T.WebGLRenderer;
  const scene = new T.Scene();
  const sun = new T.DirectionalLight();
  const sky = {
    ...environmentAt(
      { ticksPerDay: 4, daysPerSeason: 1, weatherTicks: 100, seed: 42, westWind: 3, eastWind: -3 },
      0,
    ),
    weather: "snow" as const,
  };
  const effect = applyAppearance(scene, sun, renderer, undefined, false, undefined, sky);
  assert(effect);
  effect.update(0.1);
  const mesh = scene.children[0];
  assert(mesh instanceof T.InstancedMesh);
  const before = mesh.instanceMatrix.array.slice();
  const next = applyAppearance(
    scene,
    sun,
    renderer,
    undefined,
    false,
    undefined,
    { ...sky, phase: "night", wind: { west: 0, east: 0 } },
    effect,
  );
  assert.equal(next, effect);
  effect.update(0);
  assert.deepEqual(mesh.instanceMatrix.array, before);
  effect.update(0.1);
  assert(Number(mesh.instanceMatrix.array[13]) < Number(before[13]));
  effect.dispose();
});
