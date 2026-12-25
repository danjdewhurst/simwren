import assert from "node:assert/strict";
import { once } from "node:events";
import type { BrowserContextOptions } from "playwright-core";
import { bots } from "../examples/lantern-leap/bot.ts";
import { finished, game, move, type State } from "../examples/lantern-leap/game.ts";
import { courses } from "../examples/lantern-leap/levels.ts";
import { type Move, size } from "../examples/lantern-leap/motion.ts";
import { createLeapHost, createLeapRooms } from "../examples/lantern-leap/serve.ts";
import type { Snapshot } from "../src/game.ts";
import { launchChrome } from "./chrome.ts";
import { fakeGamepad } from "./input-browser.ts";

declare global {
  interface Window {
    /** Each drawn view: the time and the place of the own runner. */
    leaps: { at: number; level: number; falls: number; x: number; y: number; over: number }[];
    /** Each command that the page sent. */
    sent: string[];
    /** True while the page gets no animation frames, as in a hidden tab. */
    stopped: boolean;
    resume?: () => void;
  }
}

// Set SIMWREN_SHOTS to a directory to save screenshots.
const shots = process.env.SIMWREN_SHOTS;
const sizes = { desk: [1280, 720], phone: [390, 844], side: [844, 390] } as const;
const touch = { hasTouch: true, isMobile: true };
const screen = ([width, height]: readonly [number, number]) => ({ viewport: { width, height } });

const browser = await launchChrome();
const errors: string[] = [];

/** The host is often busy, so wait for a state and give it a long time. */
async function until(ready: () => boolean | Promise<boolean>, reason: string) {
  const limit = Date.now() + 90_000;
  while (!(await ready())) {
    assert(Date.now() < limit, reason);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

async function open(url: string, options: BrowserContextOptions, delayMs = 0, stopped = false) {
  const page = await (await browser.newContext(options)).newPage();
  page.setDefaultTimeout(60_000);
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.addInitScript(start => {
    window.leaps = [];
    window.stopped = start;
    const request = window.requestAnimationFrame.bind(window);
    const waiting: FrameRequestCallback[] = [];
    window.requestAnimationFrame = callback =>
      request(now => {
        if (window.stopped) waiting.push(callback);
        else callback(now);
      });
    window.resume = () => {
      for (const callback of waiting.splice(0)) window.requestAnimationFrame(callback);
    };
  }, stopped);
  let latest: (Snapshot<State> & { epoch?: number; phase?: string }) | undefined;
  await page.routeWebSocket(/\/play$/, socket => {
    const server = socket.connectToServer();
    const later = (send: () => void) => (delayMs ? setTimeout(send, delayMs) : send());
    server.onMessage(message => {
      const frame = JSON.parse(String(message));
      if (frame.state) latest = frame;
      later(() => socket.send(message));
    });
    socket.onMessage(message => later(() => server.send(message)));
  });
  // Wrap the scene module, so the test sees what the client draws.
  await page.route("**/scene.js", route =>
    route.fulfill({
      contentType: "text/javascript",
      body: `import { createScene as create } from "/scene.js?real";
        export function createScene(canvas) {
          const scene = create(canvas);
          return { ...scene, draw(state, slot, ...rest) {
            const { x, y, falls } = state.players[slot];
            window.leaps.push({ at: performance.now(), level: state.level, falls, x, y, over: state.over });
            return scene.draw(state, slot, ...rest);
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
    /** The page got a snapshot. */
    get live() {
      return !!latest;
    },
    get frame() {
      assert(latest, "No snapshot yet");
      return latest;
    },
    get state() {
      return this.frame.state;
    },
    get me() {
      const player = this.state.players[this.frame.slot];
      assert(player);
      return player;
    },
    ready: () =>
      until(async () => !!latest && (await page.evaluate(() => window.leaps?.length > 2)), "No picture"),
  };
}
type Runner = Awaited<ReturnType<typeof open>>;
type Button = "left" | "right" | "jump";
type Input = (wanted: Set<Button>) => Promise<unknown>;

/** Real keys: press and release only what changes. */
function keys({ page }: Runner): Input {
  const codes = { left: "a", right: "ArrowRight", jump: "Space" };
  const down = new Set<Button>();
  return async wanted => {
    for (const name of ["left", "right", "jump"] as const) {
      if (wanted.has(name) === down.has(name)) continue;
      if (wanted.has(name)) down.add(name);
      else down.delete(name);
      await (wanted.has(name) ? page.keyboard.down(codes[name]) : page.keyboard.up(codes[name]));
    }
  };
}

/** Real touches on the buttons, with one thumb to run and one to jump. */
async function thumbs({ page }: Runner): Promise<Input> {
  const devtools = await page.context().newCDPSession(page);
  const spots = new Map<Button, { x: number; y: number; id: number }>();
  for (const [id, name] of (["left", "right", "jump"] as const).entries()) {
    const box = await page.locator(`#${name}`).boundingBox();
    assert(box, `${name} is hidden`);
    spots.set(name, { x: box.x + box.width / 2, y: box.y + box.height / 2, id });
  }
  let last: Button[] = [];
  return async wanted => {
    const kept = last.filter(name => wanted.has(name));
    const point = (name: Button) => spots.get(name) as { x: number; y: number; id: number };
    const lifted = last.filter(name => !wanted.has(name));
    // A touchEnd names the fingers that lift.
    if (lifted.length)
      await devtools.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: lifted.map(point) });
    const next = [...kept, ...[...wanted].filter(name => !kept.includes(name))];
    if (next.length > kept.length)
      await devtools.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: next.map(point) });
    last = next;
  };
}

/** Let a bot play through real keys or touches until `done`. */
async function play(runners: [Runner, Input][], done: () => boolean, reason: string) {
  const limit = Date.now() + 120_000;
  await Promise.all(
    runners.map(async ([runner, input]) => {
      let seen = -1;
      let jumping = false;
      let sent: { x: number; jump: boolean; tick: number } | undefined;
      // The usual number of ticks before the room uses an input. A busy host needs more.
      let late = 1;
      const issued: { tick: number; plan: Move }[] = [];
      while (!done()) {
        assert(Date.now() < limit, `${reason}: ${JSON.stringify(runner.me)}`);
        await new Promise(resolve => setTimeout(resolve, 5));
        const { frame, state } = runner;
        const { slot, tick = 0 } = frame;
        const { hold } = runner.me;
        if (tick === seen) continue;
        seen = tick;
        if (sent && hold.x === sent.x && hold.jump === sent.jump) {
          late += (Math.min(5, tick - sent.tick - 1) - late) * 0.3;
          sent = undefined;
        }
        // Plan from the place where the input arrives. Earlier inputs are still on their way to the room.
        let ahead = state;
        const ticks = Math.round(late);
        for (let step = 0; step < ticks; step++) {
          const held = ahead.players[slot]?.hold ?? hold;
          const plan = issued.findLast(entry => entry.tick <= tick - ticks + step)?.plan ?? held;
          // Only a new press adds to the count of the room.
          const input = { ...plan, presses: (held.presses + Number(plan.jump && !held.jump)) % 256 };
          const players = ahead.players.map((player, i) => (i === slot ? move(ahead, i, input) : player));
          ahead = { ...ahead, players, clock: ahead.clock + 1 };
        }
        const plan = bots[slot]?.(ahead) ?? { ...hold, x: 0, jump: false };
        issued.push({ tick, plan });
        if (issued.length > 12) issued.shift();
        const wanted = new Set<Button>();
        if (plan.x) wanted.add(plan.x > 0 ? "right" : "left");
        // Lift the thumb first for a new press.
        if (plan.jump && jumping && plan.presses !== hold.presses) await input(wanted);
        if (plan.jump) wanted.add("jump");
        jumping = plan.jump;
        if (!sent && (plan.x !== hold.x || plan.jump !== hold.jump))
          sent = { x: plan.x, jump: plan.jump, tick };
        await input(wanted);
      }
      await input(new Set());
    }),
  );
}

const save = async ({ page }: Runner, name: string) => {
  const count = await page.evaluate(() => window.leaps.length);
  await page.waitForFunction(n => window.leaps.length > n + 1, count);
  if (shots) await page.screenshot({ path: `${shots}/lantern-leap-${name}.png` });
};

/** The largest step of the own runner between two pictures, beyond the way at the highest speed. */
async function largestStep({ page }: Runner, name: string) {
  const views = await page.evaluate(() => window.leaps);
  let worst = 0;
  for (const [i, view] of views.entries()) {
    const before = views[i - 1];
    if (!before || before.level !== view.level || before.falls !== view.falls) continue;
    const ticks = (view.at - before.at) / game.tickMs;
    worst = Math.max(
      worst,
      Math.abs(view.x - before.x) - 5.5 * ticks,
      Math.abs(view.y - before.y) - 18 * ticks,
    );
  }
  const gaps = views.slice(1).map((view, i) => view.at - (views[i]?.at ?? 0));
  gaps.sort((a, b) => a - b);
  console.log(
    `${name}: ${views.length} pictures, median gap ${gaps[gaps.length >> 1]?.toFixed(1)} ms, step ${worst.toFixed(1)} units`,
  );
  return worst;
}

/** Every part must fit the window, and no part may cover another. */
async function checkLayout({ page }: Runner) {
  const before = page.viewportSize();
  assert(before);
  for (const [width, height] of Object.values(sizes)) {
    await page.setViewportSize({ width, height });
    const faults = await page.evaluate(() => {
      // Show the countdown too. It never stands together with the banner.
      const left = document.querySelector<HTMLElement>("#left-time");
      if (left?.hidden && document.querySelector<HTMLElement>("#banner")?.hidden) {
        left.textContent = "Level ends in 25 s";
        left.hidden = false;
      }
      const parts = [
        ...document.querySelectorAll<HTMLElement>("header, #replay, #left-time, #banner, footer, nav button"),
      ]
        .filter(part => part.checkVisibility())
        .map(part => ({ name: part.id || part.tagName, box: part.getBoundingClientRect() }));
      const room = [...document.body.children]
        .map(child => child.shadowRoot?.querySelector<HTMLElement>("#options"))
        .find(node => node?.checkVisibility());
      if (room) parts.push({ name: "room", box: room.getBoundingClientRect() });
      const status = document.querySelector("#status");
      const wide = status && status.scrollHeight > status.clientHeight + 1 ? ["The status is cut"] : [];
      return [
        ...wide,
        ...parts.flatMap(({ name, box }, i) => [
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
        ]),
      ];
    });
    assert.deepEqual(faults, [], `${width}×${height}`);
  }
  await page.setViewportSize(before);
}

type Host = ReturnType<typeof createLeapHost> | ReturnType<typeof createLeapRooms>;
async function serve(host: Host, run: (url: string) => Promise<void>) {
  host.server.listen(0, "127.0.0.1");
  await once(host.server, "listening");
  const address = host.server.address();
  assert(address && typeof address === "object");
  try {
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    for (const context of browser.contexts()) await context.close();
    for (const socket of host.sockets.clients) socket.terminate();
    host.sockets.close();
    host.server.close();
    if ("rooms" in host) await host.rooms.stop();
  }
}
/** A match that starts at a lantern of a level, or at another place on the ground after it. 0 is the start. */
function from(level: number, lit: number, place?: { x: number; y: number }) {
  const course = courses[level];
  const lantern = place ?? course?.lanterns[lit - 1];
  const first = game.initial();
  const initial = (): State => ({
    ...first,
    level,
    lit,
    players: first.players.map((player, slot) => {
      const { x, y } = lantern ?? { x: course?.start.x ?? 0, y: (course?.start.y ?? 0) + 16 };
      return { ...player, x: x + (slot ? 8 : -3), y: y - size.height };
    }),
  });
  return createLeapHost(undefined, { ...game, initial });
}

// Start near the end of a level. A busy host plays late, and no runner can fall there.
const lastStep = { x: 84 * 16, y: 128 };
const lastGround = { x: 121 * 16, y: 96 };

const parts: Record<string, () => Promise<void>> = {
  /** One player ends the first level with keys, sees the result and jumps to the next level. */
  solo: () =>
    serve(from(0, 3, lastStep), async url => {
      const desk = await open(url, screen(sizes.desk));
      const { page } = desk;
      await desk.ready();
      await page.locator("#banner").filter({ hasText: "The Causeway" }).waitFor();
      await save(desk, "desk-start");
      await until(() => desk.me.here, "The page does not join");
      await page.evaluate(() => {
        window.leaps = [];
      });
      const input = keys(desk);
      await play([[desk, input]], () => desk.state.over > 0, "The first level does not end");
      console.log(`solo level 1: ${(desk.state.clock * 0.05).toFixed(1)} s, ${desk.me.falls} falls`);
      // The bot shares its process with the room, so a busy host delays both. Only look at the values here.
      await largestStep(desk, "solo");
      await page
        .locator("#banner")
        .filter({ hasText: /complete.*sparks.*Jump to go on/s })
        .waitFor();
      await save(desk, "desk-result");
      await page.keyboard.press("Space");
      await until(() => desk.state.level === 1, "The jump does not go on");
      await page.locator("#banner").filter({ hasText: "Mushroom Cliffs" }).waitFor();

      // The left stick runs and the bottom button jumps.
      await fakeGamepad(page);
      const { x } = desk.me;
      await page.evaluate(() => window.simwrenPad?.tilt(1, 0));
      await until(() => desk.me.x > x + 20, "The stick does not run");
      await page.evaluate(() => window.simwrenPad?.tilt(0, 0));
      await until(() => desk.me.vx === 0, "The stick does not stop");
      const { presses } = desk.me.hold;
      await page.evaluate(() => window.simwrenPad?.set(0, true));
      await until(() => desk.me.hold.presses === presses + 1, "The button does not jump");
      await page.evaluate(() => window.simwrenPad?.set(0, false));
      await until(() => !desk.me.hold.jump, "The button does not stop");
    }),

  /** The end of the last level, the instant replay and a new run. */
  end: () =>
    serve(from(2, 5, lastGround), async url => {
      const side = await open(url, { ...screen(sizes.side), ...touch });
      const { page } = side;
      await side.ready();
      const input = await thumbs(side);
      await play([[side, input]], () => finished(side.state), "The last level does not end");
      await page
        .locator("#banner")
        .filter({ hasText: /You lit the coast.*Best.*Jump to play again/s })
        .waitFor();
      await save(side, "side-end");
      await checkLayout(side);

      await page.getByRole("button", { name: "Replay", exact: true }).tap();
      await page.locator("#replay.on").waitFor();
      // The jump button and the keys do nothing during a replay.
      await page.keyboard.press("Space");
      const { over } = side.state;
      await until(() => side.state.over > over + 10, "The room stopped");
      assert(finished(side.state));
      await save(side, "side-replay");
      await page.getByRole("button", { name: "Live" }).tap();
      await page.locator("#replay:not(.on)").waitFor();
      await page.locator("#jump").tap();
      await until(() => side.state.level === 0 && !side.state.over, "No new run");
      assert.equal(side.me.falls, 0);
      await page.locator("#banner").filter({ hasText: "The Causeway" }).waitFor();
    }),

  /** A paused replay shows each tick completely after a seek in both directions. */
  seek: () =>
    serve(from(2, 5, lastGround), async url => {
      const side = await open(url, { ...screen(sizes.side), ...touch, reducedMotion: "reduce" });
      const { page } = side;
      await side.ready();
      await until(() => side.state.clock > 45, "The room does not start");
      await page.keyboard.down("d");
      await until(() => side.state.over > 5, "The last level does not end");
      await page.keyboard.up("d");
      await page.getByRole("button", { name: "Replay", exact: true }).tap();
      await page.getByRole("button", { name: "Pause", exact: true }).tap();
      const timeline = page.getByRole("slider", { name: "Replay position" });
      const seek = async (tick: number) => {
        await timeline.fill(String(tick));
        // The blend between two seeks ends after two ticks at most.
        const count = await page.evaluate(() => window.leaps.length);
        await page.waitForFunction(
          ([n, wait]) =>
            window.leaps.length > n + 2 && performance.now() - (window.leaps[n]?.at ?? Infinity) > wait,
          [count, 4 * game.tickMs] as const,
        );
        return (await page.locator("#status").textContent()) ?? "";
      };
      // Find the first tick of the result.
      let end = Number(await timeline.getAttribute("max"));
      while ((await seek(end - 1)) === "Every lantern is lit!") end--;
      const picture = async (tick: number, lit: boolean) => {
        assert.equal((await seek(tick)) === "Every lantern is lit!", lit);
        const view = await page.evaluate(() => window.leaps.at(-1));
        assert.equal((view?.over ?? 0) > 0, lit, `The canvas shows another tick than the text at ${tick}`);
        // The bar and the banner are not part of the canvas.
        return (await page.screenshot({ clip: { x: 200, y: 190, width: 440, height: 190 } })).toString(
          "base64",
        );
      };
      // A seek over more than 20 ticks starts the scene again, so this lantern was never lit.
      await seek(Number(await timeline.getAttribute("min")));
      const dark = await picture(end - 1, false);
      const bright = await picture(end, true);
      assert.notEqual(dark, bright);
      assert.equal(await picture(end - 1, false), dark, "The light stays after a seek back");
      assert.equal(await picture(end, true), bright);
    }),

  /** A hidden page draws no pictures. It still takes part, and it lets go of a held key at once. */
  hidden: () =>
    serve(from(0, 3, lastStep), async url => {
      const desk = await open(url, screen(sizes.desk));
      const { page } = desk;
      await desk.ready();
      const quiet = await open(url, screen([480, 320]), 0, true);
      await until(() => quiet.live && quiet.me.here, "A page without pictures does not take part");
      assert.equal(await quiet.page.evaluate(() => window.leaps.length), 0);
      await until(() => !!desk.state.players[quiet.frame.slot]?.here, "The partner does not see the page");
      await quiet.page.context().close();
      await until(() => !desk.frame.connected[quiet.frame.slot], "The page does not leave");
      await page.evaluate(() => {
        window.sent = [];
        const { send } = WebSocket.prototype;
        WebSocket.prototype.send = function (data) {
          window.sent.push(String(data));
          send.call(this, data);
        };
      });

      for (const type of ["visibilitychange", "pagehide", "blur"]) {
        // The runner stops at the last step, so the level does not end.
        await page.keyboard.down("d");
        await until(() => desk.me.hold.x === 1, "The runner does not run");
        const sent = await page.evaluate(name => {
          const { length } = window.sent;
          window.stopped = true;
          if (name === "visibilitychange")
            Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
          (name === "visibilitychange" ? document : window).dispatchEvent(new Event(name));
          return window.sent.slice(length);
        }, type);
        assert.deepEqual(sent.map(text => JSON.parse(text).x).at(-1), 0, `${type} sends no stop at once`);
        await until(() => desk.me.hold.x === 0, `${type}: the room holds the key`);
        const pictures = await page.evaluate(() => window.leaps.length);
        const tick = desk.frame.tick ?? 0;
        await until(() => (desk.frame.tick ?? 0) > tick + 10, "The room stopped");
        assert.equal(desk.me.hold.x, 0);
        assert(
          (await page.evaluate(() => window.leaps.length)) <= pictures + 1,
          "The page still draws pictures",
        );
        await page.keyboard.up("d");
        await page.evaluate(() => {
          Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
          window.stopped = false;
          window.resume?.();
        });
      }
    }),

  /** Two players finish a level with keys and touches. The first one waits for the other. */
  duo: () =>
    serve(from(0, 3, lastStep), async url => {
      const desk = await open(url, screen(sizes.desk));
      const phone = await open(url, { ...screen(sizes.phone), ...touch });
      await Promise.all([desk.ready(), phone.ready()]);
      await until(() => desk.state.players.every(player => player.here), "No second player");
      const inputs = [keys(desk), await thumbs(phone)] as const;
      await save(phone, "phone-start");
      await play([[desk, inputs[0]]], () => desk.me.home, "The first player does not finish");
      await desk.page.getByText("You made it. Your partner has 25 seconds.").waitFor();
      await phone.page.getByText("Your partner waits. Reach the great lantern in time.").waitFor();
      for (const { page } of [desk, phone]) await page.getByText(/^Level ends in \d+ s$/).waitFor();
      await save(phone, "phone-left");
      assert.equal(desk.state.over, 0);
      await play([[phone, inputs[1]]], () => phone.state.over > 0, "The second player does not finish");
      for (const { page } of [desk, phone])
        await page.locator("#banner").filter({ hasText: "The Causeway complete" }).waitFor();
      await Promise.all([save(desk, "desk-duo"), save(phone, "phone-result")]);
      console.log(`two players: falls ${desk.state.players.map(({ falls }) => falls).join(" and ")}`);
    }),

  /** The runner does not jump on a slow link, and a tap shorter than one tick counts. */
  delay: () =>
    serve(createLeapHost(), async url => {
      const desk = await open(url, screen([480, 320]), 100);
      const { page } = desk;
      await desk.ready();
      await until(() => desk.me.here, "The page does not join");
      const rest = desk.me.y;
      await page.evaluate(() => {
        window.leaps = [];
        for (const type of ["keydown", "keyup"])
          document.body.dispatchEvent(new KeyboardEvent(type, { code: "Space", key: " ", bubbles: true }));
      });
      await until(() => desk.me.y < rest, "The short tap was lost");
      await until(() => desk.me.y === rest, "The runner does not land");
      const input = keys(desk);
      await input(new Set(["right"]));
      await until(() => desk.me.x > 160, "The runner does not run");
      await input(new Set(["right", "jump"]));
      await until(() => desk.me.x > 230, "The runner does not jump the step");
      await input(new Set());
      await until(() => desk.me.vx === 0, "The runner does not stop");
      const worst = await largestStep(desk, "100 ms each way");
      assert(worst < 12, `The runner jumps ${worst} units on the screen`);
      const top = await page.evaluate(() => Math.min(...window.leaps.map(({ y }) => y)));
      assert(top < rest - 10);
    }),

  /** Reduced motion keeps an idle page still. */
  still: () =>
    serve(createLeapHost(), async url => {
      const side = await open(url, { ...screen(sizes.side), ...touch, reducedMotion: "reduce" });
      const { page } = side;
      await side.ready();
      await page.locator("#banner").waitFor({ state: "hidden" });
      const picture = async () => {
        const count = await page.evaluate(() => window.leaps.length);
        await page.waitForFunction(n => window.leaps.length > n + 2, count);
        // The top bar shows a running clock, so compare the coast only.
        return (await page.screenshot({ clip: { x: 200, y: 110, width: 440, height: 270 } })).toString(
          "base64",
        );
      };
      assert.equal(await picture(), await picture());
      await save(side, "side-still");
      await page.emulateMedia({ reducedMotion: "no-preference" });
      assert.notEqual(await picture(), await picture());
    }),

  /** A private room pauses when a player leaves. Both players can go on when that player comes back. */
  room: () =>
    serve(createLeapRooms(), async url => {
      const desk = await open(url, screen(sizes.desk));
      const phone = await open(url, { ...screen(sizes.phone), ...touch });
      await desk.page.getByRole("button", { name: "Create room" }).click();
      const code = await desk.page.getByRole("textbox", { name: "Invite code" }).inputValue();
      await phone.page.locator("#invite").fill(code);
      await phone.page.getByRole("button", { name: "Join room" }).tap();
      await Promise.all([desk.ready(), phone.ready()]);
      await until(() => desk.state.players.every(player => player.here), "Not all players joined");
      await phone.page.locator("#banner").waitFor({ state: "hidden" });
      await checkLayout(phone);
      const input = await thumbs(phone);
      await play([[phone, input]], () => phone.me.x > 200, "The phone does not run");
      await save(phone, "phone-room");

      // The room pauses under a held key and refuses the stop. The client sends the stop when play resumes.
      await desk.page.keyboard.down("d");
      await until(() => desk.me.hold.x === 1, "The desktop does not run");
      await phone.page.goto("about:blank");
      await desk.page.getByText("Match paused").waitFor();
      await desk.page.keyboard.up("d");
      await phone.page.goto(url);
      await until(() => desk.frame.phase === "playing", "The room does not resume");
      await until(() => desk.me.hold.x === 0, "The room never got the stop");
      // The dialog keeps new presses away until it closes.
      await desk.page.getByText("Match paused").waitFor({ state: "hidden" });
      const { x } = desk.me;
      await desk.page.keyboard.down("a");
      await until(() => desk.me.x < x - 10, "The desktop does not run after the pause");
      await desk.page.keyboard.up("a");
      await until(() => desk.me.vx === 0, "The desktop does not stop");
      assert(phone.me.x > 200, "The phone lost its place");
    }),
};

try {
  const only = process.argv.slice(2);
  for (const [name, run] of Object.entries(parts)) if (!only.length || only.includes(name)) await run();
  assert.deepEqual(errors, []);
  console.log("Lantern Leap browser check passed");
} finally {
  await browser.close();
}
