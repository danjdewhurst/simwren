import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { WebSocket } from "ws";
import { archive } from "../examples/studio/archive.ts";
import { type PlayerState, questPanel, variables, visible } from "../examples/studio/panels.ts";
import { hostedPlayerGame, playerGame } from "../examples/studio/player-game.ts";
import { runtime } from "../examples/studio/runtime.ts";
import { crossroads, starter } from "../examples/studio/sample.ts";
import { createStudioHost } from "../examples/studio/serve.ts";
import { puzzle } from "../examples/studio/two-switch.ts";
import type { Snapshot } from "../src/game.ts";
import { parseProject } from "../src/project3d.ts";
import { withGame } from "./studio-export.ts";

const project = parseProject({ ...puzzle, panels: starter });
const level = project.levels[0];
assert(level);
level.exits = [{ x: 6, z: 4, condition: "touch", destination: "end", spawn: 0 }];
project.levels.push({ ...level, id: "end", exits: [] });
const talk = { visit: "0.0", scene: project.start, panel: 2, button: 0 };
const gift = { ...talk, panel: 3 };
test("panel references, visibility and commands use validated level data", () => {
  const menu = starter[2];
  assert(menu);
  const dialogue = starter[3];
  assert(dialogue);
  assert.doesNotThrow(() => parseProject({ ...puzzle, panels: [menu, dialogue] }));
  for (const [patch, error] of [
    [{ when: "rule.unknown" }, /Unknown interface variable/],
    [{ text: "{seats}" }, /Unknown interface variable/],
    [{ layout: "HTML" }, /Unknown player layout/],
    [{ buttons: [{ label: "go", page: "missing", item: "" }] }, /Unknown destination page/],
    [{ buttons: [{ label: "go", page: "start", item: "", slot: 1 }] }, /Expected rules fields/],
  ] as const)
    assert.throws(() => parseProject({ ...puzzle, panels: [{ ...menu, ...patch }, dialogue] }), error);
  const gated = { ...menu, text: "Count {rule.count}", when: "rule.count" };
  const game = playerGame(
    parseProject({ ...puzzle, panels: [...starter.slice(0, 2), gated, ...starter.slice(3)] }),
  );
  const initial = game.initial();
  assert.deepEqual(game.step(initial, [talk, null]).seats, initial.seats);
  assert(initial.world.custom);
  initial.world.custom.variables.count = 1;
  assert(visible(gated, variables(initial.world, { page: "start", item: "" })));
  const next = game.step(initial, [talk, null]);
  assert.equal(next.seats[0]?.page, "gifts");
  assert.equal(initial.seats[0]?.page, "start");
  assert.deepEqual(game.step(initial, [talk, null]), next);
});

test("a choice expires on a reset, a level exit or an outcome", () => {
  const game = playerGame(project);
  const initial = game.initial();
  const menu = game.step(initial, [talk, talk]);
  const loaded = game.step(menu, [gift, { ...gift, button: 1 }]);
  assert.deepEqual(
    loaded.seats.map(s => s.item),
    ["Brass lantern", "Trail map"],
  );
  for (const reset of ["retry", "restart"] as const) {
    const next = game.step(loaded, [talk, reset]);
    assert.deepEqual(next.seats, initial.seats);
    assert.equal(game.legal?.(next, 0, talk), false);
    assert.equal(game.legal?.(next, 0, { ...talk, visit: "0.1" }), true);
  }
  for (const won of [true, false]) {
    const ended = structuredClone(menu);
    ended.world.won = won;
    assert(ended.world.custom);
    ended.world.custom.lost = !won;
    assert.equal(game.legal?.(ended, 0, gift), false);
    assert.deepEqual(game.step(ended, [gift, null]).seats, ended.seats);
  }
  const player = loaded.world.players[0];
  assert(player);
  Object.assign(player, { x: 6, z: 4 });
  loaded.world.joined[0] = true;
  const arrived = game.step(loaded, [null, talk]);
  assert.equal(arrived.world.checkpoint?.level, "end");
  assert.deepEqual(arrived.seats, initial.seats);
  const host = hostedPlayerGame(parseProject({ ...puzzle, panels: starter }));
  const old = host.initial();
  const visit = host.view(old, 0).visit;
  assert(visit);
  const command = { ...talk, scene: "level-1", visit };
  assert.equal(host.legal?.(old, 0, command), true);
  assert.equal(host.legal?.(host.initial(), 0, command), false);
});

/** Call `tick` before each read of a host with a mocked clock. */
async function isolate(url: string, tick = () => {}) {
  const sockets: WebSocket[] = [];
  const signal = AbortSignal.timeout(10000);
  function connect() {
    const socket = new WebSocket(url.replace("http:", "ws:") + "/play");
    sockets.push(socket);
    let ack = 0;
    async function read(): Promise<Snapshot<PlayerState>> {
      const message = once(socket, "message", { signal });
      tick();
      const [data] = await message;
      return JSON.parse(data.toString());
    }
    async function send(input: unknown) {
      socket.send(JSON.stringify(input));
      ack++;
      let frame = await read();
      while (frame.ack !== ack) frame = await read();
      return frame;
    }
    return { socket, read, send };
  }
  try {
    const a = connect();
    assert.equal((await a.read()).slot, 0);
    const b = connect();
    const frame = await b.read();
    assert.equal(frame.slot, 1);
    const visit = frame.state.visit;
    assert(visit);
    const talk = { visit, scene: project.start, panel: 2, button: 0 };
    const gift = { ...talk, panel: 3 };
    for (const invalid of [
      gift,
      { ...talk, slot: 1 },
      { ...talk, button: 9 },
      { ...talk, scene: "end" },
      { ...talk, item: "forged" },
    ])
      assert.deepEqual((await a.send(invalid)).state.personal, { page: "start", item: "" });
    assert.equal((await a.send(talk)).state.personal?.page, "gifts");
    assert.equal((await b.send(gift)).state.personal?.item, "");
    const first = await a.send(gift);
    assert.equal(first.state.personal?.item, "Brass lantern");
    const other = await b.send(talk);
    assert.doesNotMatch(JSON.stringify(other), /Brass lantern|seats/);
    assert.equal((await b.send({ ...gift, button: 1 })).state.personal?.item, "Trail map");
    const repeat = await a.send({ ...gift, button: 1 });
    assert.doesNotMatch(JSON.stringify(repeat), /Trail map|seats/);
    assert.equal(repeat.state.personal?.item, "Brass lantern");
    const claim = { ...talk, panel: questPanel };
    assert.match((await a.send(claim)).state.quest?.text ?? "", /Rewards: Lantern$/);
    assert.doesNotMatch(JSON.stringify((await b.read()).state), /Rewards: Lantern|journal/);
    a.socket.close();
    while ((await b.read()).connected[0]);
    const newcomer = connect();
    const replacement = await newcomer.read();
    assert.equal(replacement.state.quest, undefined);
    assert.equal((await newcomer.send(claim)).state.quest, undefined);
    assert.match((await b.send(claim)).state.quest?.text ?? "", /Rewards: Lantern$/);
    assert.equal(replacement.slot, 0);
    assert.deepEqual(replacement.state.personal, { page: "start", item: "" });
    assert.equal((await b.read()).state.personal?.item, "Trail map");
    assert.equal((await b.send("retry")).state.personal?.item, "");
  } finally {
    for (const socket of sockets) socket.terminate();
  }
}

test("Studio and standalone hosts isolate private choices through seat replacement", async t => {
  const withQuest = parseProject({
    ...project,
    levels: project.levels.map(l => ({ ...l, quest: crossroads })),
  });
  t.mock.timers.enable({ apis: ["setInterval"] });
  const { server, sockets } = createStudioHost(withQuest);
  t.after(async () => {
    const closed = once(server, "close");
    for (const peer of sockets.clients) peer.terminate();
    sockets.close();
    server.close();
    await closed;
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  await isolate("http://127.0.0.1:" + address.port, () => t.mock.timers.tick(50));
  const dir = mkdtempSync(join(tmpdir(), "studio-panels-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "game.tar");
  writeFileSync(path, new Uint8Array(await archive(runtime(), withQuest).arrayBuffer()));
  await withGame(path, url => isolate(url));
});
