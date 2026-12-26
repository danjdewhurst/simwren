import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, request, type Server } from "node:http";
import test from "node:test";
import { WebSocket, WebSocketServer } from "ws";
import { gateway } from "../src/cli/gate.ts";
import { accessPolicy } from "../deploy/config.ts";

async function listen(server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const a = server.address();
  assert.ok(a && typeof a === "object");
  return a.port;
}

test("private game routes protect HTTP and upgrades, limit sessions and revoke live sockets", {
  timeout: 15000,
}, async t => {
  const host = "a.games.test",
    origin = "https://" + host,
    secret = "b".repeat(64);
  const project = randomUUID(),
    hash = "c".repeat(64),
    release = project + "." + hash;
  const allowed = accessPolicy(origin, release);
  let forwarded = 0;
  const game = createServer((req, res) => {
    assert.ok(allowed(req));
    assert.equal(req.headers.cookie, undefined);
    assert.equal(req.headers.authorization, undefined);
    forwarded++;
    res.setHeader("x-simwren-release", release);
    if (req.url === "/stream") res.write("partial");
    else res.end("asset");
  });
  const sockets = new WebSocketServer({ server: game });
  sockets.on("connection", (s, req) => {
    assert.ok(allowed(req));
    assert.equal(req.headers.cookie, undefined);
    s.send("ready");
  });
  const route = {
    project,
    hash,
    host,
    container: "a".repeat(64),
    port: await listen(game),
    grant: createHash("sha256").update(secret).digest("hex"),
    generation: randomUUID(),
  };
  let active = true;
  const gate = gateway(name => (active && name === host ? route : undefined));
  const port = await listen(gate);
  t.after(() => {
    for (const s of sockets.clients) s.terminate();
    sockets.close();
    game.close();
    gate.close();
  });
  function get(path: string, cookie = "", body = "", source = origin, name = host) {
    return new Promise<{ code: number | undefined; cookie: string }>((resolve, reject) => {
      request(
        {
          host: "127.0.0.1",
          port,
          path,
          method: body ? "POST" : "GET",
          headers: { host: name, origin: source, cookie, authorization: "private" },
        },
        res => {
          res.resume();
          assert.equal(res.headers["cache-control"], "no-store");
          resolve({ code: res.statusCode, cookie: res.headers["set-cookie"]?.[0] ?? "" });
        },
      )
        .on("error", reject)
        .end(body);
    });
  }
  for (const path of ["/", "/client.js", "/play"]) assert.equal((await get(path)).code, 403);
  assert.equal((await get("/enter")).code, 200);
  assert.equal((await get("/enter", "", "a".repeat(64))).code, 403);
  assert.equal((await get("/enter", "", secret, "https://b.games.test")).code, 404);
  assert.equal((await get("/enter", "", secret, "https://b.games.test", "b.games.test")).code, 404);
  const login = await get("/enter", "", secret);
  assert.equal(login.code, 204);
  assert.match(
    login.cookie,
    /^__Host-simwren=[a-f0-9]{64}; Secure; HttpOnly; SameSite=Lax; Max-Age=43200; Path=\/$/,
  );
  const [cookie] = login.cookie.split(";");
  assert.ok(cookie);
  assert.equal(forwarded, 0);
  assert.equal((await get("/client.js", cookie)).code, 200);
  assert.equal(forwarded, 1);
  function connect(cookie: string, source = origin) {
    return new WebSocket("ws://127.0.0.1:" + port + "/play", { headers: { host, cookie }, origin: source });
  }
  for (const [value, source] of [
    ["", origin],
    [cookie, "https://b.games.test"],
  ] as const) {
    const client = connect(value, source);
    await assert.rejects(once(client, "open"), /403/);
  }
  const client = connect(cookie);
  assert.equal(String((await once(client, "message"))[0]), "ready");
  for (let i = 1; i < 32; i++) assert.equal((await get("/enter", "", secret)).code, 204);
  assert.equal((await get("/enter", "", secret)).code, 429);
  assert.equal((await get("/enter", cookie, secret)).code, 204);
  assert.equal((await get("/", cookie)).code, 200);
  const transfer = request({ host: "127.0.0.1", port, path: "/stream", headers: { host, cookie } });
  const response = once(transfer, "response");
  transfer.end();
  const [stream] = await response;
  await once(stream, "data");
  const interrupted = new Promise<void>(resolve => stream.once("close", resolve));
  const closed = once(client, "close");
  route.generation = randomUUID();
  await Promise.all([closed, interrupted]);
  assert.equal(stream.complete, false);
  assert.equal((await get("/", cookie)).code, 403);
  assert.equal((await get("/enter", "", secret)).code, 204);
  active = false;
  assert.equal((await get("/enter", "", secret)).code, 404);
});
