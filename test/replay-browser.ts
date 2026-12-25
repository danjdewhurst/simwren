import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import type { JSHandle, Page } from "playwright-core";
import type { View } from "../examples/lantern-yard/game.ts";
import { createYardHost } from "../examples/lantern-yard/serve.ts";
import { startTicks } from "../examples/lantern-yard/timing.ts";
import type { Field } from "../examples/seed-dash/game.ts";
import { createSeedDashHost } from "../examples/seed-dash/serve.ts";
import type { Snapshot } from "../src/game.ts";
import { launchChrome } from "./chrome.ts";

const browser = await launchChrome({ args: ["--enable-unsafe-swiftshader"] });

async function check(host: typeof createSeedDashHost) {
  const yard = host === createYardHost;
  const { server, sockets } = host();
  const context = await browser.newContext({
    // This window shows the whole yard, 20.4 m wide, and no touch buttons that move it.
    viewport: yard ? { width: 800, height: 560 } : { width: 500, height: 850 },
  });
  context.setDefaultTimeout(45_000);
  const errors: string[] = [];
  const received = new EventEmitter();
  function monitor(page: Page) {
    const positions = new Map<number, number>();
    page.on("pageerror", error => errors.push(error.message));
    page.on("websocket", socket =>
      socket.on("framereceived", ({ payload }) => {
        const { state, connected }: Snapshot<Field | View> = JSON.parse(String(payload));
        const partner = ("birds" in state ? state.birds : state.players)[1];
        if (partner && connected.every(Boolean)) positions.set(state.tick, partner.x);
        received.emit("frame");
      }),
    );
    return positions;
  }

  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert(address && typeof address === "object");
    const url = `http://127.0.0.1:${address.port}`;
    const first = await context.newPage();
    const second = await context.newPage();
    const sent: string[] = [];
    first.on("websocket", socket => socket.on("framesent", e => sent.push(String(e.payload))));
    const a = monitor(first);
    const b = monitor(second);
    async function shared(after: number, ready = (_x: number) => true) {
      const signal = AbortSignal.timeout(45_000);
      for (;;) {
        assert.deepEqual(errors, []);
        for (const [tick, x] of a) {
          if (tick > after && ready(x) && b.has(tick)) {
            assert.equal(b.get(tick), x);
            return tick;
          }
        }
        await once(received, "frame", { signal });
      }
    }

    await first.goto(url);
    await first.locator("#coral").filter({ hasText: /you/i }).waitFor();
    await second.goto(url);
    const replay = first.locator("#replay");
    const button = (name: string) => replay.getByRole("button", { name, exact: true });
    const timeline = replay.locator('input[type="range"]');
    const tick = async () => Number(await timeline.inputValue());
    // Pause in the same task even when the software renderer takes seconds per frame.
    async function rewind() {
      const label = await button("Replay").evaluate((toggle: HTMLButtonElement) => {
        toggle.click();
        const label = toggle.textContent;
        toggle.click();
        return label;
      });
      assert.equal(label, "Pause");
      await button("Play").waitFor();
    }

    async function moveBird(column: number) {
      const canvas = second.locator("canvas");
      const box = await canvas.boundingBox();
      assert(box);
      await canvas.click({ position: { x: (box.width * (column + 0.5)) / 13, y: box.height / 2 } });
    }

    // Sample Sky's blue feathers or Jade's teal coat before WebGL clears the frame.
    async function visibleAt(x: number, snapshot?: JSHandle<HTMLCanvasElement>) {
      await first.waitForFunction(
        ({ x, yard, snapshot }) => {
          const canvas = snapshot ?? document.querySelector("canvas");
          if (!canvas) return false;
          const sample = document.createElement("canvas");
          sample.width = canvas.width;
          sample.height = canvas.height;
          const ctx = sample.getContext("2d");
          if (!ctx) return false;
          ctx.drawImage(canvas, 0, 0);
          const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
          const center = yard ? 0.5 + x / 20.4 : (x + 0.5) / 13;
          let count = 0;
          for (let i = 0; i < data.length; i += 4) {
            const r = data[i] ?? 0,
              g = data[i + 1] ?? 0,
              b = data[i + 2] ?? 0;
            const partner = yard
              ? g > 65 && g > r * 2 && g > b * 0.88 && b > r * 2
              : r === 130 && g === 213 && b === 255;
            if (partner && Math.abs(((i / 4) % canvas.width) / canvas.width - center) < 0.03) count++;
          }
          return count > 12;
        },
        { x, yard, snapshot },
      );
    }

    // Leave a still interval before the move so a rewind shows the original position. The yard has a countdown.
    const start = await shared(yard ? startTicks + 15 : 9);
    if (yard) await second.keyboard.down("a");
    else await moveBird(9);
    const moved = await shared(start, x => (yard ? x < 5 : x === 9));
    if (yard) await second.keyboard.up("a");
    await shared(moved + 4);
    await rewind();
    const paused = await tick();
    assert(paused < start);

    // The replay client must ignore even a direction held through the return to live.
    if (yard) {
      await first.keyboard.down("d");
      assert(await first.locator("[data-key=throw]").isDisabled());
      await second.keyboard.down("d");
    } else {
      await first.locator("canvas").click();
      await first.keyboard.press("ArrowLeft");
      await first.keyboard.press("Enter");
      await moveBird(6);
    }
    const latest = await shared(moved, x => (yard ? x > 6.5 : x === 6));
    if (yard) await second.keyboard.up("d");
    else assert.equal(await first.locator("#sky").innerText(), "Sky · 0");
    assert.equal(await tick(), paused);

    await visibleAt(Number(a.get(paused)));
    await timeline.fill(String(moved));
    assert.equal(await tick(), moved);
    await visibleAt(Number(a.get(moved)));
    await timeline.fill(String(start));
    await replay.locator("select").selectOption("0.5");
    await button("Play").click();
    await first.waitForFunction(
      from => Number(document.querySelector<HTMLInputElement>("#replay input[type=range]")?.value) > from,
      start,
    );
    // Capture the canvas in the same task as Live. A later frame cannot hide a stale return.
    const restored = await button("Live").evaluateHandle((button: HTMLButtonElement) => {
      button.focus();
      button.click();
      const canvas = document.querySelector("canvas");
      if (!canvas) throw new Error("Game canvas missing");
      const copy = document.createElement("canvas");
      copy.width = canvas.width;
      copy.height = canvas.height;
      copy.getContext("2d")?.drawImage(canvas, 0, 0);
      return copy;
    });
    await button("Replay").waitFor();
    const live = await tick();
    assert(live >= latest);
    await visibleAt(Number(a.get(live)), restored);
    await restored.dispose();
    if (!yard) await first.locator("#sky").filter({ hasText: "Sky · 1" }).waitFor();
    await shared(live + 3);
    // An empty command before the start only tells the yard that a courier is here.
    const empty = JSON.stringify({ x: 0, z: 0, jump: 0, throw: 0 });
    assert.deepEqual(
      sent.filter(packet => packet !== empty),
      [],
    );
    if (yard) {
      await first.keyboard.up("d");
      await first.keyboard.press("Space");
      await shared((await tick()) + 3);
      assert(
        sent.some(packet => JSON.parse(packet).jump > 0),
        "Space jumps after Live",
      );
      assert(await button("Replay").isVisible());
    }

    await rewind();
    await replay.locator("select").focus();
    await second.close();
    await button("Replay").waitFor();
    assert((await tick()) < start, "Solo play must start a new history");
    if (yard) {
      sent.length = 0;
      await first.keyboard.press("Space");
      await first.waitForFunction(
        t => Number(document.querySelector<HTMLInputElement>("#replay input")?.value) > t + 4,
        await tick(),
      );
      assert(
        sent.some(packet => JSON.parse(packet).jump > 0),
        "Space jumps after a roster reset",
      );
    }
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
    sockets.close();
    server.close();
  }
}

try {
  await check(createSeedDashHost);
  await check(createYardHost);
} finally {
  await browser.close();
}
