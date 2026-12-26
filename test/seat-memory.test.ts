import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import type { IncomingMessage } from "node:http";
import test, { type TestContext } from "node:test";
import { WebSocket } from "ws";
import { seatName } from "../src/devtools/model.ts";
import { reserveMs, seatMemory } from "../src/devtools/seat-memory.ts";
import { entry } from "./project-fixture.ts";
import { host, skipCompile } from "./watch-fixture.ts";

/** A room of `slots` seats without a server. The clock moves only when a test moves it. */
function room(slots: number) {
  let time = 0;
  const memory = seatMemory(() => time);
  let players = Array<WebSocket | null>(slots).fill(null);
  return {
    wait(ms: number) {
      time += ms;
    },
    join(key?: string) {
      const request = { url: `/play${key ? `?simwren-tab=${key}` : ""}` } as IncomingMessage;
      memory.readKey(request);
      assert.equal(request.url, "/play");
      const socket = Object.assign(new EventEmitter(), { readyState: WebSocket.OPEN }) as WebSocket;
      const free = players.flatMap((player, slot) => (player ? [] : [slot]));
      const slot = memory.choose(free, socket, request);
      if (slot !== undefined) {
        assert(free.includes(slot));
        players[slot] = socket;
      }
      return {
        slot,
        leave() {
          Object.assign(socket, { readyState: WebSocket.CLOSED });
          if (slot !== undefined && players[slot] === socket) players[slot] = null;
          socket.emit("close");
        },
      };
    },
    reserve: memory.reserve,
    /** Replace the room like the dev host. The old sockets close later. */
    reload(next = slots) {
      memory.reserve();
      const old = players;
      players = Array<WebSocket | null>(next).fill(null);
      for (const socket of old) socket?.emit("close");
    },
  };
}

test("each tab gets its seat back after a reload, in any order", () => {
  const { join, reload } = room(3);
  for (const [slot, key] of ["a", "b", "c"].entries()) assert.equal(join(key).slot, slot);
  for (const order of ["cab", "bca", "cba"]) {
    reload();
    for (const key of order) assert.equal(join(key).slot, "abc".indexOf(key));
  }
});

test("a seat waits three seconds for its tab, and only for a tab that was connected", () => {
  const { join, reload, wait } = room(2);
  join("a");
  const b = join("b");
  reload();
  wait(reserveMs - 1);
  // A full room refuses a new tab and a client without a key. Both seats still wait.
  assert.equal(join("new").slot, undefined);
  assert.equal(join().slot, undefined);
  assert.equal(join("a").slot, 0);
  wait(1);
  assert.equal(join("new").slot, 1);
  assert.equal(b.slot, 1);
  // The seat of b is taken and the room is full.
  assert.equal(join("b").slot, undefined);

  const other = room(2);
  const closed = other.join("a");
  other.join("b");
  closed.leave();
  other.reload();
  assert.equal(other.join("new").slot, 0);
});

test("a second reload keeps the seat of a tab that still loads, but not for ever", () => {
  const { join, reload, wait } = room(2);
  join("a");
  join("b");
  reload();
  wait(1000);
  join("b");
  reload();
  assert.equal(join("new").slot, undefined);
  assert.equal(join("b").slot, 1);
  wait(reserveMs);
  reload();
  assert.equal(join("new").slot, 0);
  assert.equal(join("a").slot, undefined);
});

test("a claimed seat is free as soon as its tab leaves", () => {
  const { join, reload } = room(2);
  join("a");
  join("b");
  reload();
  const b = join("b");
  assert.equal(b.slot, 1);
  b.leave();
  // The seat of a still waits, but b came back and left.
  assert.equal(join("new").slot, 1);
  assert.equal(join("a").slot, 0);
});

test("quick reloads do not extend the wait for a tab that is gone", () => {
  const { join, reload, wait } = room(2);
  join("a");
  join("gone");
  for (let time = 0; time < reserveMs; time += 1000) {
    reload();
    assert.equal(join("a").slot, 0);
    assert.equal(join("new").slot, undefined);
    wait(1000);
  }
  reload();
  assert.equal(join("new").slot, 1);
  assert.equal(join("a").slot, 0);
});

test("a tab returns to its seat after its own reload, or takes the lowest free one", () => {
  const { join } = room(3);
  const a = join("a");
  const b = join("b");
  a.leave();
  b.leave();
  assert.equal(join("b").slot, 1);
  assert.equal(join("new").slot, 0);
  assert.equal(join("a").slot, 2);
});

test("two live connections with one key have two seats and keep them", () => {
  const { join, reload } = room(3);
  assert.deepEqual([join("a").slot, join("a.extra").slot, join("b").slot], [0, 1, 2]);
  reload();
  assert.deepEqual([join("b").slot, join("a").slot, join("a.extra").slot], [2, 0, 1]);
});

test("a page returns to its seat after a practice bot played, in any order of departure", () => {
  for (const playerFirst of [true, false]) {
    const { join, reload } = room(3);
    join("other");
    const player = join("a");
    const bot = join("a.extra");
    assert.deepEqual([player.slot, bot.slot], [1, 2]);
    for (const socket of playerFirst ? [player, bot] : [bot, player]) socket.leave();
    assert.equal(join("a").slot, 1);
    // The page can start a bot again.
    assert.equal(join("a.extra").slot, 2);
    reload();
    assert.equal(join("a").slot, 1);
  }
});

test("a new room keeps the seat of the page and not the seat of its bot", () => {
  const { join, reload, reserve } = room(2);
  join("a");
  join("a.extra");
  assert.deepEqual(reserve(), { players: new Map([[0, "a"]]), extra: new Set([1]) });
  reload();
  // The seat of the page waits also for its own bot. Another tab can take the other seat.
  assert.equal(join("a.extra").slot, 1);
  assert.equal(join("a.extra").slot, undefined);
  assert.equal(join("a").slot, 0);
});

test("a new room between the departures of a page and its bot does not give the page the seat of the bot", () => {
  const { join, reload, reserve } = room(2);
  const page = join("a");
  join("a.extra");
  page.leave();
  assert.deepEqual(reserve(), { players: new Map(), extra: new Set([1]) });
  const again = room(2);
  const player = again.join("a");
  again.join("a.extra");
  player.leave();
  again.reload();
  assert.equal(again.join("a").slot, 0);
  reload();
  assert.equal(join("a").slot, 0);
});

test("a page that reconnects while its bot plays keeps its seat", () => {
  const { join, reload } = room(3);
  const page = join("a");
  join("a.extra");
  page.leave();
  assert.equal(join("a").slot, 0);
  reload();
  assert.equal(join("a").slot, 0);
});

test("a page that joins before its old connection closes stays in its new seat", () => {
  const { join } = room(2);
  const old = join("a");
  const page = join("a");
  assert.equal(page.slot, 1);
  old.leave();
  page.leave();
  assert.equal(join("a").slot, 1);

  for (const closed of [true, false]) {
    const { join, reload } = room(2);
    const old = join("a");
    assert.equal(join("a").slot, 1);
    if (closed) old.leave();
    reload();
    // Only the seat of the new connection waits.
    assert.equal(join("new").slot, 0);
    assert.equal(join("a").slot, 1);
  }
});

test("a tab without its slot takes a free seat and stays there", () => {
  const { join, reload } = room(3);
  for (const key of ["a", "b", "c"]) join(key);
  reload(2);
  join("a").leave();
  assert.deepEqual([join("c").slot, join("b").slot], [0, 1]);
  reload(3);
  assert.deepEqual([join("b").slot, join("c").slot], [1, 0]);
});

test("without a free seat, a tab waits for its slot to return", () => {
  const { join, reload } = room(3);
  for (const key of ["a", "b", "c"]) join(key);
  reload(2);
  assert.deepEqual([join("c").slot, join("b").slot, join("a").slot], [undefined, 1, 0]);
  reload(3);
  assert.deepEqual([join("c").slot, join("a").slot, join("b").slot], [2, 0, 1]);
});

test("a frame of the seats page gets only the seat in its name", () => {
  const { join, reload } = room(3);
  const [zero, one, two] = [0, 1, 2].map(slot => `${seatName(slot)}-page`) as [string, string, string];
  const tab = join("tab");
  // The tab holds the first seat, so the label of that frame would be wrong for any other seat.
  assert.deepEqual([join(zero).slot, join(two).slot, join(one).slot], [undefined, 2, 1]);
  // A second seats page finds no seat.
  assert.equal(join(one).slot, undefined);
  tab.leave();
  assert.equal(join(zero).slot, 0);
  reload();
  assert.equal(join("tab").slot, undefined);
  assert.deepEqual([join(two).slot, join(zero).slot, join(one).slot], [2, 0, 1]);
  reload(2);
  assert.deepEqual([join(two).slot, join(one).slot, join(zero).slot], [undefined, 1, 0]);
  assert.equal(room(2).join("simwren-seat-").slot, undefined);
  assert.equal(room(2).join("simwren-seat-10-page").slot, undefined);
});

test("two seats pages have the same labels but not the same keys", () => {
  const { join, reload, wait } = room(2);
  const [mine, other] = ["mine", "other"].map(page => `${seatName(1)}-${page}`) as [string, string];
  assert.equal(join(mine).slot, 1);
  assert.equal(join(other).slot, undefined);
  reload();
  // The other page is faster, but the seat waits for the page that had it.
  assert.equal(join(other).slot, undefined);
  assert.equal(join(mine).slot, 1);
  reload();
  wait(reserveMs);
  assert.equal(join(other).slot, 1);
});

test("the memory forgets the oldest of many keys and keeps the query of the game", () => {
  for (const [others, slot] of [
    [63, 2],
    [64, 0],
  ] as const) {
    const { join } = room(3);
    for (const tab of ["a", "b", "old"].map(key => join(key))) tab.leave();
    for (let index = 0; index < others; index++) join(`k${index}`).leave();
    assert.equal(join("old").slot, slot);
  }
  const memory = seatMemory();
  for (const [url, expected] of [
    ["/play?room=1&simwren-tab=abc", "/play?room=1"],
    ["/play?simwren-tab=abc&room=1", "/play?simwren-tab=abc&room=1"],
    [`/play?simwren-tab=${"x".repeat(65)}`, `/play?simwren-tab=${"x".repeat(65)}`],
    ["/play?simwren-tab=a%20b", "/play?simwren-tab=a%20b"],
    ["/play?room=1&simwren-tab=abc.extra", "/play?room=1"],
    ["/play?simwren-tab=abc.other", "/play?simwren-tab=abc.other"],
    ["/play?room=1&simwren-build=12&simwren-tab=abc", "/play?room=1"],
    ["/play?simwren-build=12&simwren-tab=abc.extra", "/play"],
    ["/play?simwren-build=x&simwren-tab=abc", "/play?simwren-build=x"],
  ]) {
    const request = { url } as IncomingMessage;
    memory.readKey(request);
    assert.equal(request.url, expected);
  }
});

async function join(t: TestContext, port: number, key?: string) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/play${key ? `?simwren-tab=${key}` : ""}`);
  t.after(() => socket.terminate());
  const first = await Promise.race([
    once(socket, "message").then(([data]) => JSON.parse(data.toString()).slot as number),
    once(socket, "close").then(([code]) => `closed ${code}`),
  ]);
  return first;
}

test("the dev host keeps seats across builds and a new number of slots", { timeout: 60000 }, async t => {
  const { watch, write, until } = await host(t, {}, skipCompile);
  const three = entry
    .replace("defineProject(game,", "defineProject({ ...game, slots: 3 },")
    .replace("() => null]", "() => null, () => null]");
  assert.notEqual(three, entry);
  const { port } = watch;
  // A mark that the host does not know makes a client without a key.
  const odd = new WebSocket(`ws://127.0.0.1:${port}/play?simwren-tab=a.other`);
  await once(odd, "message");
  odd.close();
  await once(odd, "close");
  assert.equal(watch.status().slots, 2);
  assert.deepEqual([await join(t, port, "a"), await join(t, port, "b")], [0, 1]);
  const save = async (text: string, generation: number) => {
    write("simwren.ts", text);
    await until(status => status.generation === generation);
  };
  await save(`${entry}\n// edited\n`, 2);
  assert.deepEqual([await join(t, port, "b"), await join(t, port, "a")], [1, 0]);
  await save(three, 3);
  assert.equal(watch.status().slots, 3);
  assert.deepEqual(
    [await join(t, port, "c"), await join(t, port, "b"), await join(t, port, "a"), await join(t, port)],
    [2, 1, 0, "closed 4001"],
  );
});

test("--no-overlay adds no seat memory and no seats page", { timeout: 60000 }, async t => {
  const { watch, write, until } = await host(t, { overlay: false }, skipCompile);
  assert.deepEqual([await join(t, watch.port, "a"), await join(t, watch.port, "b")], [0, 1]);
  write("simwren.ts", `${entry}\n// edited\n`);
  await until(status => status.generation === 2);
  assert.equal(await join(t, watch.port, "b"), 0);
  for (const path of ["seats", "devtools/seats.js"])
    assert.equal((await fetch(`http://127.0.0.1:${watch.port}/simwren-dev/${path}`)).status, 404);
});
