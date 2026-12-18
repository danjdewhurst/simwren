import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { on, once } from "node:events";
import { WebSocket } from "ws";
import { createMatchHost, type MatchInstance } from "../../src/host.ts";

export function launch(idleMs = 15000): MatchInstance<number> {
  const child = fork(
    new URL(
      import.meta.url.endsWith(".ts") ? "../../dist/examples/host/worker.js" : "./worker.js",
      import.meta.url,
    ),
    [String(idleMs)],
    {
      execArgv: ["--max-old-space-size=64"],
      env: {},
    },
  );
  const exited = new Promise<void>(resolve => child.once("close", () => resolve()));
  const ready = new Promise<number>((resolve, reject) => {
    child.on("error", reject);
    child.once("message", async port => {
      try {
        if (typeof port !== "number" || !Number.isInteger(port) || port <= 0 || port > 65535)
          throw new Error("Invalid worker port.");
        const response = await fetch(`http://127.0.0.1:${port}/healthz`, {
          signal: AbortSignal.timeout(3000),
          redirect: "error",
        });
        if (!response.ok || (await response.json()).ok !== true)
          throw new Error("Worker health check failed.");
        resolve(port);
      } catch (error) {
        reject(error);
      }
    });
  });
  return { ready, exited, stop: () => child.kill("SIGKILL") };
}

async function play(port: number, onActive: () => void) {
  const peers = new Set<WebSocket>();
  const signal = AbortSignal.timeout(10000);
  async function join(invite?: string) {
    const peer = new WebSocket(`ws://127.0.0.1:${port}/play`);
    peers.add(peer);
    peer.on("error", () => peer.terminate());
    peer.once("open", () =>
      peer.send(JSON.stringify(invite ? { type: "join", invite } : { type: "create" })),
    );
    for await (const [data] of on(peer, "message", { signal, close: ["close"] })) {
      const frame = JSON.parse(data.toString());
      if (frame.type === "seat") {
        assert.equal(frame.slot, invite ? 1 : 0);
        peer.send(JSON.stringify({ type: "ready" }));
        if (!invite) {
          assert.ok(frame.invite);
          await join(frame.invite);
        }
      }
      if (frame.phase === "playing" && frame.tick > 0) return peer;
    }
    throw new Error("Match closed before the first tick.");
  }
  try {
    const owner = await join();
    onActive();
    await once(owner, "message", { signal });
    owner.send(JSON.stringify({ type: "leave" }));
    await once(owner, "close", { signal });
  } finally {
    for (const peer of peers) peer.terminate();
  }
}

export async function demo() {
  const capacity = 3;
  const host = createMatchHost({ capacity, timeoutMs: 20000, launch: () => launch() });
  const sizes = [];
  for (let wave = 0; wave < 3; wave++) {
    const batch = Array.from({ length: capacity }, (_, i) => host.allocate(`${wave}-${i}`));
    await assert.rejects(host.allocate("overflow"), { code: "capacity" });
    const leases = await Promise.all(batch);
    assert.equal(new Set(leases.map(item => item.endpoint)).size, capacity);
    sizes.push(host.size);
    let drained: Promise<void> | undefined;
    function onActive() {
      if (wave === 2) drained ??= host.drain();
    }
    try {
      await Promise.all(leases.map(item => play(item.endpoint, onActive)));
      await Promise.all(leases.map(item => item.exited));
      await drained;
    } finally {
      await Promise.all(leases.map(item => item.release()));
    }
    assert.equal(host.size, 0);
    sizes.push(host.size);
  }
  return { capacity, sizes, matches: 9, rejected: 3 };
}

if (import.meta.main) console.log(JSON.stringify(await demo()));
