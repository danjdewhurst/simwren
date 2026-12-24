import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { get } from "node:http";
import { createInterface } from "node:readline";
import type { TestContext } from "node:test";
import { peer } from "./room-peer.ts";

/** Exercise the project and example commands as separate processes. */
export async function roomCli(t: TestContext, cwd: string, bin: string, game?: string) {
  const args = game ? ["--game", game] : [];
  const child = spawn(process.execPath, [bin, "rooms", ...args, "--port", "0", "--json"], { cwd });
  const exited = once(child, "close");
  t.signal.addEventListener("abort", () => child.kill("SIGKILL"), { once: true });
  const lines = createInterface({ input: child.stdout });
  let stderr = "";
  child.stderr.on("data", chunk => {
    stderr += chunk;
  });
  try {
    const [line] = await Promise.race([
      once(lines, "line", { signal: t.signal }),
      exited.then(() => assert.fail(stderr)),
    ]);
    const { port, url, ...ready } = JSON.parse(line);
    assert.equal(url, `http://127.0.0.1:${port}/`);
    assert.deepEqual(ready, { ok: true, ready: true, rooms: "private" });
    assert(Number.isInteger(port) && port > 0);
    const host = "127.0.0.1:" + port;
    const base = "http://" + host;
    const endpoint = "ws://" + host + "/play";
    const directory = game ? "/src/client/" : "/";
    const request = get(base + "/", { headers: { Host: "other.invalid" }, signal: t.signal });
    const [response] = await once(request, "response", { signal: t.signal });
    response.resume();
    assert.equal(response.statusCode, 403);
    const browser = [
      "/",
      "/client.js",
      "/?utm_source=x",
      game ? directory + "connection.js" : "/simwren-client.js",
      directory + "rooms.js",
      directory + "simwren.svg",
    ];
    for (const path of browser) {
      const response = await fetch(base + path, { signal: t.signal });
      assert.equal(response.status, 200);
      const text = await response.text();
      if (path.endsWith(".js")) assert.doesNotMatch(text, /node:/);
      if (path.endsWith(".svg")) assert.equal(response.headers.get("content-type"), "image/svg+xml");
    }
    for (const path of ["/simwren.ts", "/package.json", "/rooms", "/src/server.js"]) {
      const response = await fetch(base + path, { signal: t.signal });
      assert.equal(response.status, 404);
      assert.equal(await response.text(), "");
    }
    const creator = peer(endpoint, { type: "create" });
    await creator.until(f => f.phase === "waiting");
    const invite = creator.seat.invite;
    assert(invite);
    const guest = peer(endpoint, { type: "join", invite });
    await guest.until(f => f.phase === "playing");
    const initial = await creator.until(f => f.phase === "playing");
    assert.equal(guest.frame.roomId, initial.roomId);
    if (!game) {
      assert.equal(initial.state, "0");
      assert.equal(guest.frame.state, "1");
    }
    creator.socket.close();
    await guest.until(f => f.phase === "paused");
    const resumed = peer(endpoint, { type: "resume", token: creator.seat.token });
    const back = await resumed.until(f => f.phase === "playing");
    assert.equal(back.roomId, initial.roomId);
    assert.equal(back.slot, 0);
    child.kill("SIGTERM");
    assert.deepEqual(await Promise.all([guest.closed, resumed.closed]), [1001, 1001]);
    assert.deepEqual(await exited, [0, null]);
    for (const secret of [invite, guest.seat.token, creator.seat.token, resumed.seat.token])
      assert(!stderr.includes(secret) && !line.includes(secret));
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await exited;
  }
}
