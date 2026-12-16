import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { scenario } from "../effort/scenarios.mjs";

// Exercise the DOM observer with a score update one frame ahead of the position.
async function exercise(browser, secondStop) {
  const a = await browser.newPage();
  const b = await browser.newPage({ hasTouch: true });
  const pages = [a, b];
  const set = (values, position = {}) => Promise.all(pages.map(page =>
    page.evaluate(({ values, position }) => {
      function update(labels) {
        for (const [key, text] of Object.entries(labels)) {
          document.querySelector(`[data-testid="${key}"]`).innerText = text;
        }
      }
      update(values);
      requestAnimationFrame(() => update(position));
    }, { values, position }),
  ));
  let first = true;
  for (const page of pages) {
    page.setDefaultTimeout(3000);
    await page.setContent(
      ["pos0", "pos1", "score0", "score1", "winner"].map(id => `<span data-testid="${id}"></span>`).join("") +
      ["right", "left", "park"].map(id => `<button data-testid="${id}" onclick="move('${id}')">${id}</button>`).join(""),
    );
    await page.exposeFunction("move", async action => {
      if (action === "left") await set({ score1: 1 }, { pos1: secondStop });
      if (action !== "right") return;
      if (!first) return set({ pos0: 4, score0: 2, winner: 0 });
      first = false;
      await set({ pos0: 1 });
      await set({ score0: 1 }, { pos0: 2 });
    });
  }
  await set({ pos0: 0, pos1: 8, score0: 0, score1: 0, winner: "-" });
  const expectPair = (pair, id, text) => Promise.all(pair.map(page =>
    page.getByTestId(id).filter({ hasText: text }).waitFor(),
  ));
  const scores = (pair, x, y) => Promise.all([
    expectPair(pair, "score0", String(x)), expectPair(pair, "score1", String(y)),
  ]);
  try {
    await scenario("tram", a, b, scores, null, expectPair);
  } finally {
    await Promise.all(pages.map(page => page.close()));
  }
}

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
try {
  await exercise(browser, 6);
  await assert.rejects(exercise(browser, 7), /active markets/);
} finally {
  await browser.close();
}
