import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { connect } from "node:net";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { WebSocket } from "ws";
import { earlyScripts } from "../src/dev.ts";
import { html } from "./project-fixture.ts";
import { host, revision } from "./watch-fixture.ts";

async function raw(port: number, text: string) {
  const socket = connect(port, "127.0.0.1");
  await once(socket, "connect");
  socket.end(text);
  let response = "";
  for await (const chunk of socket) response += chunk;
  return response.split("\r\n")[0];
}

test("the front server refuses wrong hosts and foreign origins and survives invalid paths", {
  timeout: 60000,
}, async t => {
  const { watch } = await host(t);
  const port = watch.port;
  assert.equal(
    await raw(port, `GET // HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`),
    "HTTP/1.1 404 Not Found",
  );
  assert.equal(
    await raw(port, `GET //[ HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`),
    "HTTP/1.1 404 Not Found",
  );
  for (const path of ["/simwren-dev/events", "/play"]) {
    for (const headers of [{ Host: `other.invalid:${port}` }, { Origin: "https://example.invalid" }]) {
      const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers });
      const outcome = await Promise.race([
        once(socket, "unexpected-response").then(([req, response]) => {
          req.destroy();
          return response.statusCode;
        }),
        once(socket, "close").then(([code]) => code),
      ]);
      // The room accepts the upgrade and then closes a foreign origin with 1008.
      assert(outcome === 403 || outcome === 1008, `${path} ${JSON.stringify(headers)} ${outcome}`);
    }
  }
  const page = await (await fetch(`http://127.0.0.1:${port}/`)).text();
  const status = watch.status();
  assert.equal(
    page,
    `${earlyScripts}${html}<script type="module" src="/simwren-dev/devtools/overlay.js" data-simwren-boot="${status.boot}" data-simwren-generation="1"></script>`,
  );
});

test("--no-overlay keeps the page bytes and --no-watch reports that edits do not rebuild", {
  timeout: 60000,
}, async t => {
  const { watch } = await host(t, { overlay: false, watch: false });
  const page = await (await fetch(`http://127.0.0.1:${watch.port}/`)).text();
  assert.equal(page, readFileSync("index.html", "utf8"));
  assert.equal(watch.status().watching, false);
});

test("a page error reaches the report and the status, and the next build clears it", {
  timeout: 60000,
}, async t => {
  const { watch, write, reports, until } = await host(t);
  const { boot } = watch.status();
  const send = async (generation: number) => {
    const response = await fetch(`http://127.0.0.1:${watch.port}/simwren-dev/client-error`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ boot, generation, message: "Error: x", file: "dist/client.js", line: 9 }),
    });
    return (await response.json()).recorded;
  };
  assert.equal(await send(1), true);
  assert.deepEqual(reports, [
    {
      ok: false,
      code: "client",
      reason: "The page has an error.",
      nextStep: "Fix the game code and save it to reload the page.",
      diagnostics: "Page error: Error: x\n    at dist/client.js:9",
    },
  ]);
  assert.equal((await until(status => Boolean(status.client))).client?.message, "Error: x");
  write("simwren.ts", revision("2"));
  assert.equal((await until(status => status.generation === 2)).client, undefined);
  // A tab of the replaced build can still send its error.
  assert.equal(await send(1), false);
  assert.equal(watch.status().client, undefined);
  assert.equal(await send(2), true);
});

for (const orphan of [false, true]) {
  test(orphan
    ? "close stops a Unix compiler worker after its launcher exits"
    : "close stops an active compiler and removes its process listeners", {
    timeout: 30000,
    skip: orphan && process.platform === "win32",
  }, async t => {
    const signals = ["SIGINT", "SIGTERM"] as const;
    const listeners = () => signals.map(signal => process.listenerCount(signal));
    const before = listeners();
    const { watch, file, write, reports } = await host(t);
    // Replace only the fixture's link, never the checkout compiler.
    rmSync(file("node_modules/typescript"));
    mkdirSync(file("node_modules/typescript/bin"), { recursive: true });
    write(
      "node_modules/typescript/bin/tsc",
      `
    import { execFileSync, spawn } from "node:child_process";
    ${orphan ? "spawn" : "execFileSync"}(process.execPath, ["-e", \`
    const { writeFileSync, renameSync } = require("node:fs");
    writeFileSync("compiler.tmp", String(process.argv[1]));
    renameSync("compiler.tmp", "compiler.pid");
    setTimeout(() => writeFileSync("natural.exit", "compiler completed"), 3000);
    \`, String(process.pid)], { stdio: "inherit" })${orphan ? ".unref()" : ""};
  `,
    );
    write("simwren.ts", revision("2"));
    while (!existsSync(file("compiler.pid"))) await delay(20, undefined, { signal: t.signal });
    const pid = Number(readFileSync(file("compiler.pid"), "utf8"));
    if (orphan) {
      while (true) {
        try {
          process.kill(pid, 0);
        } catch (error) {
          assert.equal((error as NodeJS.ErrnoException).code, "ESRCH");
          break;
        }
        await delay(20, undefined, { signal: t.signal });
      }
    }
    await watch.close();
    assert(!existsSync(file("natural.exit")));
    assert.deepEqual(listeners(), before);
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
    assert.deepEqual(reports, []);
  });
}

test("a late import failure cannot report after close", { timeout: 30000 }, async t => {
  let rejectLoad!: (error: Error) => void;
  const timers = t.mock.method(globalThis, "setTimeout");
  const cleared = t.mock.method(globalThis, "clearTimeout");
  const { watch, reports, write } = await host(t, {
    loadTimeoutMs: 12345,
    load: () =>
      new Promise((_, reject) => {
        rejectLoad = reject;
      }),
  });
  write("simwren.ts", revision("2"));
  while (!rejectLoad) await delay(20, undefined, { signal: t.signal });
  await watch.close();
  const deadline = timers.mock.calls.find(call => call.arguments[1] === 12345)?.result;
  assert(deadline && cleared.mock.calls.some(call => call.arguments[0] === deadline));
  rejectLoad(new Error("late import"));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(reports, []);
});

test("a failed first room releases the developer interval", async t => {
  const intervals = t.mock.method(globalThis, "setInterval");
  const cleared = t.mock.method(globalThis, "clearInterval");
  await assert.rejects(
    host(t, {}, ({ write }) => write("assets.json", "{")),
    /assets/i,
  );
  const timer = intervals.mock.calls.find(call => call.arguments[1] === 1000)?.result;
  assert(timer && cleared.mock.calls.some(call => call.arguments[0] === timer));
});
