// Optional local Docker exercise. Run after npm run build.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { deploy, manage } from "../deploy/docker.ts";
import type { State } from "../examples/studio/game.ts";
import { starter } from "../examples/studio/sample.ts";
import { puzzle } from "../examples/studio/two-switch.ts";
import { peer } from "./room-peer.ts";

const dir = mkdtempSync(join(tmpdir(), "studio-deploy-"));
const docker = (...args: string[]) =>
  execFileSync("docker", args, { encoding: "utf8", timeout: 120000 }).trim();
const containers = new Set<string>();
function start(image: string) {
  return deploy({ game: "project", image, port: 0, maxRooms: 2 }, AbortSignal.timeout(60000));
}
async function healthy(image: string) {
  const result = await start(image);
  assert(result.ok, JSON.stringify(result));
  containers.add(result.container);
  const base = "http://127.0.0.1:" + result.port;
  assert.equal((await (await fetch(base + "/healthz")).json()).ok, true);
  for (const path of ["/start.mjs", "/deploy/control.js", "/Dockerfile", "/project.json"])
    assert.equal((await fetch(base + path)).status, 404);
  return { base, container: result.container, url: base.replace("http:", "ws:") + "/play" };
}

async function browserCheck(base: string, container: string) {
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH,
    args: ["--enable-unsafe-swiftshader"],
  });
  try {
    const a = await browser.newPage({ viewport: { width: 960, height: 640 } });
    const b = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
    const errors: string[] = [];
    for (const page of [a, b]) {
      page.on("pageerror", error => errors.push(error.name));
      await page.goto(base);
    }
    const create = a.getByRole("button", { name: "Create room" });
    await create.waitFor();
    if (process.env.STUDIO_SCREENSHOT) await a.screenshot({ path: process.env.STUDIO_SCREENSHOT });
    async function pair() {
      await create.click();
      await b.locator("#invite").fill(await a.locator('input[aria-label="Invite code"]').inputValue());
      await b.getByRole("button", { name: "Join room" }).tap();
    }
    const ready = async () => {
      await a.locator("#score").filter({ hasText: "P1" }).waitFor();
      await b.locator("#score").filter({ hasText: "P2" }).waitFor();
      for (const page of [a, b])
        await page.locator('dialog[aria-labelledby="title"]').waitFor({ state: "hidden" });
    };
    let loads = 0;
    await a.evaluate(() => {
      window.addEventListener(
        "simwren:draw",
        () => {
          document.body.dataset.firstDraw = document.querySelector("#score")?.textContent ?? "";
        },
        { once: true },
      );
    });
    await a.route(
      "**/level.json",
      async route => {
        if (++loads === 1) return route.abort("connectionreset");
        await new Promise(resolve => setTimeout(resolve, 5500));
        await route.continue();
      },
      { times: 2 },
    );
    let interrupted = false;
    await b.route(
      "**/level.json",
      async route => {
        interrupted = true;
        await b.evaluate(() => window.dispatchEvent(new Event("offline")));
        await route.abort("internetdisconnected");
        await b.evaluate(() => window.dispatchEvent(new Event("online")));
      },
      { times: 1 },
    );
    await pair();
    await ready();
    assert(interrupted);
    assert.equal(loads, 2);
    assert.match((await a.locator("body").getAttribute("data-first-draw")) ?? "", /P1/);
    for (const modal of [false, true]) {
      // A release inside the modal does not reach window.onkeyup.
      await a.keyboard.down("a");
      const options = a.getByRole("button", { name: "Room options" });
      if (modal) await options.click();
      else await options.focus();
      await a.keyboard.up("a");
      if (modal) await a.getByRole("button", { name: "Back to game" }).click();
      else await options.blur();
      const stuck = await a.evaluate(async () => {
        const send = WebSocket.prototype.send;
        let left = false;
        WebSocket.prototype.send = function (data) {
          if (typeof data === "string" && JSON.parse(data).input?.x === -1) left = true;
          send.call(this, data);
        };
        try {
          await new Promise(resolve => setTimeout(resolve, 300));
          return left;
        } finally {
          WebSocket.prototype.send = send;
        }
      });
      assert(!stuck);
    }
    await a.getByText("Talk to the ranger").click();
    await a.getByText("Take a lantern").click();
    await a.getByText("Brass lantern").waitFor();
    await b.getByText("Talk to the ranger").tap();
    await b.getByText("Take a map").tap();
    await b.getByText("Trail map").waitFor();
    assert(await a.getByText("Trail map").isHidden());
    assert(await b.getByText("Brass lantern").isHidden());
    const counts = await manage(container, "drain");
    assert(counts.ok && counts.playing === 2 && counts.paused === 0);
    const blocked = peer(base.replace("http:", "ws:") + "/play", { type: "create" });
    assert.equal(await blocked.closed, 4011);
    await b.goto("about:blank");
    await a.getByText("Match paused").waitFor();
    await b.goto(base);
    await ready();
    await b.reload();
    await ready();
    await b.getByText("Trail map").waitFor();
    await a.getByText("Brass lantern").waitFor();
    await Promise.all([a.keyboard.down("d"), b.keyboard.down("d")]);
    for (const page of [a, b])
      await page.locator("#score").filter({ hasText: "Level complete!" }).waitFor({ timeout: 5000 });
    for (const page of [a, b]) await page.keyboard.up("d");
    await a.getByRole("button", { name: "Room options" }).click();
    await a.getByRole("button", { name: "End match" }).click();
    await a.getByRole("button", { name: "End for everyone" }).click();
    await create.waitFor();
    assert((await manage(container, "open")).ok);
    await a.route("**/level.json", async route => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...(await response.json()), name: "Replacement" } });
    });
    await pair();
    await ready();
    await a.locator("strong").filter({ hasText: "Replacement" }).waitFor();
    await a.locator("#score").filter({ hasText: "Custom rules" }).waitFor();
    await a.getByText("Talk to the ranger").waitFor();
    assert(await a.getByText("Brass lantern").isHidden());
    assert(await b.getByText("Trail map").isHidden());
    // A fresh room on the same page must restore the effect loop after disconnect.
    const flakes = await a.evaluate(async () => {
      const gl = document.querySelector("canvas")?.getContext("webgl2");
      if (!gl) throw new Error("Missing WebGL");
      const draw = gl.drawArraysInstanced;
      let snow = false;
      gl.drawArraysInstanced = (...args) => {
        if (args[3] === 240) snow = true;
        draw.apply(gl, args);
      };
      try {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return snow;
      } finally {
        gl.drawArraysInstanced = draw;
      }
    });
    assert(flakes);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}

try {
  const source = join(dir, "source.json");
  const tar = join(dir, "game.tar");
  writeFileSync(
    source,
    JSON.stringify({
      ...puzzle,
      panels: starter,
      appearance: { sun: "west", shadows: "off", fog: "clear", particles: "snow", reduced: false },
    }),
  );
  execFileSync(process.execPath, ["dist/examples/studio/export.js", source, tar]);
  execFileSync("tar", ["xf", tar, "-C", dir]);
  const build = () => docker("build", "-q", dir);
  const image = build();
  const live = await healthy(image);
  assert.equal(
    docker("exec", live.container, "node", "-p", "require('fs').existsSync('source.json')"),
    "false",
  );
  const a = peer<State>(live.url, { type: "create" });
  await a.until(f => f.phase === "waiting");
  const invite = a.seat.invite;
  assert(invite);
  const b = peer<State>(live.url, { type: "join", invite });
  await b.until(f => f.phase === "playing");
  await a.until(f => f.phase === "playing");
  b.send({ x: 1, z: 0 });
  await a.until(f => f.state.players[1]?.x === 2.25);
  if (process.env.CHROME_PATH) await browserCheck(live.base, live.container);
  b.socket.terminate();
  const paused = await a.until(f => f.phase === "paused");
  if (!process.env.CHROME_PATH) {
    console.log("Set CHROME_PATH for the browser check.");
    const other = peer<State>(live.url, { type: "create" });
    await other.until(f => f.phase === "waiting");
    assert.notEqual(other.frame.roomId, paused.roomId);
    assert.equal(other.frame.state.players[1]?.x, 2);
    other.socket.terminate();
  }
  const resumed = peer<State>(live.url, { type: "resume", token: b.seat.token });
  const frame = await resumed.until(f => f.phase === "playing");
  assert.equal(frame.slot, b.seat.slot);
  assert.equal(frame.roomId, paused.roomId);
  assert.deepEqual(frame.state, paused.state);
  writeFileSync(join(dir, "level.json"), "{}");
  const bad = await start(build());
  if (bad.ok) containers.add(bad.container);
  assert(!bad.ok && bad.code === "health");
  resumed.send({ x: 1, z: 0 });
  await a.until(f => f.state.players[1]?.x === 2.5);
  docker("rm", "-f", live.container);
  containers.delete(live.container);
  const restored = await healthy(image);
  const stale = peer(restored.url, { type: "resume", token: resumed.seat.token });
  assert.equal(await stale.closed, 4003);
  const fresh = peer<State>(restored.url, { type: "create" });
  await fresh.until(f => f.phase === "waiting");
  assert.equal(fresh.frame.state.players[1]?.x, 2);
  fresh.socket.terminate();
  console.log("Studio container, invite, recovery, failed update and rollback passed.");
} finally {
  for (const id of containers) docker("rm", "-f", id);
  rmSync(dir, { recursive: true, force: true });
}
