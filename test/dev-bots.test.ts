import assert from "node:assert/strict";
import { once } from "node:events";
import { cpSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import test, { type TestContext } from "node:test";
import { WebSocket } from "ws";

import type { PrivateGame, Snapshot } from "../src/game.ts";
import type { Project } from "../src/project.ts";
import { createHost } from "../src/server/host.ts";
import {
  canRecordMatch,
  fillSeats,
  heartbeat,
  observeSteps,
  retainMatch,
  SeatBotsError,
} from "../src/server.ts";
import { startDev } from "./dev-process.ts";
import { linkedFixture as fixture } from "./project-fixture.ts";
import { skipCompile } from "./watch-fixture.ts";

type Host = ReturnType<typeof createHost>;

/** Keep every frame, so a test can compare the bytes and their order. */
function player(t: TestContext, port: number, autoPong = true) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/play`, { autoPong });
  t.after(() => socket.terminate());
  const frames: string[] = [];
  const closed = once(socket, "close");
  socket.on("message", data => frames.push(data.toString()));
  let next = 0;
  async function until<State>(match: (frame: Snapshot<State>) => boolean): Promise<Snapshot<State>> {
    for (;;) {
      while (next < frames.length) {
        const frame = JSON.parse(frames[next++] as string);
        if (match(frame)) return frame;
      }
      await Promise.race([
        once(socket, "message", { signal: t.signal }),
        closed.then(([code]) => assert.fail(`Socket closed with ${code}.`)),
      ]);
    }
  }
  return { socket, frames, closed, until };
}

async function listen(t: TestContext, host: Host) {
  t.after(() => {
    for (const socket of host.sockets.clients) socket.terminate();
    host.sockets.close();
    host.server.close();
  });
  host.server.listen(0, "127.0.0.1");
  await once(host.server, "listening");
  const address = host.server.address();
  assert(address && typeof address === "object");
  return address.port;
}

/** Each accepted command adds to the total of its slot. A slot sees only its own total. */
const totals: PrivateGame<{ total: number[] }, number, { own: number[] }> = {
  slots: 3,
  tickMs: 10,
  requireFullRoom: true,
  initial: () => ({ total: [0, 0, 0] }),
  accepts: (value): value is number => typeof value === "number",
  legal: (_state, slot, input) => input === slot + 1,
  view: ({ total }, slot) => ({ own: [total[slot] ?? 0] }),
  step: ({ total }, inputs) => ({ total: total.map((n, slot) => n + (inputs[slot] ?? 0)) }),
};

for (const requireFullRoom of [false, true])
  test(`a host without bots sends the same frames, requireFullRoom ${requireFullRoom}`, {
    timeout: 10000,
  }, async t => {
    const port = await listen(t, createHost({ ...totals, slots: 2, requireFullRoom }, {}));
    const frame = (slot: number, connected: boolean[], own: number, tick: number, ack: number) =>
      JSON.stringify({ slot, connected, state: { own: [own] }, tick, ack });
    const a = player(t, port);
    if (requireFullRoom) {
      // The room waits for the second player and ignores commands.
      await a.until(() => true);
      a.socket.send("1");
      await a.until(({ ack }) => ack === 1);
      await a.until(() => a.frames.length >= 5);
      for (const text of a.frames) assert.equal(text, frame(0, [true, false], 0, 0, JSON.parse(text).ack));
    } else {
      await a.until(({ tick }) => tick === 2);
      assert.deepEqual(
        a.frames.slice(0, 3),
        [0, 1, 2].map(tick => frame(0, [true, false], 0, tick, 0)),
      );
    }
    const b = player(t, port);
    await b.until(({ tick }) => tick === 2);
    assert.deepEqual(
      b.frames.slice(0, 3),
      [0, 1, 2].map(tick => frame(1, [true, true], 0, tick, 0)),
    );
    b.socket.send("2");
    const applied = await b.until<{ own: number[] }>(({ state }) => state.own[0] === 2);
    assert.equal(JSON.stringify(applied), frame(1, [true, true], 2, applied.tick ?? -1, 1));
  });

test("bots play the empty seats, give way to browsers and rest in an empty room", {
  timeout: 10000,
}, async t => {
  const calls: { slot: number; view: unknown; tick: number }[] = [];
  const host = createHost(totals, {});
  fillSeats(
    host.server,
    [0, 1, 2].map(slot => (view: unknown, tick: number) => {
      calls.push({ slot, view: structuredClone(view), tick });
      // An edit must not reach the room, because the view is a copy.
      (view as { own: number[] }).own[0] = 1000;
      // The rules reject the command of another slot. They ignore null.
      return slot === 2 ? (tick === 1 ? 1 : tick === 2 ? null : 3) : slot + 1;
    }),
  );
  const port = await listen(t, host);
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.deepEqual(calls, []);

  const a = player(t, port);
  const first = await a.until(() => true);
  assert.deepEqual([first.slot, first.tick, first.connected], [0, 0, [true, true, true]]);
  a.socket.send("1");
  const scored = await a.until<{ own: number[] }>(({ state }) => state.own[0] === 1);
  await a.until(({ tick }) => (tick ?? 0) >= Math.max(5, scored.tick ?? 0));
  assert.deepEqual(new Set(calls.map(({ slot }) => slot)), new Set([1, 2]));
  assert.deepEqual(
    calls.filter(({ slot }) => slot === 1).slice(0, 3),
    [0, 1, 2].map(n => ({ slot: 1, view: { own: [n * 2] }, tick: n + 1 })),
  );
  assert.deepEqual(
    calls
      .filter(({ slot }) => slot === 2)
      .slice(0, 4)
      .map(({ view }) => view),
    [0, 0, 0, 3].map(n => ({ own: [n] })),
  );

  // The second browser takes the lowest free seat. The match starts again.
  calls.length = 0;
  const b = player(t, port);
  const joined = await b.until(() => true);
  assert.deepEqual([joined.slot, joined.tick], [1, 0]);
  const start = calls.length;
  await b.until(({ tick }) => (tick ?? 0) >= 3);
  assert.deepEqual(new Set(calls.slice(start).map(({ slot }) => slot)), new Set([2]));

  // The bot of slot 0 replaces the first browser.
  a.socket.close();
  await b.until(({ tick }) => tick === 0);
  await b.until(({ tick, connected }) => (tick ?? 0) >= 2 && connected.every(Boolean));
  assert(calls.some(({ slot, tick }) => slot === 0 && tick === 1));

  // The room can give the first seat to the bot while the socket of the first browser still closes.
  const left = [...host.sockets.clients].map(remote => once(remote, "close"));
  assert(left.length);
  b.socket.close();
  await Promise.all(left);
  const rested = calls.length;
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(calls.length, rested);
});

test("a bot takes the seat of a silent browser", { timeout: 10000 }, async t => {
  t.mock.property(heartbeat, "ms", 100);
  const host = createHost(totals, {});
  const played: number[] = [];
  fillSeats(
    host.server,
    [0, 1, 2].map(slot => () => {
      played.push(slot);
      return null;
    }),
  );
  const port = await listen(t, host);
  const live = player(t, port);
  await live.until(() => true);
  const silent = player(t, port, false);
  assert.equal((await silent.until(() => true)).slot, 1);
  // Check when the server drops the seat. The browser can see the close after the next bot turn.
  const held = [...host.sockets.clients][1];
  assert(held);
  played.length = 0;
  await once(held, "close");
  assert(!played.includes(1));
  assert.equal((await silent.closed)[0], 1006);
  const { connected } = await live.until(() => played.includes(1));
  assert.deepEqual(connected, [true, true, true]);
});

test("a bot that throws stops only its room", { timeout: 10000 }, async t => {
  const errors = t.mock.method(console, "error", () => {});
  const host = createHost(totals, {});
  const fail = () => {
    throw new Error("private bot detail");
  };
  fillSeats(host.server, [fail, () => null, fail]);
  const port = await listen(t, host);
  const a = player(t, port);
  const [code, reason] = await a.closed;
  assert.deepEqual([code, reason.toString()], [1011, "Game failed"]);
  assert.equal((await player(t, port).closed)[0], 1011);
  assert.deepEqual(
    errors.mock.calls.map(call => call.arguments),
    [["Room failed during tick at tick 0. Check game callbacks and restart the affected host."]],
  );
});

test("a dev observer gets the error of each game callback and the host prints nothing", {
  timeout: 10000,
}, async t => {
  const errors = t.mock.method(console, "error", () => {});
  const thrown = new Error("private rules detail");
  const fail = () => {
    throw thrown;
  };
  for (const [broken, operation] of [
    [{ step: fail }, "tick"],
    [{ legal: fail }, "message"],
    [{ view: fail }, "roster reset"],
  ] as const) {
    const host = createHost({ ...totals, slots: 1, ...broken }, {});
    const failures: [string, unknown][] = [];
    observeSteps(host.server, {
      step() {},
      idle() {},
      failed: (...failure) => failures.push(failure),
    });
    const a = player(t, await listen(t, host));
    a.socket.on("open", () => a.socket.send("1"));
    assert.equal((await a.closed)[0], 1011);
    assert.equal(failures.length, 1);
    assert.match(failures[0]?.[0] ?? "", new RegExp(`^Room failed during ${operation} at tick \\d+\\.$`));
    assert.equal(failures[0]?.[1], thrown);
  }
  assert.equal(errors.mock.callCount(), 0);
});

test("a dev observer gets each match from its start and each complete tick", { timeout: 10000 }, async t => {
  // This view fails on the state after the second command, so that tick is complete.
  const thrown = new Error("private view detail");
  const host = createHost(
    {
      ...totals,
      slots: 1,
      initial: () => ({ total: [0] }),
      view: (state: { total: number[] }) => {
        if (state.total[0] === 2) throw thrown;
        return { own: state.total };
      },
    },
    {},
  );
  const events: unknown[][] = [];
  observeSteps(host.server, {
    step() {},
    idle() {},
    failed: reason => events.push(["failed", reason]),
    matchStarted: (state, tickMs) => events.push(["started", structuredClone(state), tickMs]),
    matchStepped: (inputs, state) => events.push(["stepped", ...structuredClone([inputs, state])]),
  });
  assert(canRecordMatch(host.server));
  const port = await listen(t, host);
  const a = player(t, port);
  await a.until(({ tick }) => tick === 2);
  assert.deepEqual(events.slice(0, 3), [
    ["started", { total: [0] }, 10],
    ["stepped", [null], { total: [0] }],
    ["stepped", [null], { total: [0] }],
  ]);
  // An empty room starts no match, so the last one stays available.
  const [remote] = host.sockets.clients;
  assert(remote);
  const left = once(remote, "close");
  a.socket.close();
  await left;
  assert.equal(events.filter(([name]) => name === "started").length, 1);

  const b = player(t, port);
  await b.until(() => true);
  assert.equal(events.filter(([name]) => name === "started").length, 2);
  b.socket.send("1");
  await b.until<{ own: number[] }>(({ state }) => state.own[0] === 1);
  b.socket.send("1");
  assert.equal((await b.closed)[0], 1011);
  assert.deepEqual(events.at(-2), ["stepped", [1], { total: [2] }]);
  assert.match(String(events.at(-1)?.[1]), /^Room failed during tick at tick \d+\.$/);
});

test("only a room that starts a match for each roster can be recorded", async t => {
  const custom = createServer();
  assert.equal(canRecordMatch(custom), false);
  const host = createHost(totals, {});
  await listen(t, host);
  assert.equal(canRecordMatch(host.server), true);
  retainMatch(host.server);
  assert.equal(canRecordMatch(host.server), false);
});

test("fillSeats needs one bot function per slot and a room that supports it", async t => {
  const host = createHost(totals, {});
  await listen(t, host);
  const bot = () => null;
  for (const bots of [undefined, [], [bot, bot], [bot, bot, bot, bot], [bot, bot, 1], Array(3)])
    assert.throws(() => fillSeats(host.server, bots as (typeof bot)[] | undefined), SeatBotsError);
  assert.throws(() => fillSeats(createServer(), [bot]), /does not support bots/);
  fillSeats(host.server, [bot, bot, bot]);
});

test("one player finishes Beacon Link with its bot through a custom host", { timeout: 10000 }, async t => {
  type State = { match: string; score: number; targets: string[] | null };
  const url = new URL("../docs/pilot/game/simwren.ts", import.meta.url).href;
  const { default: project }: { default: Project } = await import(url);
  // The game loads the built SDK, so this also covers two copies of the server module.
  const host = project.createHost({});
  fillSeats(host.server, project.bots);
  const a = player(t, await listen(t, host));
  for (const score of [0, 1, 2]) {
    const { state } = await a.until<State>(frame => frame.state.score === score);
    assert.notEqual(state.match, "offline");
    a.socket.send(JSON.stringify({ match: state.match, stage: score, direction: state.targets?.[0] }));
  }
  assert.equal((await a.until<State>(({ state }) => state.score === 3)).state.targets, null);
});

test("dev --bots plays the starter in one tab, survives a bad bot and returns after reloads", {
  timeout: 60000,
}, async t => {
  type State = { match: string; step: number; lights: number; turn: number };
  const { cwd, file, bin, run, write } = fixture(t);
  for (const name of ["game.ts", "simwren.ts", "client.ts", "index.html"])
    cpSync(`templates/starter/${name}`, file(name));
  const starter = readFileSync(file("simwren.ts"), "utf8");
  const replace = (from: string, to: string) => {
    assert(starter.includes(from));
    return starter.replace(from, to);
  };
  const missing = replace("  ...project,", "  ...project,\n  bots: undefined,");
  const mismatched = replace("  ...project,", "  ...project,\n  bots: [() => null],");
  const throwing = replace("(state.turn === 1 ?", "(state.lights < 11 ? fail() : state.turn === 1 ?").concat(
    '\nfunction fail(): never { throw new Error("private bot detail"); }\n',
  );

  write("simwren.ts", missing);
  const { result } = run(["dev", "--bots", "--port", "0"], 1);
  assert.equal(result.code, "project");
  assert.match(result.reason, /does not expose its bots/);
  assert.match(result.nextStep, /--bots/);

  write("simwren.ts", starter);
  const { child, exited, port, until, waitForStderr } = await startDev(t, cwd, bin, ["--bots"]);
  // The starter compiled. Node runs the sources, so the reloads do not need the output.
  skipCompile({ file, write });
  try {
    /** Take one light in slot 0 and wait until the bot answers. */
    async function play() {
      const tab = player(t, port);
      const { slot, connected, state } = await tab.until<State>(() => true);
      assert.deepEqual([slot, connected, state.lights], [0, [true, true], 11]);
      tab.socket.send(JSON.stringify({ match: state.match, step: state.step, take: 1 }));
      return tab;
    }
    const answered = ({ state }: Snapshot<State>) => state.lights === 9 && state.turn === 0;
    const first = await play();
    await first.until(answered);

    // A reload to bots that do not fit keeps the room. Its bot still plays.
    write("simwren.ts", mismatched);
    const refused = await until(status => !status.building && !status.build.ok);
    assert(!refused.build.ok);
    assert.equal(refused.build.code, "project");
    assert.match(refused.build.reason ?? "", /one bot function for each of its 2 slots/);
    assert.equal(refused.generation, 1);
    assert.equal(first.socket.readyState, WebSocket.OPEN);

    write("simwren.ts", throwing);
    await until(status => status.generation === 2);
    assert.equal((await first.closed)[0], 1012);
    const second = await play();
    assert.equal((await second.closed)[0], 1011);
    // The author needs the cause and the line. Later pages get the same status.
    const { room, build } = await until(status => !status.room.ok);
    assert.equal(build.ok, true);
    assert.equal(room.code, "room");
    assert.match(room.reason ?? "", /^Room failed during tick at tick \d+\.$/);
    assert.match(room.message ?? "", /^Error: private bot detail\nat fail \(\.\/simwren\.ts:\d+:\d+\)$/);
    const stderr = await waitForStderr(/Room failed during tick at tick \d+\. Fix the game code and save/);
    assert.match(stderr, /Error: private bot detail\nat fail \(\.\/simwren\.ts:\d+:\d+\)\n/);
    assert.equal(child.exitCode, null);

    write("simwren.ts", starter);
    const fixed = await until(status => status.generation === 3);
    assert.deepEqual(fixed.room, { ok: true });
    await (await play()).until(answered);
    child.kill("SIGTERM");
    assert.deepEqual(await exited, [0, null]);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await exited;
  }
});
