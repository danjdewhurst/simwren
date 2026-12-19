import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { on, once } from "node:events";
import { WebSocket } from "ws";
import { createMatchHost, type MatchInstance } from "../../src/host.ts";
import type { Ticket } from "./handoff.ts";

export function launch(idleMs = 30000, inviteMs = 300000): MatchInstance<number> {
  const child = fork(
    new URL(
      import.meta.url.endsWith(".ts") ? "../../dist/examples/host/worker.js" : "./worker.js",
      import.meta.url,
    ),
    [String(idleMs), String(inviteMs)],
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
    let guestCode: string | undefined;
    for await (const [data] of on(peer, "message", { signal, close: ["close"] })) {
      const frame = JSON.parse(data.toString());
      if (frame.type === "seat") {
        assert.equal(frame.slot, invite ? 1 : 0);
        peer.send(JSON.stringify({ type: "ready" }));
        if (!invite) {
          assert.ok(frame.invite);
          guestCode = frame.invite;
        }
      }
      if (guestCode && frame.type === "snapshot" && frame.connected[0]) {
        await join(guestCode);
        guestCode = undefined;
      }
      if (frame.phase === "playing" && frame.tick > 0) return peer;
    }
    throw new Error("Match closed before the first tick.");
  }
  try {
    const owner = await join();
    onActive();
    await once(owner, "message", { signal });
    const closed = [...peers].map(peer => once(peer, "close", { signal }));
    owner.send(JSON.stringify({ type: "leave" }));
    for (const [code] of await Promise.all(closed)) assert.equal(code, 4004);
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
    try {
      await assert.rejects(host.allocate("overflow"), { code: "capacity" });
      const leases = await Promise.all(batch);
      assert.equal(new Set(leases.map(item => item.endpoint)).size, capacity);
      sizes.push(host.size);
      let drained: Promise<void> | undefined;
      function onActive() {
        if (wave === 2) drained ??= host.drain();
      }
      await Promise.all(leases.map(item => play(item.endpoint, onActive)));
      await Promise.all(leases.map(item => item.exited));
      await drained;
    } finally {
      await Promise.all(
        batch.map(pending =>
          pending.then(
            item => item.release(),
            () => undefined,
          ),
        ),
      );
      // A rejected launch may still own a child until its exit event.
      if (host.size) await host.drain();
    }
    assert.equal(host.size, 0);
    sizes.push(host.size);
  }
  return { capacity, sizes, matches: 9, rejected: 3 };
}

if (import.meta.main) console.log(JSON.stringify(await demo()));

// The controller routes peers only after the candidate reports its bound port.
// Keep the drain ticket until release succeeds so a crash can use its tick as a floor.
export async function startCandidate(worker: URL, path: string, ticket?: Ticket, revision = "rewards-v1") {
  const child = fork(worker, [path, "transfer", ticket ? JSON.stringify(ticket) : "", revision], {
    env: {},
    execArgv: [],
  });
  const closed = new Promise<void>(resolve => child.once("close", () => resolve()));
  async function kill() {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await closed;
  }
  let sequence = 0;
  function receive(command?: "release" | "drain") {
    const id = ++sequence;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => fail(new Error("Candidate response timed out.")), 5000);
      function cleanup() {
        clearTimeout(timer);
        child.off("message", reply);
        child.off("close", gone);
        child.off("error", fail);
      }
      function reply(value: unknown) {
        if (command) {
          if (
            !value ||
            typeof value !== "object" ||
            !("id" in value) ||
            value.id !== id ||
            !("result" in value)
          )
            return;
          value = value.result;
        }
        cleanup();
        resolve(value);
      }
      function fail(error: Error) {
        cleanup();
        reject(error);
      }
      function gone() {
        fail(new Error("Candidate closed without a response."));
      }
      child.on("message", reply);
      child.once("error", fail);
      child.once("close", gone);
      if (command) {
        if (!child.connected) return gone();
        child.send({ command, id }, error => {
          if (error) fail(error);
        });
      }
    });
  }
  try {
    const port = await receive();
    if (typeof port !== "number") throw new Error("Candidate refused ownership.");
    let busy = false;
    async function command(name: "drain" | "release"): Promise<Ticket> {
      if (busy) throw new Error("Candidate busy.");
      busy = true;
      try {
        const result = await receive(name).catch(async error => {
          if (name === "release") await kill();
          throw error;
        });
        if (!result || typeof result !== "object" || !("generation" in result))
          throw new Error("Candidate refused command.");
        if (name === "release") await closed;
        return result as Ticket;
      } finally {
        busy = false;
      }
    }
    return { url: "ws://127.0.0.1:" + port + "/play", command, kill };
  } catch (error) {
    await kill();
    throw error;
  }
}
