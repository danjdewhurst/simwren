import assert from "node:assert/strict";
import test from "node:test";
import {
  type Body,
  type Box,
  overlaps,
  type PhysicsOptions,
  physicsLimit,
  physicsUnit,
  snap,
  stepBodies,
} from "../src/physics.ts";

const floor: Box = { x: -100, y: 100, width: 400, height: 10 };
const crate = (x: number, y: number, vx = 0, vy = 0): Body => ({ x, y, width: 10, height: 10, vx, vy });

function freeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

/** Step frozen inputs twice and check that the inputs stay unchanged and the results agree. */
function step(bodies: Body[], options: PhysicsOptions = {}) {
  const before = structuredClone({ bodies, options });
  const result = stepBodies(freeze(bodies), freeze(options));
  assert.deepEqual({ bodies, options }, before);
  assert.deepEqual(stepBodies(bodies, options), result);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
  return result;
}

/** Reverse the body order and check that every body gets the same result. */
function assertOrderFree(bodies: Body[], options: PhysicsOptions = {}) {
  const forward = step(bodies, options);
  const backward = step([...bodies].reverse(), options);
  assert.deepEqual([...backward.bodies].reverse(), forward.bodies);
  assert.deepEqual([...backward.touching].reverse(), forward.touching);
  const last = bodies.length - 1;
  const mirrored = backward.contacts
    .map(({ first, second, axis }) => ({ first: last - second, second: last - first, axis }))
    .sort((a, b) => a.first - b.first || a.second - b.second);
  assert.deepEqual(mirrored, forward.contacts);
  return forward;
}

test("gravity adds to the velocity before each move", () => {
  let bodies = [crate(0, 0)];
  const heights = [];
  for (let tick = 0; tick < 4; tick++) {
    bodies = step(bodies, { gravity: 0.5 }).bodies;
    heights.push([bodies[0]?.y, bodies[0]?.vy]);
  }
  assert.deepEqual(heights, [
    [0.5, 0.5],
    [1.5, 1],
    [3, 1.5],
    [5, 2],
  ]);
});

test("a falling body lands on a solid edge and stops there", () => {
  // A fast fall still stops at the floor instead of passing through it.
  const landing = step([crate(0, 50, 0, 70)], { gravity: 0.5, solids: [floor] });
  assert.deepEqual(landing.bodies, [crate(0, 90)]);
  assert.deepEqual(landing.touching, [{ left: false, right: false, top: false, bottom: true }]);
  const resting = step(landing.bodies, { gravity: 0.5, solids: [floor] });
  assert.deepEqual(resting.bodies, [crate(0, 90)]);
  assert.equal(resting.touching[0]?.bottom, true);
  // A wall stops horizontal motion on the same tick.
  const wall = step([crate(0, 90, 7)], { solids: [floor, { x: 15, y: 0, width: 5, height: 100 }] });
  assert.deepEqual(wall.bodies, [crate(5, 90)]);
  assert.deepEqual(wall.touching[0], { left: false, right: true, top: false, bottom: true });
});

test("edge contact touches without a collision, and a shared corner does not touch", () => {
  const edge = assertOrderFree([crate(0, 0), crate(10, 0), crate(20, 10)]);
  assert.deepEqual(edge.contacts, []);
  assert.deepEqual(
    edge.touching.map(sides => Object.entries(sides).flatMap(([side, on]) => (on ? [side] : []))),
    [["right"], ["left"], []],
  );
  assert.equal(overlaps(crate(0, 0), crate(10, 0)), false);
  assert.equal(overlaps(crate(0, 0), crate(9.5, 0)), true);
  // Bodies that touch and move apart keep their velocities.
  const apart = step([crate(0, 0, -1), crate(10, 0, 1)]);
  assert.deepEqual(apart.bodies, [crate(-1, 0, -1), crate(11, 0, 1)]);
  assert.deepEqual(apart.contacts, []);
  // Bodies that touch and move together collide on the first tick.
  const together = step([crate(0, 0, 2), crate(10, 0, -2)]);
  assert.deepEqual(together.bodies, [crate(0, 0, -2), crate(10, 0, 2)]);
  assert.deepEqual(together.contacts, [{ first: 0, second: 1, axis: "x" }]);
});

test("moving bodies meet halfway and exchange velocities on the contact axis", () => {
  const result = assertOrderFree([crate(0, 0, 3, 1), crate(15, 0, -4, 0)]);
  // The 2-unit overlap splits evenly. Only the x velocities change.
  assert.deepEqual(result.bodies, [crate(2, 1, -4, 1), crate(12, 0, 3, 0)]);
  assert.deepEqual(result.contacts, [{ first: 0, second: 1, axis: "x" }]);
  // An overlap of an odd number of grid units gives the extra unit to the body on the far side.
  const odd = step([crate(0, 0, 1 + physicsUnit), crate(10, 0)]);
  assert.deepEqual(
    odd.bodies.map(body => body.x),
    [0.5 + physicsUnit, 10.5 + physicsUnit],
  );
});

test("a supported body holds its place and the falling body takes its velocity", () => {
  const options = { gravity: 0.5, solids: [floor] };
  let bodies = [crate(0, 60), crate(0, 75), crate(0, 90)];
  for (let tick = 0; tick < 12; tick++) bodies = assertOrderFree(bodies, options).bodies;
  assert.deepEqual(bodies, [crate(0, 70), crate(0, 80), crate(0, 90)]);
  const result = step(bodies, options);
  assert.deepEqual(result.bodies, bodies);
  assert.deepEqual(
    result.touching.map(({ top, bottom }) => [top, bottom]),
    [
      [false, true],
      [true, true],
      [true, true],
    ],
  );
});

test("simultaneous collisions do not depend on the order of the bodies", () => {
  // Two bodies strike a still body from both sides in the same tick.
  const squeeze = assertOrderFree([crate(0, 0, 3), crate(12, 0), crate(25, 0, -3)]);
  assert.deepEqual(
    squeeze.bodies.map(({ vx }) => vx),
    [-3, 0, 3],
  );
  assert.deepEqual(
    squeeze.touching.map(({ left, right }) => [left, right]),
    [
      [false, true],
      [true, true],
      [true, false],
    ],
  );
  // Two separate pairs and a landing occur in one tick.
  const options = { gravity: 1, solids: [floor] };
  const scene = [crate(0, 89), crate(40, 0, 3), crate(52, 0, -3), crate(0, 70, 0, 12), crate(80, 85, 0, 4)];
  const result = assertOrderFree(scene, options);
  assert.deepEqual(result.contacts, [
    { first: 0, second: 3, axis: "y" },
    { first: 1, second: 2, axis: "x" },
  ]);
  assert.deepEqual(result.bodies[3], crate(0, 80));
  assert.deepEqual(result.bodies[4], crate(80, 90));
  // A seeded crowd checks every order-free property over several ticks.
  let seed = 7;
  const next = () => {
    seed = (seed * 1103515245 + 12345) % 2 ** 31;
    return seed % 64;
  };
  let crowd = Array.from({ length: 12 }, () => crate(next() * 2, next(), next() / 8 - 4, next() / 8 - 4));
  for (let tick = 0; tick < 30; tick++) crowd = assertOrderFree(crowd, options).bodies;
});

test("bodies that overlap before a step pass through each other and leave solids", () => {
  const result = assertOrderFree([crate(0, 0, 2), crate(5, 5, -2)]);
  assert.deepEqual(result.overlaps, [[0, 1]]);
  assert.deepEqual(result.contacts, []);
  assert.deepEqual(result.bodies, [crate(2, 0, 2), crate(3, 5, -2)]);
  // A body inside a solid can move out of it, but other solids still stop it.
  const stuck = step([crate(0, 95, 0, -8)], { solids: [floor, { x: 0, y: 80, width: 10, height: 10 }] });
  assert.deepEqual(stuck.bodies, [crate(0, 90)]);
});

test("each step returns fresh bodies and keeps extra fields", () => {
  const bodies = [{ ...crate(0, 0, 1), id: "coral", tags: ["player"] }];
  const result = step(bodies);
  assert.notEqual(result.bodies[0], bodies[0]);
  assert.deepEqual(result.bodies[0], { ...crate(1, 0, 1), id: "coral", tags: ["player"] });
  assert.deepEqual(stepBodies([]), { bodies: [], touching: [], contacts: [], overlaps: [] });
});

test("invalid values fail with the field path before any movement", () => {
  const cases: [unknown, unknown, RegExp][] = [
    [[{ ...crate(0, 0), vx: Number.NaN }], {}, /bodies\[0\]\.vx must be a finite number/],
    [[crate(0, 0), { ...crate(0, 0), x: 0.1 }], {}, /bodies\[1\]\.x must be a multiple of 1\/1024/],
    [[{ ...crate(0, 0), width: 0 }], {}, /bodies\[0\]\.width must be greater than 0/],
    [[crate(physicsLimit * 2, 0)], {}, /bodies\[0\]\.x must stay within/],
    [[{ x: 0, y: 0, width: 1, height: 1 }], {}, /bodies\[0\]\.vx must be a finite number/],
    [[], { gravity: 1 / 3 }, /options\.gravity must be a multiple/],
    [[], { solids: [{ x: 0, y: 0, width: 1 }] }, /options\.solids\[0\]\.height must be a finite number/],
    [[], { solids: {} }, /options\.solids must be an array/],
    [{}, {}, /bodies must be an array/],
  ];
  for (const [bodies, options, message] of cases) {
    assert.throws(() => stepBodies(bodies as Body[], options as PhysicsOptions), {
      name: "RangeError",
      message,
    });
  }
  assert.throws(() => stepBodies([crate(0, physicsLimit, 0, 1)]), /bodies\[0\] left the range/);
});

test("snap rounds to the physics grid and rejects other values", () => {
  assert.equal(snap(0.1), 102 / 1024);
  assert.equal(Object.is(snap(-0.0001), 0), true);
  assert.equal(snap(3), 3);
  assert.throws(() => snap(Number.POSITIVE_INFINITY), RangeError);
});
