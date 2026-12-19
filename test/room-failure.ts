import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { WebSocket } from "ws";
import type { PrivateGame } from "../src/game.ts";
import { attachRoom } from "../src/server.ts";

const failure = process.argv[2];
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
  initial: () => 0,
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
  const sockets = attachRoom(server, game);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  return {
    connect: () => new WebSocket("ws://127.0.0.1:" + address.port + "/play"),
    close() {
      for (const socket of sockets.clients) socket.terminate();
      sockets.close();
      server.close();
    },
  };
}

async function expectFailure(socket: WebSocket) {
  const [code, reason] = await once(socket, "close");
  assert.equal(code, 1011);
  assert.equal(reason.toString(), "Game failed");
}

const healthy = await host({ ...rules, requireFullRoom: false, step: n => n + 1, view: n => n });
const broken = await host(rules);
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
} finally {
  broken.close();
  healthy.close();
}
