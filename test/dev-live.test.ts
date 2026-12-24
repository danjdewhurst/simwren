import assert from "node:assert/strict";
import { once } from "node:events";
import test, { type TestContext } from "node:test";
import { WebSocket } from "ws";
import { host, skipCompile } from "./watch-fixture.ts";

// A live match with a random id, like the starter. Replay must start from the recorded state.
// The rules are in simwren.ts, because the fixture reloads only that module.
const project = (
  rule = "",
  createHost = "files => createHost(live, files)",
) => `import type { Game } from "simwren";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { WebSocketServer } from "ws";
import { defineProject } from "simwren/project";
import { createHost } from "simwren/server";
const game: Game<{ match: string; count: number }, number> = {
  slots: 2,
  tickMs: 20,
  initial: () => ({ match: "offline", count: 0 }),
  accepts: (value): value is number => value === 1 || value === 2,
  step(state, inputs) {
    const count = state.count + (inputs[0] ?? 0) + (inputs[1] ?? 0);
    ${rule}
    return { ...state, count };
  },
};
const project = defineProject(game, {
  gameId: "live",
  rulesRevision: "1",
  bots: [() => null, () => null],
  maxTicks: 1,
  done: () => true,
});
const live = { ...game, initial: () => ({ ...game.initial(), match: randomUUID() }) };
const custom = () => {
  const server = createServer((_req, res) => void res.end("custom"));
  return { server, sockets: new WebSocketServer({ server, path: "/play" }) };
};
void [live, custom, createHost];
export default { ...project, createHost: ${createHost} } as typeof project;
`;

function start(t: TestContext) {
  return host(t, { replay: async (current, trace) => ({ ...current.replay(trace) }) }, fixture => {
    skipCompile(fixture);
    fixture.write("simwren.ts", project());
  });
}

function requests(port: number) {
  const base = `http://127.0.0.1:${port}/simwren-dev/`;
  const post = async (path: string, body: unknown = {}) =>
    (
      await fetch(base + path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      })
    ).json();
  const tick = async (trace: string, n: number) => (await fetch(`${base}tick?trace=${trace}&n=${n}`)).json();
  /** Read every recorded tick of an open match. */
  const ticks = async (trace: string, last: number) =>
    Promise.all(Array.from({ length: last + 1 }, (_, n) => tick(trace, n)));
  return { post, ticks };
}

async function join(t: TestContext, port: number) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/play`);
  t.after(() => socket.terminate());
  const closed = once(socket, "close");
  type Frame = { slot: number; tick: number; state: { match: string; count: number } };
  const frames: Frame[] = [];
  socket.on("message", data => frames.push(JSON.parse(data.toString())));
  async function until(match: (frame: Frame) => boolean) {
    for (let next = 0; ; next++) {
      while (next >= frames.length) await once(socket, "message", { signal: t.signal });
      const frame = frames[next] as Frame;
      if (match(frame)) return frame;
    }
  }
  await until(() => true);
  return { socket, closed, until };
}

test("dev opens the current match, and a new roster or a reload starts a new recording", {
  timeout: 30000,
}, async t => {
  const { watch, write, until } = await start(t);
  const { post, ticks } = requests(watch.port);
  assert.equal((await post("live")).reason, "No match has started.");

  const a = await join(t, watch.port);
  a.socket.send("1");
  await a.until(({ state }) => state.count === 1);
  a.socket.send("2");
  const { state } = await a.until(({ state }) => state.count === 3);
  const first = await post("live");
  assert.deepEqual(
    [first.ok, first.gameId, first.rulesRevision, first.startTick, first.failed, first.stopped],
    [true, "live", "1", 0, undefined, undefined],
  );
  const recorded = await ticks(first.trace, first.ticks);
  assert.deepEqual(recorded[0].expectedState, { match: state.match, count: 0 });
  assert.equal(recorded[0].inputs, null);
  const played = recorded.filter(({ inputs }) => inputs?.some(Boolean));
  assert.deepEqual(
    played.map(({ inputs, expectedState, changes }) => [inputs, expectedState.count, changes]),
    [
      [[1, null], 1, ["$.count"]],
      [[2, null], 3, ["$.count"]],
    ],
  );
  const replay = await post("replay", { trace: first.trace });
  assert.deepEqual([replay.ok, replay.ticks, replay.ran.generation], [true, first.ticks, 1]);

  // The second player starts a new match, so its recording starts again too.
  const b = await join(t, watch.port);
  const joined = await b.until(({ tick }) => tick > 0);
  const second = await post("live");
  assert.equal(second.startTick, 0);
  const [restart] = await ticks(second.trace, 0);
  assert.deepEqual(restart.expectedState, { match: joined.state.match, count: 0 });
  assert.notEqual(joined.state.match, state.match);

  // The last match stays open to the debugger when every player leaves.
  a.socket.close();
  await a.closed;
  const alone = await b.until(({ state }) => state.match !== joined.state.match);
  b.socket.send("1");
  const end = await b.until(({ state }) => state.match === alone.state.match && state.count === 1);
  b.socket.close();
  await b.closed;
  const last = await post("live");
  assert.equal(last.ok, true);
  assert(last.ticks >= end.tick, `${last.ticks} of ${end.tick} ticks`);
  const kept = await ticks(last.trace, last.ticks);
  assert.deepEqual(kept[0].expectedState, { match: alone.state.match, count: 0 });
  assert.deepEqual(kept.at(-1).expectedState, { match: alone.state.match, count: 1 });

  // A reload drops the recording. The first copy stays open and replays with the new rules.
  write("simwren.ts", project("if (count === 3) return { ...state, count: 30 };"));
  await until(status => status.generation === 2);
  assert.equal((await post("live")).reason, "No match has started.");
  const changed = await post("replay", { trace: first.trace });
  const tick = recorded.findIndex(({ expectedState }) => expectedState.count === 3);
  assert.deepEqual(
    [changed.code, changed.tick, changed.path, changed.expected, changed.actual],
    ["divergence", tick, "$.count", 3, 30],
  );
});

test("a match that the rules stopped opens up to its last complete tick", { timeout: 30000 }, async t => {
  const { watch, write, until } = await start(t);
  const { post, ticks } = requests(watch.port);
  write("simwren.ts", project('if (count === 3) throw new Error("three");'));
  await until(status => status.generation === 2);
  const a = await join(t, watch.port);
  a.socket.send("1");
  await a.until(({ state }) => state.count === 1);
  a.socket.send("2");
  assert.equal((await a.closed)[0], 1011);
  const opened = await post("live");
  assert.equal(opened.ok, true);
  // The error names the tick before the step that failed.
  assert.equal(opened.failed.reason, `Room failed during tick at tick ${opened.ticks}.`);
  assert.match(opened.failed.message, /^Error: three\nat .*simwren\.ts/);
  assert.equal((await ticks(opened.trace, opened.ticks)).at(-1).expectedState.count, 1);
  assert.equal((await post("replay", { trace: opened.trace })).ok, true);
  // A refused join does not replace the recording.
  const late = new WebSocket(`ws://127.0.0.1:${watch.port}/play`);
  assert.equal((await once(late, "close"))[0], 1011);
  assert.equal((await post("live")).trace, opened.trace);
});

test("a match that cannot start reports its error and hides the previous match", {
  timeout: 30000,
}, async t => {
  const { watch, write, until } = await start(t);
  const { post } = requests(watch.port);
  // The host calls initial() once before the first join.
  const failing = (call: number) => `files => {
    let calls = 0;
    const initial = () => {
      if (++calls === ${call}) throw new Error("no start");
      return live.initial();
    };
    return createHost({ ...live, initial }, files);
  }`;
  async function assertFailed() {
    const refused = new WebSocket(`ws://127.0.0.1:${watch.port}/play`);
    assert.equal((await once(refused, "close"))[0], 1011);
    const { reason, ...rest } = await post("live");
    assert.match(
      reason,
      /^The match did not start\. Room failed during roster reset at tick \d+\. Error: no start\n/,
    );
    assert.deepEqual(rest, {
      ok: false,
      code: "room",
      nextStep: "Fix the game code and save it to start a new match.",
    });
  }
  write("simwren.ts", project("", failing(2)));
  await until(status => status.generation === 2);
  await assertFailed();
  write("simwren.ts", project("", failing(3)));
  await until(status => status.generation === 3);
  const a = await join(t, watch.port);
  await a.until(({ tick }) => tick === 2);
  assert.equal((await post("live")).ok, true);
  await assertFailed();
});

test("a value that breaks the recorder does not stop the match", { timeout: 30000 }, async t => {
  const { watch, write, until } = await start(t);
  const { post } = requests(watch.port);
  // The proxy throws a revoked proxy, so even `instanceof` on the error throws. The view hides it.
  const hostile = `if (count === 1) {
      const trap = () => {
        const { proxy, revoke } = Proxy.revocable({}, {});
        revoke();
        throw proxy;
      };
      return { ...state, count, hidden: new Proxy({}, { ownKeys: trap }) };
    }`;
  const view = "view: ({ match, count }: { match: string; count: number }) => ({ match, count })";
  write("simwren.ts", project(hostile, `files => createHost({ ...live, ${view} }, files)`));
  await until(status => status.generation === 2);
  const a = await join(t, watch.port);
  a.socket.send("1");
  await a.until(({ state }) => state.count === 1);
  a.socket.send("1");
  await a.until(({ state }) => state.count === 2);
  const answer = await post("live");
  assert.deepEqual(
    [answer.code, answer.reason],
    ["recording", "The match holds a value that cannot be recorded."],
  );
  assert.equal(watch.status().room.ok, true);
});

test("a project with its own server gets an explanation, not an error", { timeout: 30000 }, async t => {
  const { watch, write, until } = await start(t);
  const { post } = requests(watch.port);
  write("simwren.ts", project("", "custom"));
  await until(status => status.generation === 2);
  assert.equal(await (await fetch(`http://127.0.0.1:${watch.port}/`)).text(), "custom");
  assert.deepEqual(await post("live"), {
    ok: false,
    code: "recording",
    reason: "The host of this project does not record matches.",
    nextStep: "Use createHost from the current SDK in simwren.ts, or open a trace file.",
  });
});
