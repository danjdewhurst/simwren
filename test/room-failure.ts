import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { TestContext } from "node:test";
import { WebSocket } from "ws";
import type { PrivateGame } from "../src/game.ts";
import { attachRoom } from "../src/server.ts";

async function expectFailure(socket: WebSocket) {
  const [code, reason] = await once(socket, "close");
  assert.equal(code, 1011);
  assert.equal(reason.toString(), "Game failed");
}

/** Break one callback in one room and check that a second room on this process plays on. */
export async function checkRoomFailure(t: TestContext, failure: string) {
  let failed = false;
  let callsAfterFailure = 0;
  function check(phase: string) {
    if (failed) callsAfterFailure++;
    if (phase === failure) {
      failed = true;
      throw new Error("private game detail");
    }
  }

  const rules: PrivateGame<number, number, number> = {
    slots: 2,
    tickMs: 5,
    requireFullRoom: true,
    initial: () => {
      check("initial");
      return 0;
    },
    accepts(value): value is number {
      check("validation");
      return typeof value === "number";
    },
    step(state) {
      check("step");
      return state + 1;
    },
    view(state, slot) {
      if (slot === 1) check("snapshot");
      return state;
    },
  };

  async function host(game: typeof rules) {
    const server = createServer();
    const captures: number[] = [];
    const intervals = t.mock.method(globalThis, "setInterval");
    const sockets = attachRoom(server, game, () => {
      const index = captures.push(0) - 1;
      return {
        record() {},
        finish() {
          captures[index] = (captures[index] ?? 0) + 1;
        },
      };
    });
    const timer = intervals.mock.calls[0]?.result;
    assert(timer);
    intervals.mock.restore();
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert(address && typeof address === "object");
    return {
      timer,
      captures,
      connect: () => new WebSocket("ws://127.0.0.1:" + address.port + "/play"),
      async close() {
        const closed = once(server, "close");
        for (const socket of sockets.clients) socket.terminate();
        sockets.close();
        server.close();
        await closed;
      },
    };
  }

  const healthy = await host({
    ...rules,
    initial: () => 0,
    requireFullRoom: false,
    step: n => n + 1,
    view: n => n,
  });
  const broken = await host(rules);
  const cleared = t.mock.method(globalThis, "clearInterval");
  const errors = t.mock.method(console, "error", () => {});
  try {
    const a = broken.connect();
    await once(a, "message");
    const b = broken.connect();
    const closed = Promise.all([expectFailure(a), expectFailure(b)]);
    if (failure === "validation") {
      await once(b, "message");
      a.send("1");
    }
    await closed;
    assert(failed);
    await expectFailure(broken.connect());
    const peer = healthy.connect();
    await once(peer, "message");
    const [frame] = await once(peer, "message");
    assert(JSON.parse(frame.toString()).state > 0);
    assert.equal(callsAfterFailure, 0);
    assert(cleared.mock.calls.some(call => call.arguments[0] === broken.timer));
    assert.deepEqual(broken.captures, [1, 1]);
    assert.equal(errors.mock.callCount(), 1);
    const operation = failure === "validation" ? "message" : failure === "step" ? "tick" : "roster reset";
    const args = errors.mock.calls[0]?.arguments;
    assert.equal(args?.length, 1);
    assert.equal(typeof args[0], "string");
    assert(args[0].startsWith(`Room failed during ${operation} at tick `));
    assert.match(
      args[0],
      /^Room failed during (message|tick|roster reset) at tick [0-9]+\. Check game callbacks and restart the affected host\.$/,
    );
  } finally {
    await Promise.all([broken.close(), healthy.close()]);
  }
}
