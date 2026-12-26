import assert from "node:assert/strict";
import { once } from "node:events";
import test, { type TestContext } from "node:test";
import { WebSocket } from "ws";
import type { Game } from "../src/game.ts";
import { createHost } from "../src/server/host.ts";
import { type attachRoom, type KeptMatch, matchOf } from "../src/server.ts";
import type { WatchOptions } from "../src/dev.ts";
import { changedShape } from "../src/devtools/keep-match.ts";
import { liveNotes, matchText } from "../src/devtools/model.ts";
import { startDev } from "./dev-process.ts";
import { linkedFixture as fixture } from "./project-fixture.ts";
import { host, skipCompile } from "./watch-fixture.ts";

test("two initial states have one shape if their keys and JSON types agree", () => {
  const state = { a: 1, list: [{ x: 0 }], none: null };
  assert.equal(changedShape(state, { none: null, list: [{ x: 5 }], a: 2 }), undefined);
  for (const [next, path] of [
    [{ ...state, a: "1" }, "$.a"],
    [{ ...state, a: null }, "$.a"],
    [{ ...state, none: 0 }, "$.none"],
    [{ ...state, list: {} }, "$.list"],
    [{ ...state, list: [] }, "$.list[0]"],
    [{ ...state, list: [{ x: 0 }, { x: 1 }] }, "$.list[1]"],
    [{ ...state, list: [{ x: 0, "new key": 1 }] }, '$.list[0]["new key"]'],
    [{ a: 1, list: [{ x: 0 }] }, "$.none"],
    [[], "$"],
  ] as const)
    assert.equal(changedShape(state, next), path);
});

test("the page and the debugger say what a reload did to the match", () => {
  assert.equal(matchText(undefined), "");
  assert.equal(matchText({ kept: true, tick: 240 }), "Kept the match at tick 240.");
  assert.equal(matchText({ kept: false, reason: "x" }), "Started a new match: x.");
  const [kept] = liveNotes({ ticks: 5, startTick: 240, keptTick: 240 });
  assert.match(kept ?? "", /^A reload kept this match\. Tick 0 here is match tick 240\./);
  // The recording of a long match drops the kept state too.
  const [long] = liveNotes({ ticks: 5, startTick: 300, keptTick: 240 });
  assert.match(long ?? "", /^This match is too long/);
});

interface Parts {
  slots?: number;
  tickMs?: number;
  /** More fields of the game. */
  extra?: string;
  initial?: string;
  rule?: string;
  view?: string;
  createHost?: string;
}

/** Each slot sees the count and only its own card. Only commands change the count, so a kept match is easy to tell. */
const project = ({
  slots = 3,
  tickMs = 20,
  extra = "",
  initial = "count: 0, extra: {}",
  rule = "",
  view = "",
  createHost = "(files: Parameters<typeof createHost>[1]) => createHost(game, files)",
}: Parts = {}) => `import type { PrivateGame } from "simwren";
import { createServer } from "node:http";
import { WebSocketServer } from "ws";
import { defineProject } from "simwren/project";
import { createHost } from "simwren/server";
const initial = () => ({ cards: ["ace", "king", "queen", "ten"], ${initial} });
type State = ReturnType<typeof initial>;
const game: PrivateGame<State, number, { card: string; count: number }> = {
  slots: ${slots},
  tickMs: ${tickMs},
  ${extra}
  initial,
  accepts: (value): value is number => typeof value === "number",
  view(state, slot) {
    ${view}
    return { card: state.cards[slot] ?? "", count: state.count };
  },
  step(state, inputs) {
    const count = inputs.reduce<number>((sum, input) => sum + (input ?? 0), state.count);
    ${rule}
    return { ...state, count };
  },
};
const project = defineProject(game, {
  gameId: "keep",
  rulesRevision: "1",
  bots: Array.from({ length: ${slots} }, () => () => null),
  maxTicks: 1,
  done: () => true,
});
const custom = () => {
  const server = createServer((_req, res) => void res.end("custom"));
  return { server, sockets: new WebSocketServer({ server, path: "/play" }) };
};
void [custom, createHost];
export default { ...project, createHost: ${createHost} } as unknown as typeof project;
`;

type Frame = { slot: number; tick: number; connected: boolean[]; state: { card: string; count: number } };
const cards = ["ace", "king", "queen", "ten"];

async function start(t: TestContext, options: Partial<WatchOptions> = {}) {
  const notes: string[] = [];
  const fixed = await host(
    t,
    {
      keepMatch: true,
      // A busy host must not end the wait. One test below shortens it.
      keepWaitMs: 60_000,
      matchChanged: (text, detail) => notes.push(detail ? `${text}\n${detail}` : text),
      replay: async (current, trace) => ({ ...current.replay(trace) }),
      ...options,
    },
    fixture => {
      skipCompile(fixture);
      fixture.write("simwren.ts", project());
    },
  );
  const { watch, write, until } = fixed;
  let generation = 1;
  /** Save a file and wait for the new room. */
  async function save(name: string, text: string) {
    write(name, text);
    generation++;
    await until(status => status.generation === generation);
  }
  /** Join like a page of one tab from the given build. Every frame must have the card of its own slot. */
  function tab(key?: string, build?: number) {
    const from = build === undefined ? "" : `simwren-build=${build}&`;
    const socket = new WebSocket(
      `ws://127.0.0.1:${watch.port}/play${key ? `?${from}simwren-tab=${key}` : ""}`,
    );
    t.after(() => socket.terminate());
    const closed = once(socket, "close");
    const frames: Frame[] = [];
    socket.on("message", data => frames.push(JSON.parse(data.toString())));
    let next = 0;
    async function frame(match: (frame: Frame) => boolean = () => true) {
      for (;;) {
        while (next < frames.length) {
          const found = frames[next++] as Frame;
          assert.equal(found.state.card, cards[found.slot]);
          if (match(found)) return found;
        }
        await once(socket, "message", { signal: t.signal });
      }
    }
    return { socket, closed, frames, frame };
  }
  const post = async (path: string, body: unknown = {}) =>
    (
      await fetch(`http://127.0.0.1:${watch.port}/simwren-dev/${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      })
    ).json();
  const change = () => watch.status().match;
  async function changed(match: (value: NonNullable<ReturnType<typeof change>>) => boolean) {
    const value = change();
    if (value && match(value)) return value;
    return (await until(status => status.match !== undefined && match(status.match))).match;
  }
  return { ...fixed, notes, save, tab, post, change, changed };
}

/** Two tabs play until the count is 5. */
async function play({ tab }: Pick<Awaited<ReturnType<typeof start>>, "tab">) {
  const a = tab("a");
  assert.equal((await a.frame()).slot, 0);
  const b = tab("b");
  assert.equal((await b.frame()).slot, 1);
  a.socket.send("2");
  b.socket.send("3");
  await a.frame(({ state }) => state.count === 5);
  await b.frame(({ state }) => state.count === 5);
  return { a, b };
}

test("a match goes on after a page edit and a rule edit, and each tab keeps its private view", {
  timeout: 90000,
}, async t => {
  const game = await start(t);
  const { watch, save, tab, post, changed, notes, html } = { ...game, html: "<p>edited</p>" };
  assert.equal(watch.status().keepMatch, true);
  const { a } = await play(game);
  const before = a.frames.at(-1)?.tick ?? 0;
  await save("index.html", html);
  assert.equal((await a.closed)[0], 1012);

  // The tabs come back in the other order. The match waits for both.
  const b2 = tab("b");
  const held = await b2.frame();
  assert.deepEqual(
    [held.slot, held.state, held.connected],
    [1, { card: "king", count: 5 }, [false, true, false]],
  );
  assert(held.tick >= before);
  // A command in this time has no effect, and no step runs.
  b2.socket.send("100");
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(b2.frames.length, 1);
  assert.equal(watch.status().match, undefined);
  assert.equal(watch.status().simulation.steps, 0);
  // A page can load twice.
  b2.socket.close();
  await b2.closed;
  const b3 = tab("b");
  assert.equal((await b3.frame()).tick, held.tick);
  const a2 = tab("a");
  const back = await a2.frame();
  assert.deepEqual([back.slot, back.tick, back.state], [0, held.tick, { card: "ace", count: 5 }]);
  const next = await a2.frame(({ tick }) => tick > held.tick);
  assert.equal(next.tick, held.tick + 1);
  assert.deepEqual(await changed(({ kept }) => kept), { kept: true, tick: held.tick });
  assert.deepEqual(notes, [`Kept the match at tick ${held.tick}.`]);
  await b3.frame(({ tick }) => tick > held.tick);

  // The step times use the ticks of the match.
  const { slowest, traffic } = watch.status().simulation;
  assert(slowest.every(({ tick }) => tick > held.tick));
  assert.deepEqual(
    traffic?.map(({ slot }) => slot),
    [0, 1],
  );
  // A trace of the kept match starts at the kept state and replays the ticks after the reload.
  a2.socket.send("1");
  await a2.frame(({ state }) => state.count === 6);
  const live = await post("live");
  assert.deepEqual([live.ok, live.startTick, live.keptTick], [true, held.tick, held.tick]);
  const tick = async (n: number) =>
    (await fetch(`http://127.0.0.1:${watch.port}/simwren-dev/tick?trace=${live.trace}&n=${n}`)).json();
  assert.equal((await tick(0)).expectedState.count, 5);
  assert.equal((await tick(live.ticks)).expectedState.count, 6);
  const replay = await post("replay", { trace: live.trace });
  assert.deepEqual([replay.ok, replay.ticks], [true, live.ticks]);

  // New rules run on the kept state. The open trace shows where they differ.
  await save("simwren.ts", project({ rule: "if (inputs[0] === 1) return { ...state, count: count + 10 };" }));
  const [a4, b4] = [tab("a"), tab("b")];
  const again = await a4.frame();
  assert.equal(again.state.count, 6);
  await b4.frame(({ tick }) => tick > again.tick);
  a4.socket.send("1");
  await b4.frame(({ state }) => state.count === 17);
  const changedRules = await post("replay", { trace: live.trace });
  assert.deepEqual([changedRules.code, changedRules.path], ["divergence", "$.count"]);

  // After the first step, a departure starts a new match as usual.
  a4.socket.close();
  const fresh = await b4.frame(({ state }) => state.count === 0);
  assert(fresh.tick < again.tick);
});

test("an unknown tab, a tab without a key and a missing tab each start a new match", {
  timeout: 90000,
}, async t => {
  const game = await start(t, { keepWaitMs: 60_000 });
  const { save, tab, changed, notes } = game;
  await play(game);
  await save("index.html", "<p>1</p>");
  const a = tab("a");
  assert.equal((await a.frame()).state.count, 5);
  // A new tab gets the third seat. It never sees the kept match, and the first tab gets a new one too.
  const stranger = tab("x");
  const first = await stranger.frame();
  assert.deepEqual([first.slot, first.tick, first.state.count], [2, 0, 0]);
  await a.frame(({ state }) => state.count === 0);
  assert.deepEqual(await changed(({ kept }) => !kept), { kept: false, reason: "another player joined" });
  // The late tab joins the new match.
  const b = tab("b");
  assert.equal((await b.frame()).state.count, 0);
  await b.frame(({ tick }) => tick > 1);

  // A script has no key, so the host cannot know it again.
  stranger.socket.close();
  await stranger.closed;
  const plain = tab();
  await plain.frame(({ tick }) => tick > 1);
  await save("index.html", "<p>2</p>");
  await changed(({ kept }) => !kept);
  assert.equal((await tab("a").frame()).tick, 0);
  assert.deepEqual(notes, [
    "Started a new match: another player joined.",
    "Started a new match: a player left or has no tab key.",
  ]);
});

test("a save during practice with a bot starts a new match at once", { timeout: 60000 }, async t => {
  // The match would wait a minute for the bot, longer than this test.
  const { save, tab, changed, notes } = await start(t, { keepWaitMs: 60_000 });
  const page = tab("a");
  assert.equal((await page.frame()).slot, 0);
  // A practice bot connects from the page of the player, so it has the same key with a mark.
  const bot = tab("a.extra");
  assert.equal((await bot.frame()).slot, 1);
  bot.socket.send("5");
  await page.frame(({ tick, state }) => tick > 0 && state.count === 5);
  await save("index.html", "<p>1</p>");
  assert.equal((await changed(() => true))?.kept, false);
  const practice = "Started a new match: a practice bot played. Use dev --bots to keep a match with bots.";
  assert.deepEqual(notes, [practice]);
  // The page is back in its seat and the match runs.
  const back = tab("a");
  const first = await back.frame(({ tick }) => tick > 0);
  assert.deepEqual([first.slot, first.state.count], [0, 0]);

  // A client without a key is another reason, also with a bot.
  await tab("a.extra").frame();
  await tab().frame();
  await back.frame(({ tick, connected }) => tick > 0 && connected.every(Boolean));
  await save("index.html", "<p>2</p>");
  await changed(() => true);
  assert.deepEqual(notes, [practice, "Started a new match: a player left or has no tab key."]);

  // The page closes before its bot. A save between the two does not give the page the seat of the bot.
  const page3 = tab("a");
  assert.equal((await page3.frame()).slot, 0);
  const bot3 = tab("a.extra");
  await bot3.frame();
  page3.socket.close();
  await bot3.frame(({ tick, connected }) => tick > 0 && !connected[0]);
  await save("index.html", "<p>3</p>");
  await changed(() => true);
  assert.equal(notes[2], practice);
  assert.equal((await tab("a").frame()).slot, 0);
});

test("a client without a key never joins a kept match, also in a free seat", { timeout: 60000 }, async t => {
  const { save, tab, changed, ...game } = await start(t);
  await play({ tab });
  await save("index.html", "<p>1</p>");
  const a = tab("a");
  await a.frame();
  const first = await tab().frame();
  assert.deepEqual([first.slot, first.tick, first.state.count], [2, 0, 0]);
  await changed(({ kept }) => !kept);
  assert.deepEqual(game.notes, ["Started a new match: another player joined."]);
});

test("a match waits a limited time for its players", { timeout: 60000 }, async t => {
  const game = await start(t, { keepWaitMs: 400 });
  const { save, tab, changed } = game;
  await play(game);
  await save("index.html", "<p>1</p>");
  await changed(({ kept }) => !kept);
  assert.deepEqual(game.notes, ["Started a new match: a player did not come back."]);
  const a = await tab("a").frame();
  assert.deepEqual([a.tick, a.state.count], [0, 0]);
});

test("a second save during the wait keeps the same match", { timeout: 60000 }, async t => {
  const game = await start(t);
  const { save, tab, changed, notes } = game;
  await play(game);
  await save("index.html", "<p>1</p>");
  const a = tab("a");
  const { tick } = await a.frame();
  await save("index.html", "<p>2</p>");
  assert.equal((await a.closed)[0], 1012);
  const [a2, b2] = [tab("a"), tab("b")];
  assert.deepEqual([(await a2.frame()).tick, (await b2.frame()).state.count], [tick, 5]);
  assert.deepEqual(await changed(({ kept }) => kept), { kept: true, tick });
  assert.equal(notes.length, 1);
});

test("a page of an earlier build does not end the wait, so the match survives its reload", {
  timeout: 60000,
}, async t => {
  const { save, tab, changed, watch, notes } = await start(t);
  const first = tab("a", 1);
  await first.frame();
  first.socket.send("5");
  await first.frame(({ state }) => state.count === 5);
  await save("index.html", "<p>1</p>");
  // The page of this build loads slowly. The next save replaces the room before the page connects.
  await save("index.html", "<p>2</p>");
  const old = tab("a", 2);
  const held = await old.frame();
  assert.deepEqual([held.slot, held.state.count], [0, 5]);
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(old.frames.length, 1);
  assert.equal(watch.status().match, undefined);
  // The page then learns about the new build and reloads.
  old.socket.close();
  await old.closed;
  const next = tab("a", 3);
  assert.deepEqual([(await next.frame()).tick, (await next.frame()).tick], [held.tick, held.tick + 1]);
  assert.deepEqual(await changed(() => true), { kept: true, tick: held.tick });
  assert.equal(notes.length, 1);
});

test("a save before the first step moves the match once more, and the old room cannot end it", {
  timeout: 60000,
}, async t => {
  const game = await start(t);
  const { save, tab, changed, notes } = game;
  await play(game);
  // Both players come back, but the first step of this room is an hour away.
  await save("simwren.ts", project({ tickMs: 3_600_000 }));
  const [a, b] = [tab("a"), tab("b")];
  const { tick } = await a.frame();
  await b.frame(({ connected }) => connected[0] === true && connected[1] === true);
  await save("simwren.ts", project());
  // The old room loses its players before the new one gets them.
  await Promise.all([a.closed, b.closed]);
  const [a2, b2] = [tab("a"), tab("b")];
  assert.equal((await a2.frame()).tick, tick);
  await b2.frame(frame => frame.tick > tick && frame.state.count === 5);
  assert.deepEqual(await changed(() => true), { kept: true, tick });
  assert.equal(notes.length, 1);
});

for (const cadence of ["", " cadence: { every: 3 },"])
  test(`a match that new rules cannot step without more players starts again,${cadence || " no cadence"}`, {
    timeout: 60000,
  }, async t => {
    const { save, tab, changed, notes } = await start(t);
    const a = tab("a");
    await a.frame();
    a.socket.send("5");
    await a.frame(({ tick, state }) => tick > 0 && state.count === 5);
    await save("simwren.ts", project({ extra: `requireFullRoom: true,${cadence}` }));
    const back = tab("a");
    await back.frame(({ tick, state }) => tick === 0 && state.count === 0);
    await changed(({ kept }) => !kept);
    assert.deepEqual(notes, ["Started a new match: the new rules wait for more players."]);
    // The next player starts the match as usual.
    await tab("b").frame();
    await tab("c").frame(({ tick }) => tick > 0);
  });

test("the wait for the players ends on time in a game with a long tick", { timeout: 60000 }, async t => {
  const game = await start(t, { keepWaitMs: 400 });
  await play(game);
  await game.save("simwren.ts", project({ tickMs: 3_600_000 }));
  await game.changed(({ kept }) => !kept);
  assert.deepEqual(game.notes, ["Started a new match: a player did not come back."]);
  assert.equal((await game.tab("a").frame()).tick, 0);
});

/** A room that waits for slot 0 of a kept match at tick 9. */
async function waitingRoom(
  t: TestContext,
  waitMs: number,
  {
    tickMs = 3_600_000,
    capture,
  }: { tickMs?: number; capture?: Parameters<typeof attachRoom<number, number>>[2] } = {},
) {
  const game: Game<number, number> = {
    slots: 1,
    tickMs,
    initial: () => 0,
    accepts: (value): value is number => value === 1,
    step: state => state + 1,
  };
  const room = createHost(game, {}, capture);
  const settled: (string | undefined)[] = [];
  const kept: KeptMatch = {
    tick: 9,
    state: () => 900,
    slots: [0],
    waitMs,
    returns: () => true,
    settled: reason => void settled.push(reason),
  };
  matchOf(room.server)?.keep(kept);
  t.after(() => {
    for (const socket of room.sockets.clients) socket.terminate();
    room.server.close();
  });
  room.server.listen(0, "127.0.0.1");
  await once(room.server, "listening");
  const address = room.server.address();
  assert(address && typeof address === "object");
  async function join() {
    const socket = new WebSocket(`ws://127.0.0.1:${(address as { port: number }).port}/play`);
    t.after(() => socket.terminate());
    const [data] = await once(socket, "message", { signal: t.signal });
    return { ...(JSON.parse(data.toString()) as { tick: number; state: number }), socket };
  }
  return { room, settled, join };
}

test("a kept match leaves out the capture of the author, and the next match has one", {
  timeout: 30000,
}, async t => {
  const errors = t.mock.method(console, "error", () => {});
  const captures: { args: unknown[]; states: number[] }[] = [];
  const { join } = await waitingRoom(t, 60_000, {
    tickMs: 10,
    // The capture of Seed Dash takes a room ID as an optional second value and refuses any other text.
    capture(...args: unknown[]) {
      const states: number[] = [];
      captures.push({ args, states });
      return { record: (_, state) => void states.push(state), finish() {} };
    },
  });
  const kept = await join();
  assert.equal(kept.tick, 9);
  const [data] = await once(kept.socket, "message");
  assert.equal(JSON.parse(data.toString()).tick, 10);
  assert.equal(captures.length, 0);
  // A departure ends the kept match. The next player starts a normal one.
  kept.socket.terminate();
  await once(kept.socket, "close");
  const fresh = await join();
  assert.equal(fresh.tick, 0);
  await once(fresh.socket, "message");
  assert.deepEqual(captures[0]?.args, [0]);
  assert.equal(captures[0]?.states[0], 1);
  assert.equal(errors.mock.callCount(), 0);
});

test("a player who comes back after the limit never resumes, even if the timer is late", {
  timeout: 30000,
}, async t => {
  const inTime = await waitingRoom(t, 60_000);
  assert.equal((await inTime.join()).tick, 9);
  const late = await waitingRoom(t, 60_000);
  const now = performance.now.bind(performance);
  t.mock.method(performance, "now", () => now() + 60_000);
  const { tick, state } = await late.join();
  assert.deepEqual([tick, state, late.settled], [0, 0, ["a player did not come back"]]);
});

test("the wait ends with the return of the players, a restart and the end of the room", {
  timeout: 30000,
}, async t => {
  const waitMs = 1500;
  const [back, restarted, closed, control] = await Promise.all(
    Array.from({ length: 4 }, () => waitingRoom(t, waitMs)),
  );
  assert(back && restarted && closed && control);
  // The first snapshot proves that the player came back in time.
  assert.equal((await back.join()).tick, 9);
  assert.equal(matchOf(restarted.room.server)?.restart(), true);
  closed.room.server.close();
  while (!control.settled.length) await new Promise(resolve => setTimeout(resolve, 20));
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.deepEqual([back.settled, restarted.settled, closed.settled], [[], [], []]);
});

const failure = /^Started a new match: the new rules failed on the kept state during /;
const cases: [name: string, parts: Parts, note: RegExp][] = [
  [
    "a changed shape",
    { initial: "count: 0, extra: { lives: 3 }" },
    /^Started a new match: \$\.extra\.lives changed in the initial state\.$/,
  ],
  [
    "another number of seats",
    { slots: 4 },
    /^Started a new match: the number of seats changed from 3 to 4\.$/,
  ],
  [
    "a custom host",
    { createHost: "custom" },
    /^Started a new match: the host of this project cannot keep a match\.$/,
  ],
  [
    "a rule that throws on the kept state",
    { rule: 'if (count === 5) throw new Error("no five");' },
    new RegExp(`${failure.source}tick\\.\nError: no five\nat .*simwren\\.ts`),
  ],
  [
    "a view that throws on the kept state",
    { view: 'if (state.count === 5) throw new Error("no view");' },
    new RegExp(`${failure.source}roster reset\\.\nError: no view\nat .*simwren\\.ts`),
  ],
  [
    "an initial state that is not JSON",
    { initial: "count: 0, extra: { bad: Number.NaN }" },
    /^Started a new match: the initial states cannot be compared\.$/,
  ],
];
for (const [name, parts, note] of cases)
  test(`${name} starts a new match with a reason`, { timeout: 60000 }, async t => {
    const game = await start(t);
    const { watch, save, tab, notes, until, changed, post } = game;
    await play(game);
    await save("simwren.ts", project(parts));
    if (parts.createHost) {
      await changed(({ kept }) => !kept);
      assert.equal(watch.status().keepMatch, undefined);
      assert.equal((await post("restart")).ok, false);
    } else {
      const [a, b] = [tab("a"), tab("b")];
      await a.frame(({ tick, state }) => tick > 0 && state.count === 0);
      await b.frame(({ tick, state }) => tick > 0 && state.count === 0);
      if (!watch.status().match) await until(status => status.match !== undefined);
      // The new match works, so the room has not failed.
      assert.equal(watch.status().room.ok, true);
      a.socket.send("1");
      await b.frame(({ state }) => state.count === 1);
    }
    assert.equal(notes.length, 1);
    assert.match(notes[0] ?? "", note);
    assert.equal(watch.status().match?.kept, false);
  });

test("a failed match, a state that is not JSON and an idle room are not kept", {
  timeout: 90000,
}, async t => {
  const game = await start(t);
  const { save, tab, notes, watch } = game;
  await save("simwren.ts", project({ rule: 'if (count === 7) throw new Error("seven");' }));
  // Nobody played, so there is nothing to say.
  assert.deepEqual([notes, watch.status().match], [[], undefined]);
  const { a } = await play(game);
  a.socket.send("2");
  assert.equal((await a.closed)[0], 1011);
  const infinite = "if (count === 5) return { ...state, count, extra: { bad: Infinity } };";
  await save("simwren.ts", project({ rule: infinite }));
  assert.equal((await tab("a").frame()).tick, 0);
  const b = tab("b");
  await b.frame();
  b.socket.send("5");
  await b.frame(({ state }) => state.count === 5);
  await save("simwren.ts", project());
  assert.equal((await tab("a").frame()).tick, 0);
  assert.deepEqual(notes, [
    "Started a new match: the last match stopped with an error.",
    "Started a new match: the state is not plain JSON at $.extra.bad: expected a JSON value with finite numbers.",
  ]);
});

test("rules that also fail from the start stop the room as usual", { timeout: 60000 }, async t => {
  const game = await start(t);
  const { save, tab, watch, notes, until, post, reports } = game;
  await play(game);
  await save("simwren.ts", project({ rule: 'if (count >= 0) throw new Error("always");' }));
  const [a, b] = [tab("a"), tab("b")];
  assert.deepEqual([(await a.closed)[0], (await b.closed)[0]], [1011, 1011]);
  if (watch.status().room.ok) await until(status => !status.room.ok);
  assert.equal(notes.length, 1);
  assert.equal(reports.filter(report => !report.ok && report.code === "room").length, 1);
  const { nextStep, ...refused } = await post("restart");
  assert.deepEqual(refused, { ok: false, code: "room", reason: "The match cannot restart." });
  assert.match(nextStep, /save it/);
});

test("the restart route starts a new match for the same players, also during the wait", {
  timeout: 60000,
}, async t => {
  const game = await start(t);
  const { save, tab, post, change, notes } = game;
  const { a, b } = await play(game);
  assert.deepEqual(await post("restart"), { ok: true });
  for (const player of [a, b]) await player.frame(({ state }) => state.count === 0);
  a.socket.send("4");
  await b.frame(({ state }) => state.count === 4);
  await save("index.html", "<p>1</p>");
  const a2 = tab("a");
  assert.equal((await a2.frame()).state.count, 4);
  assert.deepEqual(await post("restart"), { ok: true });
  await a2.frame(({ tick, state }) => tick > 0 && state.count === 0);
  assert.deepEqual([change(), notes], [undefined, []]);
});

test("without --keep-match a reload starts a new match and there is no restart route", {
  timeout: 60000,
}, async t => {
  const game = await start(t, { keepMatch: false });
  const { save, tab, watch, notes, post } = game;
  await play(game);
  await save("index.html", "<p>1</p>");
  const a = await tab("a").frame();
  assert.deepEqual([a.tick, a.state.count], [0, 0]);
  assert.deepEqual([notes, watch.status().match, watch.status().keepMatch], [[], undefined, undefined]);
  assert.equal((await post("restart")).code, "route");
});

test("dev --keep-match needs the overlay and names the kept match after each reload", {
  timeout: 90000,
}, async t => {
  const { cwd, bin, run, write } = fixture(t);
  assert.match(run(["dev", "--help"]).result.help, /--keep-match/);
  assert.match(run(["dev", "--keep-match", "--no-overlay"], 2).result.nextStep, /Remove --no-overlay/);
  write("simwren.ts", project());
  write("client.ts", "export {};\n");
  const { child, exited, port, until, waitForStderr } = await startDev(t, cwd, bin, ["--keep-match"]);
  const sockets: WebSocket[] = [];
  const join = async () => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/play?simwren-tab=a`);
    sockets.push(socket);
    for (;;) {
      const [data] = await once(socket, "message", { signal: t.signal });
      if (JSON.parse(data.toString()).tick > 2) return;
    }
  };
  try {
    await join();
    write("index.html", "<p>1</p>");
    await until(({ generation }) => generation === 2);
    await join();
    await waitForStderr(/Reloaded build 2\.\nKept the match at tick \d+\.\n/);
    write("simwren.ts", project({ initial: "count: 0, extra: [] as string[]" }));
    await waitForStderr(
      /Reloaded build 3\.\nStarted a new match: \$\.extra changed in the initial state\.\n/,
    );
  } finally {
    for (const socket of sockets) socket.terminate();
    child.kill("SIGTERM");
    await exited;
  }
});
