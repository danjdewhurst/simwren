import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  type Body,
  type Box,
  overlaps,
  type PhysicsOptions,
  type PhysicsStep,
  physicsLimit,
  physicsUnit,
  snap,
  stepBodies,
} from "../src/physics.ts";
import { createRandom } from "../src/random.ts";

const floor: Box = { x: -100, y: 100, width: 400, height: 10 };
const crate = (x: number, y: number, vx = 0, vy = 0): Body => ({ x, y, width: 10, height: 10, vx, vy });
const wall = (x: number): Box => ({ x, y: -1000, width: 10, height: 1100 });

function freeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

/** Fail if two bodies overlap after a step but the step does not report them in `overlaps`. */
function assertSeparate(result: PhysicsStep<Body>) {
  const reported = new Set(result.overlaps.map(([a, b]) => `${a},${b}`));
  result.bodies.forEach((a, i) => {
    result.bodies.forEach((b, j) => {
      if (i < j && overlaps(a, b)) assert.ok(reported.has(`${i},${j}`), `bodies ${i} and ${j} overlap`);
    });
  });
}

/** Step frozen inputs twice. The inputs must stay unchanged, the results must agree and no new overlap may remain. */
function step(bodies: Body[], options: PhysicsOptions = {}) {
  const before = structuredClone({ bodies, options });
  const result = stepBodies(freeze(bodies), freeze(options));
  assert.deepEqual({ bodies, options }, before);
  assert.deepEqual(stepBodies(bodies, options), result);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
  assertSeparate(result);
  return result;
}

/** Reorder the bodies and the solids, and check that every body gets the same result. */
function assertOrderFree(bodies: Body[], options: PhysicsOptions = {}, order?: number[]) {
  const forward = step(bodies, options);
  const permutation = order ?? bodies.map((_, i) => bodies.length - 1 - i);
  const solids = options.solids ? [...options.solids].reverse() : undefined;
  const other = step(
    permutation.map(i => bodies[i] as Body),
    solids ? { ...options, solids } : options,
  );
  const position = permutation.map((_, i) => permutation.indexOf(i));
  assert.deepEqual(
    position.map(i => other.bodies[i]),
    forward.bodies,
  );
  assert.deepEqual(
    position.map(i => other.touching[i]),
    forward.touching,
  );
  const mapped = (list: { first: number; second: number; axis: string }[]) =>
    list
      .map(({ first, second, axis }) => {
        const [a, b] = [permutation[first] as number, permutation[second] as number];
        return { first: Math.min(a, b), second: Math.max(a, b), axis };
      })
      .sort((a, b) => a.first - b.first || a.second - b.second);
  assert.deepEqual(mapped(other.contacts), forward.contacts);
  return forward;
}

/** A seeded order of the indices below `length`. */
function shuffled(length: number, seed: number) {
  const order = Array.from({ length }, (_, i) => i);
  for (let i = length - 1; i > 0; i--) {
    seed = (seed * 1103515245 + 12345) % 2 ** 31;
    const j = seed % (i + 1);
    [order[i], order[j]] = [order[j] as number, order[i] as number];
  }
  return order;
}

/** Step a scene for some ticks. Each step must be order-free and leave no new overlap. */
function run(bodies: Body[], options: PhysicsOptions, ticks: number, seed = 1) {
  for (let tick = 0; tick < ticks; tick++) {
    bodies = assertOrderFree(bodies, options, shuffled(bodies.length, seed + tick)).bodies;
  }
  return bodies;
}

const row = (count: number, x = 0, gap = 0) =>
  Array.from({ length: count }, (_, i) => crate(x + i * (10 + gap), 90));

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
  const stopped = step([crate(0, 90, 7)], { solids: [floor, { x: 15, y: 0, width: 5, height: 100 }] });
  assert.deepEqual(stopped.bodies, [crate(5, 90)]);
  assert.deepEqual(stopped.touching[0], { left: false, right: true, top: false, bottom: true });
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
  // A body that arrives exactly at an edge does not collide until it presses into the other body.
  const arrive = step([crate(0, 0, 2), crate(12, 0)]);
  assert.deepEqual(arrive.bodies, [crate(2, 0, 2), crate(12, 0)]);
  assert.deepEqual(arrive.contacts, []);
});

test("moving bodies meet halfway and exchange velocities on the contact axis", () => {
  const result = assertOrderFree([crate(0, 0, 3, 1), crate(15, 0, -4, 0)]);
  // The 2-unit overlap splits evenly. Only the x velocities change.
  assert.deepEqual(result.bodies, [crate(2, 1, -4, 1), crate(12, 0, 3, 0)]);
  assert.deepEqual(result.contacts, [{ first: 0, second: 1, axis: "x" }]);
  // An overlap of an odd number of grid units gives the extra unit to the body on the far side.
  const odd = assertOrderFree([crate(0, 0, 1 + physicsUnit), crate(10, 0)]);
  assert.deepEqual(odd.bodies, [crate(0.5 + physicsUnit, 0), crate(10.5 + physicsUnit, 0, 1 + physicsUnit)]);
  // The same holds when the far body moves toward the near body.
  const back = assertOrderFree([crate(10, 0), crate(0, 0, 1 + physicsUnit)]);
  assert.deepEqual(back.bodies, [crate(10.5 + physicsUnit, 0, 1 + physicsUnit), crate(0.5 + physicsUnit, 0)]);
});

test("bodies move along x, then along y, so a diagonal approach collides along y", () => {
  // The x overlap (1) is smaller than the y overlap (4), but the bodies were apart on y during the x move.
  const corner = assertOrderFree([crate(0, 0, 3, 6), crate(12, 12)]);
  assert.deepEqual(corner.contacts, [{ first: 0, second: 1, axis: "y" }]);
  assert.deepEqual(corner.bodies, [crate(3, 4, 3, 0), crate(12, 14, 0, 6)]);
  // Equal overlaps give the same axis.
  const tie = assertOrderFree([crate(0, 0, 3, 3), crate(12, 12, -1, -1)]);
  assert.deepEqual(tie.contacts, [{ first: 0, second: 1, axis: "y" }]);
  assert.deepEqual(tie.bodies, [crate(3, 2, 3, -1), crate(11, 12, -1, 3)]);
  // A body that slides past an edge without overlap on the other axis does not collide.
  const slide = assertOrderFree([crate(0, 0, 2, 13), crate(12, 12)]);
  assert.deepEqual(slide.contacts, []);
  assert.deepEqual(slide.bodies[0], crate(2, 13, 2, 13));
  assert.equal(slide.touching[0]?.right, true);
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
  assert.deepEqual(
    result.contacts.map(({ first, second }) => [first, second]),
    [
      [0, 1],
      [1, 2],
    ],
  );
});

test("a body held by a wall on its near side keeps its place and stops the other body", () => {
  // Crate 0 touches the left wall. Crate 1 moves left into it and moves back the full overlap.
  const options = { solids: [floor, wall(-10)] };
  const result = assertOrderFree([crate(0, 90, 0), crate(12, 90, -5)], options);
  assert.deepEqual(result.bodies, [crate(0, 90), crate(10, 90)]);
  assert.deepEqual(result.contacts, [{ first: 0, second: 1, axis: "x" }]);
  // A body that moves away from the wall is free, so the pair splits the overlap and exchanges velocities.
  const away = assertOrderFree([crate(0, 90, 1), crate(12, 90, -5)], options);
  assert.deepEqual(away.bodies, [crate(0.5, 90, -5), crate(10.5, 90, 1)]);
});

test("a free body between a mover and a wall stops the mover before the wall does", () => {
  // The mover's move reaches the wall, but the crate stops it first. Neither touches the wall, so the
  // crate takes the mover's velocity, the same as with a distant wall.
  for (const at of [60, 200]) {
    const result = assertOrderFree([crate(0, 0, 100), crate(30, 0)], { solids: [wall(at)] });
    assert.deepEqual(
      result.bodies.map(({ x, vx }) => [x, vx]),
      at === 60
        ? [
            [30, 0],
            [40, 100],
          ]
        : [
            [60, 0],
            [70, 100],
          ],
    );
    assert.deepEqual(result.contacts, [{ first: 0, second: 1, axis: "x" }]);
  }
  // On the next tick the crate reaches the wall and stops there.
  const next = run([crate(30, 0), crate(40, 0, 100)], { solids: [wall(60)] }, 1);
  assert.deepEqual(next, [crate(30, 0), crate(50, 0)]);
});

test("a body with free space ahead finishes its move", () => {
  // A tall crate meets a slow body and a fast body in two rows. The mean of the two layouts would leave
  // the slow body 1.5 short with a gap of 7.5. The last passes move it the rest of the way.
  const tall: Body = { x: 12, y: 0, width: 10, height: 30, vx: 0, vy: 0 };
  const result = assertOrderFree([crate(0, 0, 5), crate(0, 20, 20), tall]);
  assert.deepEqual(
    result.bodies.map(({ x, vx }) => [x, vx]),
    [
      [5, 5],
      [11, 0],
      [21, 20],
    ],
  );
  assert.deepEqual(result.contacts, [{ first: 1, second: 2, axis: "x" }]);
  // The mirror image moves the slow body back by its full move.
  const mirror = assertOrderFree([crate(0, 0, -5), crate(0, 20, -20), { ...tall, x: -12 }]);
  assert.deepEqual(
    mirror.bodies.map(({ x }) => x),
    [-5, -11, -21],
  );
});

test("contacts on one side never add up", () => {
  const options = { gravity: 0.5, solids: [floor] };
  // A crate that bridges two supports rests on both and loses its fall once.
  const bridge = assertOrderFree([crate(0, 90), crate(10, 90), crate(5, 80)], options);
  assert.deepEqual(bridge.bodies, [crate(0, 90), crate(10, 90), crate(5, 80)]);
  assert.equal(bridge.touching[2]?.bottom, true);
  assert.deepEqual(run(bridge.bodies, options, 20), bridge.bodies);
  // A pyramid of three rows stays at rest.
  const pyramid = [...row(3), crate(5, 80), crate(15, 80), crate(10, 70)];
  assert.deepEqual(run(pyramid, options, 20), pyramid);
  // A mover hits two stacked crates against a wall. It stops instead of bouncing back.
  const pinned = { solids: [floor, wall(40)] };
  const mover = [crate(0, 85, 3), crate(30, 80), crate(30, 90)];
  const blocked = run(mover, pinned, 10);
  assert.deepEqual(blocked, [crate(20, 85), crate(30, 80), crate(30, 90)]);
  // A mover hits four free bodies at once. No body leaves faster than the mover arrived.
  const thin = (y: number): Body => ({ x: 11, y, width: 10, height: 2.5, vx: 0, vy: 0 });
  const fan = assertOrderFree([crate(0, 0, 2), thin(0), thin(2.5), thin(5), thin(7.5)]);
  assert.deepEqual(
    fan.bodies.map(({ x, vx }) => [x, vx]),
    [
      [1.5, 0],
      [11.5, 2],
      [11.5, 2],
      [11.5, 2],
      [11.5, 2],
    ],
  );
});

test("simultaneous collisions do not depend on the order of the bodies", () => {
  // Two bodies strike a still body from both sides in the same tick. The middle body takes one velocity
  // from each side, so the changes cancel and all three stop.
  const squeeze = assertOrderFree([crate(0, 0, 3), crate(12, 0), crate(25, 0, -3)]);
  assert.deepEqual(squeeze.bodies, [crate(2.5, 0), crate(12.5, 0), crate(22.5, 0)]);
  assert.deepEqual(
    squeeze.touching.map(({ left, right }) => [left, right]),
    [
      [false, true],
      [true, true],
      [true, false],
    ],
  );
  // A symmetric squeeze between walls stops every body.
  const walls = { gravity: 0.5, solids: [floor, wall(-10), wall(60)] };
  const five = [crate(0, 90, 2), crate(12, 90), crate(24, 90), crate(36, 90), crate(48, 90, -2)];
  assert.deepEqual(
    run(five, walls, 20).map(({ vx }) => vx),
    [0, 0, 0, 0, 0],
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
});

test("seeded crowds never depend on the order of the bodies", () => {
  const options = {
    gravity: 1,
    solids: [floor, wall(-20), wall(140), { x: 30, y: 40, width: 20, height: 5 }],
  };
  const contacts = { x: 0, y: 0 };
  // A fault in one velocity rule shows in few crowds, so run many short ones.
  for (let seed = 0; seed < 200; seed++) {
    const { integer } = createRandom(seed);
    // One crate starts in each cell of a loose grid, so no pair overlaps and passes through.
    let crowd = Array.from({ length: 12 }, (_, i) =>
      crate(
        (i % 4) * 14 + integer(4),
        50 + Math.floor(i / 4) * 13 + integer(3),
        integer(64) / 8 - 4,
        integer(64) / 8 - 4,
      ),
    );
    for (let tick = 0; tick < 12; tick++) {
      const result = assertOrderFree(crowd, options, shuffled(crowd.length, seed + tick));
      assert.deepEqual(result.overlaps, []);
      for (const { axis } of result.contacts) contacts[axis]++;
      crowd = result.bodies;
    }
  }
  assert.ok(contacts.x > 1000 && contacts.y > 1000, JSON.stringify(contacts));
});

test("a seeded crowd keeps its recorded results", () => {
  const { integer } = createRandom(36);
  let bodies = Array.from({ length: 24 }, (_, i) =>
    crate((i % 6) * 14 + integer(4096) / 1024, 12 * Math.floor(i / 6) + 40, integer(8192) / 1024 - 4),
  );
  const hash = createHash("sha256");
  for (let tick = 0; tick < 120; tick++) {
    const result = stepBodies(bodies, { gravity: 0.5, solids: [floor, wall(-20), wall(100)] });
    hash.update(JSON.stringify(result));
    bodies = result.bodies;
  }
  // Games store these results in traces. A new hash is a breaking change, so use "!" and write upgrade steps.
  assert.equal(hash.digest("hex").slice(0, 16), "b4a359ec5dc56961");
});

test("rows and stacks of any length separate in one step", () => {
  const options = { gravity: 0.5, solids: [floor] };
  // A mover strikes a row of 10 flush crates at several speeds. Then a second push follows.
  for (const speed of [0.5, 1, 2.5, 3, 4.5]) {
    const struck = run([crate(-12, 90, speed), ...row(10)], options, 30);
    const again = run(
      struck.map((body, i) => (i === 0 ? { ...body, vx: 4 } : body)),
      options,
      30,
    );
    // Crate order along x never changes, so no crate passed through another.
    const xs = again.slice(0, 10).map(({ x }) => x);
    assert.deepEqual(
      xs,
      [...xs].sort((a, b) => a - b),
    );
  }
  // A free row of 8 is pushed from one side, then pushed again into a wall. The crates pack against the wall.
  const walls = { gravity: 0.5, solids: [floor, wall(-60), wall(200)] };
  let free = run(
    row(8).map((body, i) => (i === 0 ? { ...body, vx: 3 } : body)),
    walls,
    20,
  );
  for (let push = 0; push < 8; push++) {
    free = run(
      free.map((body, i) => (i === 0 ? { ...body, vx: 4 } : body)),
      walls,
      20,
      push,
    );
  }
  assert.deepEqual(
    free.map(({ x }) => x),
    [120, 130, 140, 150, 160, 170, 180, 190],
  );
  // A stack of 40 crates rests on the floor. Another stack of 40 falls and settles without overlap.
  // Each axis runs six passes, so 40 crates are far more than one pass per contact could separate.
  const tall = Array.from({ length: 40 }, (_, i) => crate(0, 90 - i * 10));
  assert.deepEqual(run(tall, options, 5), tall);
  const falling = Array.from({ length: 40 }, (_, i) => crate(0, 80 - i * 12));
  assert.deepEqual(run(falling, options, 120), tall);
});

test("a row pressed against a solid stops every body on both sides of both axes", () => {
  for (const sign of [-1, 1])
    for (const axis of ["x", "y"] as const) {
      const at = (place: number, speed: number) =>
        axis === "x" ? crate(place, 0, speed) : crate(0, place, 0, speed);
      const row = [0, 1, 2].map(i => at(i * 10 * -sign, sign));
      const solid = at(10 * sign, 0);
      assert.deepEqual(
        assertOrderFree(row, { solids: [solid] }).bodies,
        [0, 1, 2].map(i => at(i * 10 * -sign + 0, 0)),
        `${axis} ${sign}`,
      );
    }
});

test("bodies that overlap before a step pass through each other and leave solids", () => {
  const result = assertOrderFree([crate(0, 0, 2), crate(5, 5, -2)]);
  assert.deepEqual(result.overlaps, [[0, 1]]);
  assert.deepEqual(result.contacts, []);
  assert.deepEqual(result.bodies, [crate(2, 0, 2), crate(3, 5, -2)]);
  // Overlapping bodies do not touch each other.
  assert.deepEqual(result.touching, [
    { left: false, right: false, top: false, bottom: false },
    { left: false, right: false, top: false, bottom: false },
  ]);
  // A body inside a solid can move out of it, but other solids still stop it.
  const stuck = step([crate(0, 95, 0, -8)], { solids: [floor, { x: 0, y: 80, width: 10, height: 10 }] });
  assert.deepEqual(stuck.bodies, [crate(0, 90)]);
});

test("each step returns shallow copies that keep extra fields", () => {
  const bodies = [{ ...crate(0, 0, 1), id: "coral", tags: ["player"] }];
  const result = stepBodies(bodies);
  assert.notEqual(result.bodies[0], bodies[0]);
  assert.deepEqual(result.bodies[0], { ...crate(1, 0, 1), id: "coral", tags: ["player"] });
  // Nested values stay shared with the input.
  assert.equal(result.bodies[0]?.tags, bodies[0]?.tags);
  assert.deepEqual(stepBodies([]), { bodies: [], touching: [], contacts: [], overlaps: [] });
});

test("invalid values fail with the field path before any movement", () => {
  const limit = physicsLimit;
  const cases: [unknown, unknown, RegExp][] = [
    [[{ ...crate(0, 0), vx: Number.NaN }], {}, /bodies\[0\]\.vx must be a finite number/],
    [[crate(0, 0), { ...crate(0, 0), x: 0.1 }], {}, /bodies\[1\]\.x must be a multiple of 1\/1024/],
    [[{ ...crate(0, 0), width: 0 }], {}, /bodies\[0\]\.width must be greater than 0/],
    [[crate(limit + 1, 0)], {}, /bodies\[0\]\.x must stay within/],
    [[crate(0, -limit - 1)], {}, /bodies\[0\]\.y must stay within/],
    [[{ x: 0, y: 0, width: 1, height: 1 }], {}, /bodies\[0\]\.vx must be a finite number/],
    [[], { gravity: 1 / 3 }, /options\.gravity must be a multiple/],
    [[], { gravity: limit + 1 }, /options\.gravity must stay within/],
    [[], { solids: [{ x: 0, y: 0, width: 1 }] }, /options\.solids\[0\]\.height must be a finite number/],
    [[], { solids: {} }, /options\.solids must be an array/],
    [[], null, /options must be an object/],
    [{}, {}, /bodies must be an array/],
  ];
  for (const [bodies, options, message] of cases) {
    const before = structuredClone([bodies, options]);
    assert.throws(() => stepBodies(freeze(bodies) as Body[], freeze(options) as PhysicsOptions), {
      name: "RangeError",
      message,
    });
    assert.deepEqual([bodies, options], before);
  }
  // Values at the limit are valid. A result beyond it throws.
  assert.deepEqual(stepBodies([crate(-limit, limit, limit, -limit)]).bodies, [crate(0, 0, limit, -limit)]);
  const edge = freeze([crate(0, limit, 0, 1)]);
  assert.throws(() => stepBodies(edge), { name: "RangeError", message: /bodies\[0\] left the range/ });
  assert.deepEqual(edge, [crate(0, limit, 0, 1)]);
});

test("snap rounds to the physics grid and rejects other values", () => {
  assert.equal(snap(0.1), 102 / 1024);
  assert.equal(Object.is(snap(-0.0001), 0), true);
  assert.equal(snap(3), 3);
  assert.equal(snap(physicsLimit), physicsLimit);
  assert.equal(snap(-physicsLimit), -physicsLimit);
  assert.throws(() => snap(Number.POSITIVE_INFINITY), RangeError);
  assert.throws(() => snap(physicsLimit + 1), { name: "RangeError", message: /within ±1073741824/ });
  assert.throws(() => snap(2 ** 44), RangeError);
  assert.throws(() => snap(-1e306), RangeError);
});
