import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { WebSocket } from "ws";
import { archive } from "../examples/studio/archive.ts";
import { playerGame } from "../examples/studio/player-game.ts";
import { type PlayerState, variables, visible } from "../examples/studio/panels.ts";
import { runtime } from "../examples/studio/runtime.ts";
import { starter } from "../examples/studio/sample.ts";
import { createStudioHost } from "../examples/studio/serve.ts";
import { puzzle } from "../examples/studio/two-switch.ts";
import { parseProject } from "../src/project3d.ts";
import type { Snapshot } from "../src/game.ts";
import { withGame } from "./studio-export.ts";

const project = parseProject({ ...puzzle, panels: starter });
const level = project.levels[0];
assert(level);
level.exits = [{ x: 6, z: 4, condition: "touch", destination: "end", spawn: 0 }];
project.levels.push({ ...level, id: "end", exits: [] });
const talk = { scene: project.start, panel: 2, button: 0 };
const gift = { ...talk, panel: 3 };
test("panel references, visibility and commands use validated level data", () => {
  const menu = starter[2];
  assert(menu);
  for (const patch of [
    { when: "rule.unknown" },
    { text: "{seats}" },
    { layout: "HTML" },
    { buttons: [{ label: "go", page: "missing", item: "" }] },
    { buttons: [{ label: "go", page: "start", item: "", slot: 1 }] },
  ])
    assert.throws(() => parseProject({ ...puzzle, panels: [{ ...menu, ...patch }] }));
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

async function isolate(url: string) {
  const sockets: WebSocket[] = [];
  const signal = AbortSignal.timeout(10000);
  function connect() {
    const socket = new WebSocket(url.replace("http:", "ws:") + "/play");
    sockets.push(socket);
    let ack = 0;
    async function read(): Promise<Snapshot<PlayerState>> {
      const [data] = await once(socket, "message", { signal });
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
    assert.equal((await b.read()).slot, 1);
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
    a.socket.close();
    while ((await b.read()).connected[0]) continue;
    const replacement = await connect().read();
    assert.equal(replacement.slot, 0);
    assert.deepEqual(replacement.state.personal, { page: "start", item: "" });
    assert.equal((await b.read()).state.personal?.item, "Trail map");
    assert.equal((await b.send("retry")).state.personal?.item, "");
  } finally {
    for (const socket of sockets) socket.terminate();
  }
}

test("Studio and standalone hosts isolate private choices through seat replacement", async t => {
  const { server, sockets } = createStudioHost(project);
  t.after(() => {
    sockets.close();
    server.close();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  await isolate("http://127.0.0.1:" + address.port);
  const dir = mkdtempSync(join(tmpdir(), "studio-panels-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "game.tar");
  writeFileSync(path, new Uint8Array(await archive(runtime(), project).arrayBuffer()));
  await withGame(path, isolate);
});
