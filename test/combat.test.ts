import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { WebSocket } from "ws";
import { game, fire } from "../examples/combat/game.ts";
import { type Collider, createCombat, type CombatState, type Fire, type Weapon } from "../src/combat.ts";
import { acceptsCommand, simulate, type Snapshot } from "../src/game.ts";
import { createTraceRecorder, replayTrace } from "../src/testing/index.ts";
import { attachRoom } from "../src/server.ts";

const common = { damage: 3, cooldown: 2, range: 10, mask: 3 };
const fast = { ...common, kind: "projectile", speed: 100 } as const;
function duel(weapon: Weapon, layer = 4, x = 4) {
  const fighters = game.initial().fighters;
  const first = fighters[0];
  assert(first);
  first.weapon = weapon;
  return createCombat({
    tickMs: 10,
    fighters,
    cover: [{ center: { x, y: 0, z: 0 }, half: { x: 0.01, y: 1, z: 1 }, layer }],
  });
}
test("swept shots stop at thin cover, respect filters and include the range endpoint", () => {
  for (const weapon of [
    fast,
    { ...common, kind: "hitscan" },
    { ...common, kind: "melee", radius: 0.5 },
  ] as const) {
    const shoot = (w: Weapon, layer?: number, x?: number) =>
      simulate(duel(w, layer, x), [[fire(0, 1), null]]).hits;
    assert.equal(shoot(weapon).length, 1);
    assert.equal(shoot(weapon, 2).length, 0);
    assert.equal(shoot(weapon, 2, 9).length, 1);
    assert.equal(shoot({ ...weapon, range: 7 }).length, 0);
    assert.equal(shoot({ ...weapon, mask: 2 }).length, 0);
    assert.equal(shoot({ ...weapon, range: 7.75 }).length, 1);
    assert.equal(shoot({ ...weapon, range: 7.25 }).length, weapon.kind === "melee" ? 1 : 0);
  }
  assert.throws(() => duel({ ...fast, speed: 0 }), RangeError);
  assert.throws(() => duel({ ...fast, cooldown: 0 }), RangeError);
});
test("reject forged commands, future ticks, cooldown bypass and expired fire", () => {
  const start = game.initial();
  for (const bad of [
    null,
    fire(0, 0),
    fire(0, NaN),
    fire(0, 2),
    fire(-1, 1),
    { ...fire(0, 1), damage: 100 },
    { ...fire(0, 1), slot: 1 },
    { tick: 0, aim: { x: 1, y: 0, z: 0, target: 1 } },
  ]) {
    assert.equal(game.accepts(bad), false);
  }
  assert.equal(acceptsCommand(game, start, 0, fire(1, 1)), false);
  const next = game.step(start, [fire(0, 1), null]);
  assert.deepEqual(start, game.initial());
  assert.equal(acceptsCommand(game, next, 0, fire(1, 1)), false);
  const ready = game.step(next, [null, null]);
  assert.equal(acceptsCommand(game, ready, 0, fire(0, 1)), false);
  assert.equal(acceptsCommand(game, ready, 0, fire(1, 1)), true);
  assert.equal(acceptsCommand(game, game.step(ready, [null, null]), 1, fire(0, -1)), false);
});

async function snapshot(socket: WebSocket): Promise<Snapshot<CombatState>> {
  const [data] = await once(socket, "message");
  return JSON.parse(data.toString());
}
test("two live clients match captured replay through delayed fire, duplicates and simultaneous deaths", {
  timeout: 5000,
}, async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  let trace = createTraceRecorder<CombatState, Fire>("duel", "1", game.initial());
  const server = createServer();
  const sockets = attachRoom(server, game, initial => {
    trace = createTraceRecorder<CombatState, Fire>("duel", "1", initial);
    return { record: trace.record, finish() {} };
  });
  t.after(async () => {
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    server.close();
    await once(server, "close");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const url = `ws://127.0.0.1:${address.port}/play`;
  const a = new WebSocket(url);
  await snapshot(a);
  const b = new WebSocket(url);
  await Promise.all([snapshot(a), snapshot(b)]);
  async function tick(left: unknown[], right: unknown[], health: number[], owners: number[]) {
    await Promise.all(
      [a, b].map(async socket => {
        for (const input of socket === a ? left : right)
          socket.send(typeof input === "string" ? input : JSON.stringify(input));
        socket.ping();
        await once(socket, "pong");
      }),
    );
    const views = Promise.all([snapshot(a), snapshot(b)]);
    t.mock.timers.tick(game.tickMs);
    const [one, two] = await views;
    assert.deepEqual(one.state, two.state);
    const stored = JSON.parse(JSON.stringify(trace.snapshot()));
    const replay = replayTrace(game, stored, "1");
    assert(replay.ok && replay.ticks === one.tick);
    assert.deepEqual(stored.steps.at(-1).expectedState, one.state);
    assert.deepEqual(
      one.state.fighters.map(f => f.health),
      health,
    );
    assert.deepEqual(
      one.state.hits.map(h => h.owner),
      owners,
    );
  }
  await tick(
    ['{"tick":-0,"aim":{"x":1,"y":-0,"z":0}}', fire(0, 1), fire(0, -1)],
    [{ ...fire(0, -1), damage: 999 }],
    [10, 10],
    [],
  );
  await tick([fire(1, 1)], [fire(0, -1)], [5, 5], [0, 1]);
  await tick([fire(0, 1)], [], [5, 5], []);
  assert.deepEqual(trace.snapshot().steps[2]?.inputs, [null, null]);
  await tick([fire(2, 1)], [], [5, 5], []);
  await tick([], [fire(4, -1)], [0, 0], [0, 1]);
});

test("fractional projectile speed expires on the last tick of range", () => {
  const rules = duel({ ...fast, range: 1, speed: 0.1 });
  let state = rules.step(rules.initial(), [fire(0, 1), null]);
  while (state.tick < 10) {
    assert.equal(state.projectiles.length, 1);
    state = rules.step(state, [null, null]);
  }
  assert.deepEqual(state.projectiles, []);
});

test("diagonal shots use the nearest box, then cover and slot order for ties", () => {
  const [owner, target] = game.initial().fighters;
  assert(owner && target);
  const near = { ...target, center: { x: 3, y: 3, z: 3 } };
  const far = { ...target, center: { x: 4, y: 4, z: 4 } };
  const input = { tick: 0, aim: { x: 1, y: 1, z: 1 } };
  const fighters = [{ ...owner, weapon: fast }, far, near, near];
  const open = createCombat({ fighters, tickMs: 10 });
  const blocked = createCombat({
    fighters,
    tickMs: 10,
    cover: [{ center: near.center, half: near.half, layer: 2 }],
  });
  const frames = [[input, null, null, null]];
  assert.equal(simulate(open, frames).hits[0]?.target, 2);
  assert.deepEqual(simulate(blocked, frames).hits, []);
});

test("shifted launch points preserve range endpoints and coincident cover faces", () => {
  const [a, b] = game.initial().fighters;
  assert(a && b);
  a.center.x = 64;
  a.center.y = -0;
  b.center.x = 65.25;
  a.weapon = { ...fast, speed: 0.1, range: 1 };
  const rules = createCombat({ fighters: [a, b], tickMs: 50 });
  let s = rules.initial();
  assert.deepEqual(s, JSON.parse(JSON.stringify(s)));
  for (let i = 0; i < 10; i++) s = rules.step(s, [i ? null : fire(0, 1), null]);
  assert.equal(s.hits[0]?.target, 1);
  a.center.x = 0.3;
  b.center.x = 2.25;
  a.weapon = fast;
  const blocked = createCombat({
    fighters: [a, b],
    tickMs: 50,
    cover: [{ center: { x: 2.5, y: 0, z: 0 }, half: { x: 0.5, y: 1, z: 1 }, layer: 1 }],
  });
  assert.deepEqual(simulate(blocked, [[fire(0, 1), null]]).hits, []);
});

test("delayed attacks use the current position and cannot hit behind a projectile", () => {
  const state = game.step(game.initial(), [null, null]);
  const target = state.fighters[1];
  assert(target);
  target.center.x = 3;
  assert.equal(game.step(state, [fire(0, 1), null]).hits.length, 1);
  target.center.x = 8;
  const flight = game.step(state, [fire(0, 1), null]);
  const moved = flight.fighters[1];
  assert(moved);
  moved.center.x = 3;
  assert.equal(game.step(flight, [null, null]).hits.length, 0);
});

test("whole damage units resolve lethal hits exactly and projectile concurrency is bounded", () => {
  assert.throws(() => duel({ ...fast, damage: 0.1 }), RangeError);
  assert.throws(() => duel({ ...fast, cooldown: 1, speed: 1, range: 257 }), /256/);
  const rules = duel({ ...fast, cooldown: 1, damage: 1 });
  let state = rules.initial();
  for (let i = 0; i < 10; i++) state = rules.step(state, [fire(i, 1), null]);
  assert.equal(state.fighters[1]?.health, 0);
  assert.equal(acceptsCommand(rules, state, 1, fire(10, -1)), false);
});

test("melee expands coincident faces equally and fractional rays include the endpoint", () => {
  const [a, b] = game.initial().fighters;
  assert(a && b);
  a.weapon = { ...common, kind: "melee", radius: 0.1, range: 2 };
  b.center.x = 2;
  b.half = { x: 1, y: 1, z: 1 };
  const melee = createCombat({
    fighters: [a, b],
    tickMs: 10,
    cover: [{ center: { x: 1.5, y: 0, z: 0 }, half: { x: 0.5, y: 1, z: 1 }, layer: 1 }],
  });
  assert.deepEqual(simulate(melee, [[fire(0, 1), null]]).hits, []);
  a.center.x = 1;
  a.weapon = { ...common, kind: "hitscan", range: 0.1 };
  b.center.x = 1.5;
  b.half.x = 0.4;
  const ray = createCombat({ fighters: [a, b], tickMs: 10 });
  assert.equal(simulate(ray, [[fire(0, 1), null]]).hits.length, 1);
});

test("projectile expiry uses the same lifetime as the capacity check", () => {
  const [a, b] = game.initial().fighters;
  assert(a && b);
  a.weapon = { ...fast, range: 0.87, speed: 0.29, cooldown: 3 };
  b.center.x = 1.125;
  b.half = { x: 0.255, y: 1, z: 1 };
  for (const layer of [1, 4]) {
    b.layer = layer;
    const rules = createCombat({ fighters: [a, b], tickMs: 10 });
    const result = simulate(rules, [
      [fire(0, 1), null],
      [null, null],
      [null, null],
    ]);
    assert.equal(result.hits.length, layer === 1 ? 1 : 0);
    assert.deepEqual(result.projectiles, []);
  }
});

test("a melee swing ignores cover and fighters that are not in front of the attacker", () => {
  const [owner, enemy] = game.initial().fighters;
  assert(owner && enemy);
  const half = { x: 0.5, y: 0.5, z: 0.5 };
  const at = (x: number, y = 0, z = 0) => ({ ...enemy, half, center: { x, y, z } });
  function targets(centers: ReturnType<typeof at>[], cover: Collider[] = [], aim = { x: 1, y: 0, z: 0 }) {
    const weapon = { ...common, kind: "melee", radius: 0.8, range: 3 } as const;
    const rules = createCombat({ tickMs: 10, cover, fighters: [{ ...at(0), weapon }, ...centers] });
    const { hits } = simulate(rules, [[{ tick: 0, aim }, ...centers.map(() => null)]]);
    return hits.map(h => h.target);
  }
  const box = (x: number, y: number, z: number, half: Collider["half"]) => ({
    center: { x, y, z },
    half,
    layer: 1,
  });
  const beside = box(0, 0, -0.75, { x: 5, y: 1, z: 0.25 });
  const behind = box(-0.75, 0, 0, { x: 0.25, y: 1, z: 5 });
  const floor = box(0, -1, 0, { x: 5, y: 0.5, z: 5 });
  const angled = { x: 1, y: 0, z: -0.1 };
  assert.deepEqual(targets([at(2)], [beside, behind, floor]), [1]);
  assert.deepEqual(targets([at(2)], [beside, behind, floor], angled), [1]);
  // A gap keeps the cube clear at launch, but the angled swing still reaches the wall first.
  const near = { ...beside, center: { ...beside.center, z: -1.06 } };
  assert.deepEqual(targets([at(2)], [near], angled), [1]);
  // Cover that the cube touches at launch still protects a fighter behind it.
  const thin = { x: 0.01, y: 1, z: 1 };
  assert.deepEqual(targets([at(1.2)], [box(0.55, 0, 0, thin)]), []);
  assert.deepEqual(targets([at(2)], [box(1.2, 0, 0, thin)]), []);
  // A fighter behind cover does not shield one in the open.
  assert.deepEqual(targets([at(1.2, 0, 1.2), at(2)], [box(0.6, 0, 0.6, { x: 0.1, y: 1, z: 0.1 })]), [2]);

  assert.deepEqual(targets([at(-1), at(0, 0, 1), at(2)]), [3]);
  assert.deepEqual(targets([at(-1)]), []);
  assert.deepEqual(targets([at(-1)], [], { x: -1, y: 0, z: 0 }), [1]);
  // A turn by Math.cos and Math.sin leaves a tiny part along the old axis.
  assert.deepEqual(targets([at(1), at(0, 0, 2)], [], { x: Math.cos(Math.PI / 2), y: 0, z: 1 }), [2]);
  assert.deepEqual(targets([at(0)]), [1]);
});
