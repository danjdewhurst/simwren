import assert from "node:assert/strict";
import { once, EventEmitter } from "node:events";
import type { AddressInfo } from "node:net";
import { createCastleHost, createCastleRooms } from "../examples/castle-crash/serve.ts";
import { launchChrome } from "./chrome.ts";
import { restoreContext } from "./context-loss.ts";

const browser = await launchChrome({ args: ["--enable-unsafe-swiftshader"] });
const { server, sockets } = createCastleHost();
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const url = "http://127.0.0.1:" + address.port;
  const player = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors: string[] = [];
  player.on("pageerror", e => {
    errors.push(e.message);
  });
  // Delay the bot packet to expose the gap before the next player snapshot.
  await player.addInitScript(() => {
    let count = 0;
    // Snapshots of the solo match that the player gets after both connections have seen it.
    let extra = 0;
    const ready = new Set<WebSocket>();
    window.WebSocket = class extends WebSocket {
      readonly isBot = ++count === 2;
      constructor(url: string | URL) {
        super(url);
        this.addEventListener("message", event => {
          if (!JSON.parse(event.data).connected.every(Boolean)) return;
          if (!this.isBot && ready.size === 2) extra++;
          ready.add(this);
        });
      }
      override send(data: Parameters<WebSocket["send"]>[0]) {
        if (!this.isBot) {
          document.body.dataset.firstShotWait ??= String(extra);
          return super.send(data);
        }
        setTimeout(() => {
          document.body.dataset.replayBlocked = String(
            document.querySelector<HTMLButtonElement>("#replay")?.disabled,
          );
          super.send(data);
        }, 400);
      }
    };
  });
  await player.goto(url);
  await player.getByText("Your turn", { exact: false }).waitFor();
  await player.getByRole("button", { name: "Top view" }).click();
  await player.getByRole("button", { name: "Side view" }).click();
  await player.getByRole("button", { name: "Bomb", exact: true }).click();
  await player.getByRole("button", { name: "Boulder", exact: true }).click();
  // This shot hits the crown itself. The bot still gets one shot, and its first one is weak.
  await player.locator("#power").fill("90");
  await player.locator("#fire").click();
  await player.getByText("Bot’s turn · Last shot").waitFor();
  // The first shot leaves as soon as the bot joins, not with the next idle snapshot.
  assert.equal(await player.locator("body").getAttribute("data-first-shot-wait"), "0");
  await player.locator("#replay").click();
  // A solo replay lasts longer than the bot delay and returns to live play on its own.
  await player.waitForTimeout(2000);
  assert.equal(await player.locator("#replay").textContent(), "Back to live");
  // The replay runs at the drawing speed, which software WebGL on a busy host can slow down a lot.
  await player.getByText("Victory!").waitFor({ timeout: 120_000 });
  assert.equal(await player.locator("body").getAttribute("data-replay-blocked"), "true");
  await player.locator("#replay").click();
  await player.getByText("Back to live").click();
  await player.getByText("Rematch").click();
  // The bot starts the second round. It sinks the crown in a few shots if the player always misses.
  await player.getByText("Bot’s turn", { exact: true }).waitFor();
  assert(await player.locator("#fire").isDisabled());
  await player.locator("#power").fill("0");
  const defeat = player.getByText("Defeat");
  for (let shot = 0; shot < 6 && !(await defeat.count()); shot++) {
    await player
      .locator("#status")
      .filter({ hasText: /Your turn|Defeat/ })
      .waitFor({ timeout: 60_000 });
    if (await defeat.count()) break;
    await player.locator("#fire").click();
    await player
      .locator("#status")
      .filter({ hasText: /Bot’s turn|Defeat/ })
      .waitFor({ timeout: 60_000 });
  }
  await defeat.waitFor();
  await player.getByText("Rematch").click();
  await player.getByText("Your turn", { exact: false }).waitFor();
  const [owner, bot] = [...sockets.clients];
  assert(owner && bot);
  const closed = once(bot, "close", { signal: AbortSignal.timeout(5000) });
  owner.terminate();
  await closed;
  assert.equal(sockets.clients.size, 0);
  await player.close();
  const left = await browser.newPage({ viewport: { width: 390, height: 844 } });
  left.on("pageerror", e => {
    errors.push(e.message);
  });
  await left.goto(url);
  await left.getByText("Your turn", { exact: false }).waitFor();
  const right = await browser.newPage();
  right.on("pageerror", e => {
    errors.push(e.message);
  });
  await right.goto(url);
  await right.getByText("Rival’s turn").waitFor();
  assert(await right.locator("#fire").isDisabled());
  await left.locator("#power").fill("90");
  await left.locator("#fire").click();
  await right.getByText("Your turn · Last shot").waitFor();
  await left.getByText("Rival’s turn · Last shot").waitFor();
  assert(await right.locator("#fire").isEnabled());
  assert(await left.locator("#fire").isDisabled());
  await right.locator("#power").fill("90");
  await right.locator("#fire").click();
  await right.getByText("Last shot in flight").waitFor();
  for (const page of [left, right]) await page.getByText("Draw", { exact: true }).waitFor();
  // The other player starts the next round.
  await left.getByText("Rematch").click();
  await right.getByText("Your turn · Sink the crown").waitFor();
  await left.getByText("Rival’s turn", { exact: true }).waitFor();
  await right.locator("#fire").click();
  await right.getByText("Shot 1 in flight").waitFor();
  await right.close();
  await left.close();
  const delayed = await browser.newPage();
  let connections = 0;
  const events = new EventEmitter();
  const requested = once(events, "requested", { signal: AbortSignal.timeout(30000) });
  await delayed.routeWebSocket("**/play", async socket => {
    if (++connections === 2) {
      events.emit("requested");
      await once(events, "release");
    }
    socket.connectToServer();
  });
  await delayed.goto(url);
  await delayed.locator("#fire").click();
  await requested;
  const guest = await browser.newPage();
  await guest.goto(url);
  await delayed.getByText("Rival", { exact: true }).waitFor();
  await guest.close();
  await delayed.getByText("Open", { exact: true }).waitFor();
  events.emit("release");
  await delayed.locator("#fire:enabled").waitFor();
  assert.equal(await delayed.locator("#blue").textContent(), "Open");
  await delayed.close();
  // Reduced motion holds the camera still for a shot and its replay. A change of the setting applies at once.
  const steady = await browser.newPage({ reducedMotion: "reduce" });
  steady.on("pageerror", e => {
    errors.push(e.message);
  });
  await steady.addInitScript(() => {
    // The sun has its own fixed view for shadows, so record each different view.
    const names = new WeakMap<WebGLUniformLocation, string>();
    const views = new Set<string>();
    Object.assign(window, { views });
    const gl = WebGL2RenderingContext.prototype;
    const { getUniformLocation, uniformMatrix4fv } = gl;
    gl.getUniformLocation = function (program, name) {
      const location = getUniformLocation.call(this, program, name);
      if (location) names.set(location, name);
      return location;
    };
    gl.uniformMatrix4fv = function (location, ...rest) {
      if (location && names.get(location) === "viewMatrix") views.add(String([...rest[1]]));
      return uniformMatrix4fv.call(this, location, ...rest);
    };
  });
  const views = () => steady.evaluate(() => (window as unknown as { views: Set<string> }).views.size);
  await steady.goto(url);
  await steady.locator("#fire:enabled").waitFor();
  await steady.waitForFunction(() => (window as unknown as { views: Set<string> }).views.size > 0);
  const wide = await views();
  await steady.locator("#fire").click();
  await steady.getByText("Bot’s turn").waitFor();
  await steady.getByText("Your turn", { exact: false }).waitFor();
  assert.equal(await views(), wide);
  await steady.locator("#replay").click();
  await steady.waitForTimeout(1500);
  assert.equal(await steady.locator("#replay").textContent(), "Back to live");
  // Stop the replay on this frame, so only the change of the setting can draw the scene again.
  await steady.evaluate(() => {
    for (let id = 1; id < 10_000; id++) clearInterval(id);
  });
  await steady.waitForTimeout(200);
  assert.equal(await views(), wide);
  await steady.emulateMedia({ reducedMotion: "no-preference" });
  await steady.waitForFunction(
    count => (window as unknown as { views: Set<string> }).views.size > count,
    wide,
  );
  await steady.close();
  // Without WebGL 2 the page says what it needs.
  const plain = await browser.newPage();
  await plain.addInitScript(() => {
    HTMLCanvasElement.prototype.getContext = () => null;
  });
  await plain.goto(url);
  await plain.getByText("Castle Crash requires WebGL 2.").waitFor();
  assert(await plain.locator("#fire").isDisabled());
  await plain.close();
  // In a private room the lobby adds the bot, and each new room starts a new match.
  const rooms = createCastleRooms();
  rooms.server.listen(0, "127.0.0.1");
  await once(rooms.server, "listening");
  try {
    const host = await browser.newPage();
    host.on("pageerror", e => {
      errors.push(e.message);
    });
    await host.goto(`http://127.0.0.1:${(rooms.server.address() as AddressInfo).port}/`);
    for (let match = 0; match < 2; match++) {
      await host.getByRole("button", { name: "Create room" }).click();
      await host.getByRole("button", { name: "Play with a bot" }).click();
      await host.locator("#fire:enabled").waitFor();
      assert.equal(await host.locator("#blue").textContent(), "Bot");
      // The weakest shot falls into the sea, so the bot gets its turn and gives it back.
      await host.locator("#power").fill("0");
      await host.locator("#fire").click();
      await host.getByText("Bot’s turn").waitFor();
      await host.getByText("Shot 2 in flight").waitFor();
      await host.getByText(/Your turn|Defeat/).waitFor({ timeout: 120_000 });
      await host.getByRole("button", { name: "Room options" }).click();
      await host.getByRole("button", { name: "End match" }).click();
      await host.getByRole("button", { name: "End for everyone" }).click();
    }
    // A reload draws the same castle. This shot drops the top of a keep to the height where side towers have roofs.
    const picture = () =>
      host.screenshot({
        style: "* { visibility: hidden !important } canvas { visibility: visible !important }",
      });
    await host.setViewportSize({ width: 640, height: 480 });
    await host.getByRole("button", { name: "Create room" }).click();
    const code = await host.getByRole("textbox", { name: "Invite code" }).inputValue();
    const friend = await browser.newPage({ viewport: { width: 320, height: 240 } });
    await friend.goto(host.url());
    await friend.locator("#invite").fill(code);
    await friend.getByRole("button", { name: "Join room" }).click();
    await host.locator("#fire:enabled").waitFor();
    await host.getByRole("button", { name: "Wrecker", exact: true }).click();
    await host.locator("#power").fill("75");
    await host.locator("#fire").click();
    await host.getByText("Shot 1 in flight").waitFor();
    await host.getByText("Rival’s turn").waitFor({ timeout: 120_000 });
    const before = await picture();
    await host.reload();
    await host.getByText("Rival’s turn").waitFor();
    // The aim dots follow the controls, which start again after a reload.
    await host.locator("#power").fill("75");
    assert(before.equals(await picture()), "A reload changed the castle");
    // No snapshot changes the picture now, so the client must draw it again itself.
    await restoreContext(host);
    assert(before.equals(await picture()), "The castle did not return with the WebGL context");
    await friend.close();
    await host.close();
  } finally {
    await rooms.rooms.stop();
    for (const socket of rooms.sockets.clients) socket.terminate();
    rooms.sockets.close();
    rooms.server.close();
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  sockets.close();
  server.close();
}
