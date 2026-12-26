import assert from "node:assert/strict";
import { once } from "node:events";
import type { BrowserContextOptions } from "playwright-core";
import { bots } from "../examples/harbour/bot.ts";
import { goal, type Move, type State } from "../examples/harbour/game.ts";
import { createHarbourHost, createHarbourRooms } from "../examples/harbour/serve.ts";
import type { Snapshot } from "../src/game.ts";
import { chosenParts, launchChrome } from "./chrome.ts";
import { fakeGamepad } from "./input-browser.ts";

declare global {
  interface Window {
    /** Skip WebGL. Software rendering stalls the page, so each snapshot then arrives late. */
    light: boolean;
    /** Each drawn view: the time, the round, the place of the own boat and the marker for the lit buoy. */
    sailed: { at: number; round: number; x: number; z: number; won: boolean; marked: boolean }[];
  }
}

// Set SIMWREN_SHOTS to a directory to save screenshots.
const shots = process.env.SIMWREN_SHOTS;
const sizes = { desk: [1280, 720], phone: [390, 844], side: [844, 390] } as const;
const touch = { hasTouch: true, isMobile: true };
const screen = ([width, height]: readonly [number, number]) => ({ viewport: { width, height } });

const errors: string[] = [];

/** The host is often busy, so wait for a state and give it a long time. */
async function until(ready: () => boolean | Promise<boolean>, reason: string) {
  const limit = Date.now() + 90_000;
  while (!(await ready())) {
    assert(Date.now() < limit, reason);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

async function open(url: string, options: BrowserContextOptions, delayMs = 0) {
  const page = await (await browser.newContext(options)).newPage();
  page.setDefaultTimeout(60_000);
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => {
    if (message.type() === "error") errors.push(message.text());
  });
  let latest: (Snapshot<State> & { epoch?: number; phase?: string }) | undefined;
  const sent: { epoch?: number; input?: Move }[] = [];
  await page.routeWebSocket(/\/play$/, socket => {
    const server = socket.connectToServer();
    const later = (send: () => void) => (delayMs ? setTimeout(send, delayMs) : send());
    server.onMessage(message => {
      latest = JSON.parse(String(message));
      later(() => socket.send(message));
    });
    socket.onMessage(message => {
      sent.push(JSON.parse(String(message)));
      later(() => server.send(message));
    });
  });
  // Wrap the scene module, so the test sees what the client draws.
  await page.route("**/scene.js", route =>
    route.fulfill({
      contentType: "text/javascript",
      body: `import { createScene as create } from "/scene.js?real";
        window.sailed = [];
        export function createScene(canvas, calm) {
          const scene = create(canvas, calm);
          return { ...scene, draw(state, slot) {
            const at = performance.now();
            const place = window.light ? undefined : scene.draw(state, slot);
            const { x, z } = state.boats[slot];
            const marked = !!place && place.x >= 0 && place.y >= 0 && place.x <= innerWidth && place.y <= innerHeight;
            window.sailed.push({ at, round: state.round, x, z, won: state.winner !== null, marked });
            return place;
          } };
        }`,
    }),
  );
  await page.route("**/scene.js?real", async route =>
    route.fulfill({ response: await route.fetch({ url: `${url}/scene.js` }) }),
  );
  await page.goto(url);
  return {
    page,
    sent,
    get frame() {
      assert(latest, "No snapshot yet");
      return latest;
    },
    get state() {
      return this.frame.state;
    },
    ready: () =>
      until(async () => !!latest && (await page.evaluate(() => window.sailed?.length > 2)), "No picture"),
  };
}
type Captain = Awaited<ReturnType<typeof open>>;
type Button = "up" | "left" | "right";

/** Real keys: press and release only what changes. */
function keys({ page }: Captain) {
  const codes = { up: "w", left: "a", right: "d" };
  const down = new Set<Button>();
  return async (wanted: Set<Button>) => {
    for (const name of ["up", "left", "right"] as const) {
      if (wanted.has(name) === down.has(name)) continue;
      if (wanted.has(name)) down.add(name);
      else down.delete(name);
      await (wanted.has(name) ? page.keyboard.down(codes[name]) : page.keyboard.up(codes[name]));
    }
  };
}

/** Real touches on the buttons, with one finger for Go and one to steer. */
async function thumbs({ page }: Captain) {
  const devtools = await page.context().newCDPSession(page);
  const centre = async (id: string) => {
    const box = await page.locator(`#${id}`).boundingBox();
    assert(box, `${id} is hidden`);
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  const spots = { up: await centre("up"), left: await centre("left"), right: await centre("right") };
  let last = "";
  return async (wanted: Set<Button>) => {
    const names = [...wanted].sort();
    if (names.join() === last) return;
    // Lift all fingers first, because a new touch point must not slide from one button to the other.
    if (last) await devtools.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    last = names.join();
    const touchPoints = names.map((name, id) => ({ id, ...spots[name] }));
    for (let count = 1; count <= touchPoints.length; count++)
      await devtools.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: touchPoints.slice(0, count),
      });
  };
}

type Input = (wanted: Set<Button>) => Promise<void>;

/** Follow a plan with full presses, as a person does, until `done`. */
async function sail(
  captains: [Captain, Input, (state: State) => Move | null][],
  done: () => boolean,
  reason: string,
) {
  const limit = Date.now() + 240_000;
  while (!done()) {
    assert(Date.now() < limit, reason);
    await Promise.all(
      captains.map(([captain, input, plan]) => {
        const move = plan(captain.state);
        const wanted = new Set<Button>();
        const { speed = 0 } = captain.state.boats[captain.frame.slot] ?? {};
        // Release Go for a tight turn, but keep some speed, because a boat at rest cannot turn.
        if (move && (move.throttle > 50 || speed < 4)) wanted.add("up");
        if (move && move.steer < -25) wanted.add("left");
        if (move && move.steer > 25) wanted.add("right");
        return input(wanted);
      }),
    );
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  for (const [, input] of captains) await input(new Set());
}
const plan = (slot: number) => {
  const bot = bots[slot];
  assert(bot);
  return bot;
};

/** Two pages with software rendering starve a busy host, so sail without pictures and draw again to look. */
const draw = ({ page }: Captain, on: boolean) =>
  page.evaluate(light => {
    window.light = light;
  }, !on);
const save = async (captain: Captain, name: string) => {
  const { page } = captain;
  await draw(captain, true);
  const count = await page.evaluate(() => window.sailed.length);
  await page.waitForFunction(n => window.sailed.length > n + 1, count);
  if (shots) await page.screenshot({ path: `${shots}/harbour-${name}.png` });
};

/** The largest step of the own boat between two pictures, beyond the way at full speed. */
async function largestStep({ page }: Captain, name: string) {
  const views = await page.evaluate(() => window.sailed);
  let worst = 0;
  for (const [i, view] of views.entries()) {
    const before = views[i - 1];
    if (!before || before.round !== view.round) continue;
    const metres = Math.hypot(view.x - before.x, view.z - before.z);
    worst = Math.max(worst, metres - (10.7 * (view.at - before.at)) / 1000);
  }
  const marked = views.filter(view => view.marked).length;
  console.log(`${name}: ${views.length} pictures, step ${worst.toFixed(2)} m, marker on ${marked} pictures`);
  return { worst, views };
}

/** Every part must fit the window, and no part may cover another. */
async function checkLayout({ page }: Captain) {
  const before = page.viewportSize();
  assert(before);
  for (const size of Object.values(sizes)) {
    await page.setViewportSize({ width: size[0], height: size[1] });
    const faults = await page.evaluate(() => {
      const parts = [...document.querySelectorAll<HTMLElement>("header > div, #replay, footer, nav button")]
        .filter(part => part.checkVisibility())
        .map(part => ({ name: part.id || part.tagName, box: part.getBoundingClientRect() }));
      const room = [...document.body.children]
        .map(child => child.shadowRoot?.querySelector<HTMLElement>("#options"))
        .find(node => node?.checkVisibility());
      if (room) parts.push({ name: "room", box: room.getBoundingClientRect() });
      return parts.flatMap(({ name, box }, i) => [
        ...(box.left < 0 || box.top < 0 || box.right > innerWidth || box.bottom > innerHeight
          ? [`${name} is outside`]
          : []),
        ...parts
          .slice(i + 1)
          .filter(
            ({ box: b }) =>
              box.left < b.right && b.left < box.right && box.top < b.bottom && b.top < box.bottom,
          )
          .map(other => `${name} covers ${other.name}`),
      ]);
    });
    assert.deepEqual(faults, [], size.join("×"));
  }
  await page.setViewportSize(before);
}

type Host = ReturnType<typeof createHarbourHost> | ReturnType<typeof createHarbourRooms>;
async function serve(host: Host, play: (url: string) => Promise<void>) {
  host.server.listen(0, "127.0.0.1");
  await once(host.server, "listening");
  const address = host.server.address();
  assert(address && typeof address === "object");
  try {
    await play(`http://127.0.0.1:${address.port}`);
  } finally {
    for (const context of browser.contexts()) await context.close();
    for (const socket of host.sockets.clients) socket.terminate();
    host.sockets.close();
    host.server.close();
    if ("rooms" in host) await host.rooms.stop();
  }
}

const parts: Record<string, () => Promise<void>> = {
  /** One player finishes a race with the keyboard and watches the replay. */
  solo: () =>
    serve(createHarbourHost(), async url => {
      const desk = await open(url, screen(sizes.desk));
      const { page } = desk;
      await desk.ready();
      await save(desk, "desk-start");
      await checkLayout(desk);
      // The check resizes the window before the canvas follows, so start the record here.
      await page.evaluate(() => {
        window.sailed = [];
      });
      const input = keys(desk);
      await sail([[desk, input, plan(0)]], () => desk.state.scores[0] === 1, "No first buoy");
      await save(desk, "desk-race");
      await sail([[desk, input, plan(0)]], () => desk.state.winner !== null, "No win");
      assert.deepEqual([desk.state.winner, desk.state.scores], [0, [goal, 0]]);
      console.log(`solo race: ${(desk.state.clock * 0.05).toFixed(1)} s`);
      await page
        .locator("#banner")
        .filter({ hasText: /Finished!.*Best \d+\.\d s/ })
        .waitFor();
      await save(desk, "desk-finish");
      // Before a win, the marker always shows the way to the lit buoy.
      const { views } = await largestStep(desk, "solo");
      const race = views.filter(({ round, won }) => round === 1 && !won);
      const lost = race.filter(({ marked }) => !marked);
      assert(
        race.length > 0 && !lost.length,
        `The marker was lost on ${lost.length} of ${race.length} pictures`,
      );

      await page.getByRole("button", { name: "Replay", exact: true }).click();
      await page.locator("#replay.on").waitFor();
      // A held key does nothing during a replay.
      await until(() => desk.state.round === 2 && !desk.state.startIn, "No second race");
      const { x } = desk.state.boats[0] ?? {};
      await page.keyboard.down("w");
      const { clock } = desk.state;
      await until(() => desk.state.clock > clock + 20, "The race stopped");
      assert.equal(desk.state.boats[0]?.x, x);
      await save(desk, "desk-replay");
      await page.getByRole("button", { name: "Live" }).click();
      await page.locator("#replay:not(.on)").waitFor();
      await page.keyboard.up("w");

      // The left stick sails and the right stick turns the camera.
      await fakeGamepad(page);
      await page.evaluate(() => window.simwrenPad?.tilt(0, -1));
      await until(() => (desk.state.boats[0]?.speed ?? 0) > 3, "The stick does not sail");
      await page.evaluate(() => window.simwrenPad?.tilt(0, 0));
      const place = () =>
        page.locator("#pointer").evaluate(node => new DOMMatrix(getComputedStyle(node).transform).e);
      const from = await place();
      await page.evaluate(() => window.simwrenPad?.tilt(0, 0, 1, 0));
      await until(async () => Math.abs((await place()) - from) > 60, "The stick does not look");
      await page.evaluate(() => window.simwrenPad?.tilt(0, 0));
    }),

  /** Two players race with keys and touch, with a bump on the way. */
  duo: () =>
    serve(createHarbourHost(), async url => {
      const desk = await open(url, screen(sizes.desk));
      const phone = await open(url, { ...screen(sizes.phone), ...touch });
      await Promise.all([desk.ready(), phone.ready()]);
      await until(() => desk.frame.connected.every(Boolean), "No second player");
      await phone.page.locator("#scores").filter({ hasText: "Rival" }).waitFor();
      await save(phone, "phone-start");
      const inputs = [keys(desk), await thumbs(phone)] as const;
      await Promise.all([draw(desk, false), draw(phone, false)]);
      // The first captain steers at the other boat.
      const ram = ({ boats: [a, b] }: State): Move | null => {
        if (!a || !b) return null;
        const turn = Math.atan2(b.z - a.z, b.x - a.x) - a.heading;
        return { throttle: 100, steer: 300 * Math.atan2(Math.sin(turn), Math.cos(turn)) };
      };
      await sail(
        [
          [desk, inputs[0], ram],
          [phone, inputs[1], plan(1)],
        ],
        () => (desk.state.boats[1]?.bumps ?? 0) > 0,
        "No bump",
      );
      await Promise.all([save(desk, "desk-bump"), save(phone, "phone-bump")]);
      await Promise.all([draw(desk, false), draw(phone, false)]);
      await sail(
        [
          [desk, inputs[0], plan(0)],
          [phone, inputs[1], plan(1)],
        ],
        () => desk.state.winner !== null && phone.state.winner !== null,
        "No winner",
      );
      const { winner, scores, clock } = desk.state;
      console.log(`two players: ${(clock * 0.05).toFixed(1)} s, ${scores.join("–")}`);
      assert.equal(phone.state.winner, winner);
      const texts = ["You win!", "Your rival wins"];
      if (winner) texts.reverse();
      await desk.page.locator("#banner").filter({ hasText: texts[0] }).waitFor();
      await phone.page.locator("#banner").filter({ hasText: texts[1] }).waitFor();
      await Promise.all([save(desk, "desk-win"), save(phone, "phone-win")]);
    }),

  /** The boat does not jump on a slow link. */
  delay: async () => {
    for (const delayMs of [0, 100, 200]) {
      await serve(createHarbourHost(), async url => {
        const desk = await open(url, screen([480, 300]), delayMs);
        await desk.ready();
        await desk.page.evaluate(() => {
          window.light = true;
          window.sailed = [];
        });
        await sail([[desk, keys(desk), plan(0)]], () => desk.state.scores[0] === 2, "No second buoy");
        const { worst } = await largestStep(desk, `${delayMs} ms each way`);
        assert(worst < 0.5, `The boat jumps ${worst} m at ${delayMs} ms`);
      });
    }
  },

  /** Reduced motion keeps the water, the camera and an idle boat still. */
  still: () =>
    serve(createHarbourHost(), async url => {
      const page = await open(url, { ...screen(sizes.side), ...touch, reducedMotion: "reduce" });
      await page.ready();
      await until(() => page.state.clock > 40, "No start");
      const picture = async () => {
        const count = await page.page.evaluate(() => window.sailed.length);
        await page.page.waitForFunction(n => window.sailed.length > n + 2, count);
        // The top bar shows a running clock, so compare the water only.
        return (await page.page.screenshot({ clip: { x: 250, y: 200, width: 340, height: 180 } })).toString(
          "base64",
        );
      };
      assert.equal(await picture(), await picture());
      await save(page, "side-still");
      await page.page.emulateMedia({ reducedMotion: "no-preference" });
      assert.notEqual(await picture(), await picture());
      const input = await thumbs(page);
      await sail(
        [[page, input, plan(0)]],
        () => page.state.scores[0] === 1,
        "No buoy on a phone on its side",
      );
      await save(page, "side-race");
    }),

  /** A private room pauses when a player leaves, and the room button covers nothing. */
  room: () =>
    serve(createHarbourRooms(), async url => {
      const desk = await open(url, screen(sizes.desk));
      const phone = await open(url, { ...screen(sizes.side), ...touch });
      await desk.page.getByRole("button", { name: "Create room" }).click();
      const code = await desk.page.getByRole("textbox", { name: "Invite code" }).inputValue();
      await phone.page.locator("#invite").fill(code);
      await phone.page.getByRole("button", { name: "Join room" }).tap();
      await Promise.all([desk.ready(), phone.ready()]);
      const input = await thumbs(phone);
      await sail([[phone, input, plan(1)]], () => (phone.state.boats[1]?.speed ?? 0) > 5, "No start");
      await checkLayout(phone);

      // The room pauses under a held key and refuses the stop. The client sends the stop when play resumes.
      await desk.page.keyboard.down("w");
      await until(() => (desk.state.boats[0]?.speed ?? 0) > 3, "The desktop does not sail");
      await phone.page.goto("about:blank");
      await desk.page.getByText("Match paused").waitFor();
      await desk.page.keyboard.up("w");
      await phone.page.goto(url);
      await until(() => desk.frame.phase === "playing", "The room did not resume");
      const { epoch } = desk.frame;
      const next = () => desk.sent.find(message => message.epoch === epoch && message.input);
      await until(() => !!next(), "The room never got the stop");
      assert.deepEqual(next()?.input, { throttle: 0, steer: 0 });

      await phone.page.close();
      await desk.page.getByText("Match paused").waitFor();
      await save(desk, "desk-pause");
    }),
};

const chosen = chosenParts(Object.keys(parts));
const browser = await launchChrome({ args: ["--enable-unsafe-swiftshader"] });
try {
  for (const name of chosen) await parts[name]?.();
  assert.deepEqual(errors, []);
  console.log(`Harbour Run browser check passed: ${chosen.join(", ")}`);
} finally {
  await browser.close();
}
