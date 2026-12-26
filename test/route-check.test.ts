import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:https";
import { join } from "node:path";
import test from "node:test";
import { getCACertificates, setDefaultCACertificates } from "node:tls";
import { control, startControl, type VerifyAction } from "../deploy/control.ts";
import { verifyRelease } from "../deploy/verify.ts";
import { game } from "../examples/seed-dash/game.ts";
import { gateway } from "../src/cli/gate.ts";
import { assetManifest, createRoomHost } from "../src/server/host.ts";
import { listenHost } from "../src/server/listen.ts";
import { workspace } from "./starter-fixture.ts";

test("HTTPS checks compare all assets and prove the ping without creating a room", {
  skip: process.platform !== "linux",
  timeout: 20000,
}, async t => {
  const cwd = workspace(t);
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:P-256",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=localhost",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
      "-keyout",
      "key",
      "-out",
      "cert",
    ],
    { cwd, stdio: "ignore" },
  );
  const cert = readFileSync(join(cwd, "cert"), "utf8");
  const previous = getCACertificates();
  setDefaultCACertificates([...previous, cert]);
  t.after(() => setDefaultCACertificates(previous));
  const proxy = createServer({ key: readFileSync(join(cwd, "key")), cert });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  t.after(() => {
    proxy.close();
    proxy.closeAllConnections();
  });
  const addr = proxy.address();
  assert.ok(addr && typeof addr === "object");
  const host = "127.0.0.1:" + addr.port,
    origin = "https://" + host;
  const project = randomUUID(),
    hash = "b".repeat(64),
    release = project + "." + hash,
    grant = "a".repeat(64);
  const old = process.env.SIMWREN_RELEASE;
  process.env.SIMWREN_RELEASE = release;
  t.after(() => {
    if (old === undefined) delete process.env.SIMWREN_RELEASE;
    else process.env.SIMWREN_RELEASE = old;
  });
  const route = {
    host,
    project,
    hash,
    port: 0,
    container: "c".repeat(64),
    generation: randomUUID(),
    grant: createHash("sha256").update(grant).digest("hex"),
  };
  let mode = "ok",
    left = 0;
  const gate = gateway(() => route);
  const other = createRoomHost(game, {});
  const otherHost = await listenHost(other, 0, "127.0.0.1");
  t.after(otherHost.close);
  proxy.on("request", (req, res) => {
    if (req.url === "/leave") left++;
    if (req.url === "/art" && mode === "timeout") return;
    if (req.url === "/art" && mode === "stale") {
      res.writeHead(200, { "content-type": "image/png", "x-simwren-release": release }).end("old");
      return;
    }
    gate.emit("request", req, res);
  });
  proxy.on("upgrade", (req, s, head) => {
    if (mode === "wrong" || mode === "both") other.server.emit("upgrade", req, s, head);
    else gate.emit("upgrade", req, s, head);
  });
  t.after(() => {
    gate.close();
  });
  for (const slots of [1, 2, 4]) {
    const candidate = createRoomHost(
      { ...game, slots },
      {
        "/": ["text/html", Buffer.from("page")],
        "/client.js": ["text/javascript", Buffer.from("client")],
        "/art": ["image/png", Buffer.from("new")],
      },
      slots === 4 ? { roster: state => state } : {},
    );
    candidate.server.prependListener("request", (_, res) =>
      res.setHeader("x-simwren-release", mode === "old" ? "old" : release),
    );
    const { port, close } = await listenHost(candidate, 0, "127.0.0.1");
    route.port = port;
    const path = "\0check-" + randomUUID();
    const stop = await startControl(candidate, () => {}, path, origin, assetManifest.get(candidate.server));
    try {
      for (const [fault, expected] of Object.entries({
        ok: "",
        old: "page",
        stale: "asset",
        wrong: "socket",
        timeout: "asset",
        cleanup: "cleanup",
        busy: "busy",
        control: "control",
        both: "socket",
      })) {
        mode = fault;
        const id = randomUUID().replaceAll("-", "");
        const before = left;
        const request = async (action: VerifyAction) => {
          if (action === "route-read" && mode === "control") throw new Error();
          if (action === "route-start" && mode === "busy") return { code: "busy" };
          const result = JSON.parse(await control(action, path, id));
          return action === "route-stop" && (mode === "cleanup" || mode === "both") ? {} : result;
        };
        const result = await verifyRelease(
          { port, request },
          origin,
          release,
          grant,
          AbortSignal.timeout(mode === "timeout" ? 500 : 3000),
        );
        assert.equal(result.ok ? "" : result.code, expected, JSON.stringify(result));
        if (mode === "both") assert.ok("cleanup" in result && result.cleanup === false);
        assert.equal(left, before + 1);
        assert.ok(!JSON.stringify(result).includes(grant));
        assert.deepEqual(candidate.rooms.list(), []);
        assert.deepEqual(other.rooms.list(), []);
      }
    } finally {
      stop();
      await close();
    }
  }
});
