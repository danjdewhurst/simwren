import assert from "node:assert/strict";
import test from "node:test";
import {
  type Character,
  type CharacterInput,
  createCharacter,
  type Surface,
  stepCharacter,
} from "../src/character.ts";

const floor = { x: 0, z: 0, width: 40, depth: 40, top: 0 };
const idle = { x: 0, z: 0, sprint: false, jump: false };
const run = { ...idle, z: -1, sprint: true };

function advance(start: Character, input: CharacterInput, surfaces: Surface[], ticks: number) {
  let player = start;
  for (let i = 0; i < ticks; i++) player = stepCharacter(player, input, surfaces);
  return player;
}

function near(actual: number, expected: number) {
  assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} differs from ${expected}`);
}

test("walk, sprint and analogue movement preserve state and cap diagonal speed", () => {
  const player = Object.freeze(createCharacter(0, 0, 0));
  const world = [Object.freeze(floor)];
  const diagonal = Object.freeze({ ...run, x: 1 });
  const next = advance(player, diagonal, world, 25);
  near(Math.hypot(next.x, next.z), 7);
  near(next.x, -next.z);
  near(advance(player, { ...idle, x: 1 }, world, 25).x, 4);
  near(advance(player, { ...idle, x: 0.5 }, world, 25).x, 2);
  assert.notEqual(stepCharacter(player, idle, world), player);
  assert.deepEqual(advance(JSON.parse(JSON.stringify(player)), diagonal, world, 25), next);
});

test("sprint up and down a ramp and onto the adjoining platform", () => {
  const ramp = { ...floor, depth: 4, rise: 2, top: 1 };
  const world = [floor, ramp, { ...floor, depth: 4, z: -4, top: 2 }];
  let player = createCharacter(0, 0, 2.8);
  for (const z of [-1, 1]) {
    for (let tick = 0; tick < 20; tick++) {
      player = stepCharacter(player, { ...run, z }, world);
      assert.equal(player.grounded, true);
      near(player.vy, 0);
      if (Math.abs(player.z) < 1.6) near(player.y, 1 - player.z / 2);
    }
    near(player.y, z === -1 ? 2 : 0);
    near(player.z, 2.8 * z);
  }
});

test("follow steps in both directions and stop at a riser above the limit", () => {
  const world = [
    floor,
    ...[0.32, 0.64, 0.96, 1.29].map((top, i) => ({ ...floor, depth: 0.6, z: -0.3 - i * 0.6, top })),
  ];
  let player = createCharacter(0, 0, 0.5);
  for (const z of [-1, 1]) {
    const levels = new Set<number>();
    for (let tick = 0; tick < 10; tick++) {
      player = stepCharacter(player, { ...run, z }, world);
      assert.ok(player.grounded);
      levels.add(player.y);
    }
    assert.deepEqual([...levels], z === -1 ? [0.32, 0.64, 0.96] : [0.96, 0.64, 0.32, 0]);
    if (z === -1) near(player.z, -1.48);
  }
});

test("slide along the nearest thin wall regardless of surface order", () => {
  const wall = { ...floor, x: 0.501, width: 0.002, top: 5 };
  const world = [floor, wall, { ...wall, x: 0.51 }];
  const start = createCharacter(0, 0, 0);
  const diagonal = { ...run, x: 1 };
  const player = advance(start, diagonal, world, 25);
  near(player.x, 0.18);
  near(player.z, -7 / Math.sqrt(2));
  assert.deepEqual(advance(start, diagonal, world.reverse(), 25), player);
});

test("jump once per press and land on the highest platform", () => {
  const world = [floor, { ...floor, depth: 8, z: -6, top: 1 }];
  const jump = { ...run, jump: true };
  let player = advance(createCharacter(0, 0, 0), jump, world, 10);
  near(player.y, 1.6);
  near(player.vy, 0);
  assert.equal(player.grounded, false);
  player = advance(player, jump, world, 15);
  assert.equal(player.grounded, true);
  near(player.y, 1);
  near(player.z, -7);
  player = stepCharacter(player, idle, world);
  assert.ok(stepCharacter(player, jump, world).vy > 0);
});

test("fall off a ledge, reject mid-air jumps and catch fast falls", () => {
  const world = [floor, { ...floor, z: 1, depth: 2, top: 3 }];
  const player = advance(createCharacter(0, 3, 0), run, world, 2);
  assert.ok(!player.grounded && player.y < 3);
  assert.ok(stepCharacter(player, { ...idle, jump: true }, world).vy < player.vy);
  const landed = stepCharacter({ ...player, vy: -100 }, idle, world);
  assert.equal(landed.grounded, true);
  near(landed.y, 0);
  assert.ok(stepCharacter(createCharacter(0, 0, 0), { ...idle, jump: true }, []).vy < 0);
});

test("measure the step at the ramp crest in both directions", () => {
  for (const sign of [1, -1]) {
    const ramp = { ...floor, depth: 4, top: 1, rise: sign * 2 };
    const landing = { ...floor, z: -4 * sign, depth: 4, top: 2.32 };
    const player = createCharacter(0, 1, 0);
    let next = player;
    for (const z of [-sign, sign]) {
      for (let i = 0; i < 10; i++) {
        next = stepCharacter(next, { ...run, z }, [ramp, landing]);
        assert(next.grounded);
      }
      near(next.y, z === sign ? 1 : 2.32);
    }
    const blocked = advance(player, { ...run, z: -sign }, [ramp, { ...landing, top: 2.33 }], 10);
    near(blocked.z, -1.68 * sign);
  }
});
