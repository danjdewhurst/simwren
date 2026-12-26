import { writeMedia } from "../examples/assets/media.ts";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import test from "node:test";

import { installedCommands, linkedFixture as fixture } from "./project-fixture.ts";
import { assertNoDevRoutes, overlayTag } from "./dev-routes.ts";
import { rawGet } from "./raw-get.ts";

test("dev and rooms serve declared assets by name and report an invalid asset list", {
  timeout: 30000,
}, async t => {
  const { cwd, file, bin, write, stubCompiler } = fixture(t);
  stubCompiler();
  writeMedia(cwd);
  write("assets.json", readFileSync("examples/assets/assets.json", "utf8"));
  for (const command of ["dev", "rooms"]) {
    const child = spawn(process.execPath, [bin, command, "--port", "0", "--json"], { cwd });
    const exited = once(child, "close");
    t.signal.addEventListener("abort", () => child.kill("SIGKILL"), { once: true });
    let stderr = "";
    child.stderr.on("data", chunk => {
      stderr += chunk;
    });
    try {
      const lines = createInterface({ input: child.stdout });
      const [line] = await Promise.race([
        once(lines, "line", { signal: t.signal }),
        exited.then(() => assert.fail(stderr)),
      ]);
      const { port, url, ...ready } = JSON.parse(line);
      assert.equal(url, `http://127.0.0.1:${port}/`);
      assert.deepEqual(
        ready,
        { ok: true, ready: true, ...(command === "rooms" ? { rooms: "private" } : {}) },
        stderr,
      );
      const base = "http://127.0.0.1:" + port;
      // Only dev serves developer routes. Private rooms answer them like any unknown path.
      if (command === "dev") {
        assert.match(await (await fetch(base + "/")).text(), overlayTag(1));
        for (const path of [
          "status",
          "debugger",
          "devtools/overlay.js",
          "devtools/model.js",
          "testing/trace.js",
        ]) {
          const response = await fetch(base + "/simwren-dev/" + path);
          assert.equal(response.status, 200, path);
          await response.body?.cancel();
        }
      } else await assertNoDevRoutes(base);
      const loader = await fetch(base + "/simwren-assets.js");
      assert.equal(loader.headers.get("content-type"), "text/javascript; charset=utf-8");
      const source = readFileSync(file("node_modules/simwren/dist/src/client/assets.js"), "utf8");
      assert.equal(await loader.text(), source);
      assert.doesNotMatch(source, /node:|^import /m);
      const player = await fetch(base + "/simwren-audio.js");
      assert.equal(player.headers.get("content-type"), "text/javascript; charset=utf-8");
      const audio = readFileSync(file("node_modules/simwren/dist/src/client/audio.js"), "utf8");
      assert.equal(await player.text(), audio);
      assert.doesNotMatch(audio, /node:|^import /m);
      const predictor = await fetch(base + "/simwren-predict.js");
      assert.equal(predictor.headers.get("content-type"), "text/javascript; charset=utf-8");
      assert.equal(
        await predictor.text(),
        readFileSync(file("node_modules/simwren/dist/src/predict.js"), "utf8"),
      );
      const manifest = await (await fetch(base + "/simwren-assets.json")).json();
      assert.deepEqual(
        manifest.assets.map((asset: { name: string; url: string }) => asset.name + " " + asset.url),
        ["wren /assets/wren", "lamps /assets/lamps", "star /assets/star", "chime /assets/chime"],
      );
      for (const [name, path] of [
        ["wren", "assets/wren.png"],
        ["lamps", "assets/lamps.png"],
        ["star", "assets/star.ttf"],
        ["chime", "assets/chime.wav"],
      ] as const) {
        const response = await fetch(base + "/assets/" + name);
        assert.equal(response.status, 200);
        assert.deepEqual(Buffer.from(await response.arrayBuffer()), readFileSync(file(path)));
      }
      for (const path of ["/assets/hero", "/assets/wren.png", "/assets.json", "/assets/../assets.json"]) {
        assert.equal((await rawGet(port, path)).status, 404, path);
      }
    } finally {
      child.kill("SIGTERM");
      await exited;
    }
  }

  // Each command that serves, checks or captures the game reports the field at fault before it starts a host.
  // Screenshot needs no browser for this: Playwright fails to load if the command reaches it.
  write("node_modules/playwright-core.js", "throw Error('unavailable');");
  const call = await installedCommands({ cwd, file });
  const commands: [string, Record<string, string>?, string?][] = [
    ["check"],
    ["rooms", { port: "0" }],
    ["dev", { port: "0" }],
    ["screenshot", {}, "view.png"],
  ];
  const list = JSON.parse(readFileSync(file("assets.json"), "utf8"));
  write("assets.json", JSON.stringify({ ...list, assets: [...list.assets, list.assets[0]] }));
  for (const [name, options, argument] of commands) {
    const { result } = await call(t, name, options, argument);
    assert(!result.ok);
    assert.equal(result.code, "assets", name);
    assert.equal(result.path, "$.assets[4].name");
    assert.match(result.reason, /Duplicate asset name "wren" at \$\.assets\[0\] and \$\.assets\[4\]/);
    assert.equal(result.nextStep, "Give each asset a unique name.");
  }
  assert(!existsSync(file("view.png")));
});
