import { once } from "node:events";
import { createRoomHost } from "../src/server/host.ts";
import type { PlayerState } from "../examples/studio/panels.ts";
import { peer } from "./room-peer.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { playerGame, type PlayerCommand } from "../examples/studio/player-game.ts";
import { crossroads, sample } from "../examples/studio/sample.ts";
import { puzzle } from "../examples/studio/two-switch.ts";
import { simulate } from "../src/game.ts";
import { parseLevel } from "../src/level3d.ts";
import { parseProject } from "../src/project3d.ts";
import { decodeSave, encodeSave } from "../src/server/saves.ts";

const choice = (button: number, visit = "0.0") => ({ scene: "level-1", panel: 12, button, visit });
const project = parseProject({ ...sample, quest: crossroads });
test("quest editor rejects unreachable paths, missing references and duplicate choices", () => {
  for (const [patch, message] of [
    [{ from: "brook" }, /Unreachable quest branches: trail, ridge, brook/],
    [{ from: "lost" }, /Unknown parent/],
    [{ when: "typo" }, /Unknown rules variable/],
    [{ id: "ridge" }, /Duplicate quest branch/],
    [{ from: "trail", choice: "Plant on the ridge" }, /Duplicate choice/],
    [{ from: "trail", choice: "Plant  on the ridge" }, /Duplicate choice/],
    [{ owner: 0 }, /Expected rules fields/],
  ] as const) {
    const quest = structuredClone(crossroads);
    Object.assign(quest.branches[0] ?? {}, patch);
    assert.throws(() => parseProject({ ...sample, quest }), message);
    // The level parser promises a TypeError or RangeError without a project around it.
    assert.throws(() => parseLevel({ ...puzzle, quest }), { name: "TypeError", message });
  }
});

for (const [index, end, reward] of [
  [1, "ridge", "Pine badge"],
  [2, "brook", "Willow badge"],
] as const) {
  test("quest " + end + " restores host saves and replays each choice", () => {
    const game = playerGame(project);
    const frames: (PlayerCommand | null)[][] = [];
    let state = game.initial();
    const profile = "a".repeat(64);
    for (const input of [choice(0), "retry", choice(index, "0.1"), "restart"] as const) {
      const frame = [input, null];
      frames.push(frame);
      const before = structuredClone(state);
      const next = game.step(state, frame);
      assert.deepEqual(state, before);
      const save = encodeSave("grove", profile, next.journal);
      const journal = decodeSave(save, "grove", profile, game.acceptsJournal);
      state = { ...next, journal };
      assert.deepEqual(
        state,
        simulate(
          playerGame(parseProject(JSON.parse(JSON.stringify(project)))),
          JSON.parse(JSON.stringify(frames)),
        ),
      );
      assert.deepEqual(game.step(state, [choice(0, "0." + state.round), null]).journal, journal);
    }
    assert.deepEqual(state.journal, [
      { owner: 0, scene: "level-1", path: ["trail", end], rewards: ["Lantern", reward] },
    ]);
    assert.equal(game.acceptsJournal([{ ...state.journal?.[0], rewards: ["forged"] }]), false);
    assert.equal(game.acceptsJournal([{ ...state.journal?.[0], path: [end] }]), false);
    assert.equal(game.acceptsJournal([state.journal?.[0], state.journal?.[0]]), false);
    assert.doesNotMatch(JSON.stringify(game.view(state, 1)), /badge|journal|Lantern/);
    const replacement = game.resetSeat(state, 0);
    assert.equal(game.view(replacement, 0).quest, undefined);
    assert.equal(game.legal?.(replacement, 0, choice(0, "0.2")), false);
  });
}

test("shared ties use slot order and grants survive anonymous reconnects", () => {
  const game = playerGame(parseProject({ ...sample, quest: { ...crossroads, scope: "shared" } }));
  const state = simulate(game, [
    [choice(0), choice(0)],
    [choice(2), choice(1)],
  ]);
  const restored = game.resetSeat(state, 0);
  assert.deepEqual(restored.journal, [
    { owner: -1, scene: "level-1", path: ["trail", "brook"], rewards: ["Lantern", "Willow badge"] },
  ]);
  assert.deepEqual(game.view(restored, 0).quest, game.view(state, 1).quest);
  assert.equal(game.legal?.(restored, 0, choice(2)), false);
});

test("a switch unlocks a private branch without exposing the other path", () => {
  const quest = structuredClone(crossroads);
  const first = quest.branches[0];
  assert(first);
  first.when = "count";
  const game = playerGame(parseProject({ ...puzzle, quest }));
  let state = game.initial();
  assert.equal(game.accepts({ ...choice(0), reward: "forged" }), false);
  assert.equal(game.accepts(choice(99)), false);
  assert.equal(game.legal?.(state, 0, choice(0)), false);
  assert.deepEqual(game.step(state, [choice(0), null]).journal, []);
  const player = state.world.players[0];
  assert(player);
  player.x = 4;
  state = game.step(state, [{ x: 0, z: 0 }, null]);
  assert.equal(game.legal?.(state, 0, choice(0)), true);
  state = game.step(state, [choice(0), choice(0)]);
  state = game.step(state, [choice(1), choice(2)]);
  assert.match(game.view(state, 0).quest?.text ?? "", /Pine badge/);
  assert.doesNotMatch(JSON.stringify(game.view(state, 0)), /Willow badge/);
  assert.match(game.view(state, 1).quest?.text ?? "", /Willow badge/);
});

test("room resume retains a private reward once and hides it from the other seat", {
  timeout: 10000,
}, async t => {
  const { server, sockets, rooms } = createRoomHost(playerGame(project), {});
  t.after(async () => {
    await rooms.stop();
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    server.close();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const url = "ws://127.0.0.1:" + address.port + "/play";
  const a = peer<PlayerState>(url, { type: "create" });
  await a.until(f => f.phase === "waiting");
  const invite = a.seat.invite;
  assert(invite);
  const b = peer<PlayerState>(url, { type: "join", invite });
  await a.until(f => f.phase === "playing");
  a.send(choice(0));
  await a.until(f => !!f.state.quest?.text.includes("Lantern"));
  const token = a.seat.token;
  a.socket.terminate();
  const paused = await b.until(f => f.phase === "paused");
  assert.doesNotMatch(JSON.stringify(paused.state), /Lantern|journal/);
  const resumed = peer<PlayerState>(url, { type: "resume", token });
  const frame = await resumed.until(f => f.phase === "playing");
  assert.match(frame.state.quest?.text ?? "", /Rewards: Lantern$/);
  resumed.send(choice(0));
  await resumed.until(f => f.tick > frame.tick);
  resumed.send(choice(2));
  const end = await resumed.until(f => !!f.state.quest?.text.includes("Willow badge"));
  assert.match(end.state.quest?.text ?? "", /Rewards: Lantern, Willow badge$/);
});

test("two branches with the same collectible grant it once per owner", () => {
  const quest = structuredClone(crossroads);
  const ending = quest.branches[1];
  assert(ending);
  ending.reward = "Lantern";
  const game = playerGame(parseProject({ ...sample, quest }));
  const state = simulate(game, [
    [choice(0), choice(0)],
    [choice(1), choice(1)],
  ]);
  assert.deepEqual(
    state.journal?.map(p => p.rewards),
    [["Lantern"], ["Lantern"]],
  );
  assert(game.acceptsJournal(state.journal));
});
