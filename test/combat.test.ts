import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { WebSocket } from "ws";
import { game, fire } from "../examples/combat/game.ts";
import { createCombat, type CombatState, type Fire, type Weapon } from "../src/combat.ts";
import { acceptsCommand, simulate, type Snapshot } from "../src/game.ts";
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
  const frames: (Fire | null)[][] = [];
  const server = createServer();
  const sockets = attachRoom(server, game, () => ({
    record(inputs) {
      frames.push(JSON.parse(JSON.stringify(inputs)));
    },
    finish() {},
  }));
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
        for (const input of socket === a ? left : right) socket.send(JSON.stringify(input));
        socket.ping();
        await once(socket, "pong");
      }),
    );
    const views = Promise.all([snapshot(a), snapshot(b)]);
    t.mock.timers.tick(game.tickMs);
    const [one, two] = await views;
    assert.deepEqual(one.state, two.state);
    assert.equal(frames.length, one.tick);
    assert.deepEqual(simulate(game, frames), one.state);
    assert.deepEqual(
      one.state.fighters.map(f => f.health),
      health,
    );
    assert.deepEqual(
      one.state.hits.map(h => h.owner),
      owners,
    );
  }
  await tick([fire(0, 1), fire(0, 1)], [{ ...fire(0, -1), damage: 999 }], [10, 10], []);
  await tick([fire(1, 1)], [fire(0, -1)], [5, 5], [0, 1]);
  await tick([fire(0, 1)], [], [5, 5], []);
  assert.deepEqual(frames[2], [null, null]);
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
