import assert from "node:assert/strict";
import type { Page } from "playwright-core";

const phones = [
  { width: 844, height: 390 },
  { width: 667, height: 375 },
  { width: 568, height: 320 },
];
const stacked = [
  { width: 360, height: 640 },
  { width: 1280, height: 720 },
];

/** Measure the scene, the status and each button. Report each part that a player cannot see or press. */
function measure(page: Page) {
  return page.evaluate(() => {
    const faults: string[] = [];
    const canvas = document.querySelector("canvas") as HTMLCanvasElement;
    const status = document.querySelector("output") as HTMLOutputElement;
    const buttons = [...document.querySelectorAll("button")];
    // The developer overlay and the room button sit above the page, in their own shadow trees.
    const covers = [...document.querySelectorAll("*")].flatMap(host => [
      ...(host.shadowRoot?.querySelectorAll(".dock, #options") ?? []),
    ]);
    const parts = [canvas, status, ...buttons].map(element => ({
      name: element.textContent || element.tagName,
      box: element.getBoundingClientRect(),
    }));
    const overlap = (a: DOMRect, b: DOMRect) =>
      a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
    const { scrollWidth, scrollHeight } = document.documentElement;
    if (scrollWidth > innerWidth || scrollHeight > innerHeight)
      faults.push(`the page scrolls: ${scrollWidth}x${scrollHeight}`);
    parts.forEach(({ name, box }, i) => {
      if (!box.width || box.left < 0 || box.top < 0 || box.right > innerWidth || box.bottom > innerHeight)
        faults.push(`${name} is outside the screen: ${JSON.stringify(box)}`);
      for (const other of parts.slice(i + 1))
        if (overlap(box, other.box)) faults.push(`${name} overlaps ${other.name}`);
    });
    for (const button of buttons) {
      const box = button.getBoundingClientRect();
      if (box.height < 44) faults.push(`${button.textContent} is ${box.height}px high`);
      if (covers.some(cover => overlap(box, cover.getBoundingClientRect())))
        faults.push(`an overlay covers ${button.textContent}`);
    }
    const scene = canvas.getBoundingClientRect();
    if (Math.abs(scene.width / scene.height - canvas.width / canvas.height) > 0.01)
      faults.push(`the canvas is stretched: ${scene.width}x${scene.height}`);
    if (status.scrollWidth > status.clientWidth || parseFloat(getComputedStyle(status).fontSize) < 16)
      faults.push("the status is hard to read");
    const actions = [...document.querySelectorAll("nav button")].map(button =>
      button.getBoundingClientRect(),
    );
    return {
      faults,
      beside: actions.every(box => box.left >= scene.right),
      below: actions.every(box => box.top >= scene.bottom),
      goal: !!document.querySelector("p")?.getClientRects().length,
      named: canvas.getAttribute("aria-label") === document.querySelector("p")?.textContent,
    };
  });
}

/** A page at 200% zoom is too low for two columns. It must keep one column and scroll, so no button is lost. */
async function checkZoom(page: Page, name: string) {
  await page.setViewportSize({ width: 422, height: 195 });
  const { below, goal } = await measure(page);
  assert.deepEqual({ below, goal }, { below: true, goal: true }, `${name} at 200% zoom`);
}

/** A phone on its side shows the scene beside the buttons. Other screens keep the goal and one column. */
export async function checkFit(page: Page, name: string) {
  const before = page.viewportSize();
  for (const [sizes, layout] of [
    [phones, { beside: true, below: false, goal: false, named: true }],
    [stacked, { beside: false, below: true, goal: true, named: true }],
  ] as const)
    for (const size of sizes) {
      await page.setViewportSize(size);
      assert.deepEqual(
        await measure(page),
        { faults: [], ...layout },
        `${name} at ${size.width}x${size.height}`,
      );
    }
  await checkZoom(page, name);
  if (before) await page.setViewportSize(before);
}

/** Check the first screen and the win on a page that runs in real time. */
export async function checkFitToWin(page: Page, url: string, route: string) {
  await page.goto(url);
  // The buttons work before the first snapshot, but a press then goes nowhere.
  await page.waitForFunction(
    () => document.querySelector("output")?.textContent !== "Connecting…",
    undefined,
    {
      timeout: 5000,
    },
  );
  if (url.startsWith("http")) await page.locator("[data-simwren-dev] .dock").waitFor({ timeout: 5000 });
  await checkFit(page, url + " at the start");
  const status = page.locator("output");
  for (const key of route) {
    const text = await status.innerText();
    await page.keyboard.press(key);
    await page.waitForFunction(old => document.querySelector("output")?.textContent !== old, text, {
      timeout: 5000,
    });
    // A jump takes three ticks, and the game ignores a press in the air.
    await page.waitForTimeout(350);
  }
  assert.match(await status.innerText(), /Victory!/);
  await checkFit(page, url + " after the win");
}
