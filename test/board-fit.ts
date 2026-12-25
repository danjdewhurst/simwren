import assert from "node:assert/strict";
import type { Page } from "playwright-core";

export const phones = [
  { width: 844, height: 390 },
  { width: 740, height: 360 },
  { width: 667, height: 375 },
];
// A page at 200% zoom has half the CSS pixels, so a zoomed phone also keeps one column.
const stacked = [
  { width: 360, height: 640 },
  { width: 1280, height: 720 },
  { width: 422, height: 195 },
];

export type Parts = {
  board: string;
  columns: number;
  /** The smallest tile width that a phone on its side may show. */
  tile: number;
  /** Text that a player needs in this phase. Each selector must match a visible part. */
  text: string[];
  /** The number of buttons that a player needs in this phase, without the board cells. */
  buttons: number;
};

/** Report each part that a player cannot see, read or press without a scroll. */
function measure(page: Page, parts: Parts) {
  return page.evaluate(({ board, columns, tile, text, buttons: needed }) => {
    scrollTo(0, 0);
    const faults: string[] = [];
    const find = (selector: string) =>
      [...document.querySelectorAll<HTMLElement>(selector)].filter(element =>
        element.checkVisibility({ visibilityProperty: true }),
      );
    const scene = document.querySelector(board) as HTMLElement;
    const area = scene.getBoundingClientRect();
    const buttons = find("button").filter(button => !scene.contains(button));
    const items = [scene, ...text.flatMap(find), ...buttons].map(element => ({
      element,
      name: element.id || element.textContent || element.tagName,
      box: element.getBoundingClientRect(),
    }));
    for (const selector of text) if (!find(selector).length) faults.push(`${selector} is hidden`);
    if (buttons.length < needed) faults.push(`${buttons.length} of ${needed} buttons are visible`);
    items.forEach(({ element, name, box }, i) => {
      if (!box.width || box.left < 0 || box.top < 0 || box.right > innerWidth || box.bottom > innerHeight)
        faults.push(`${name} is outside the screen: ${JSON.stringify(box)}`);
      if (element.scrollWidth > element.clientWidth + 1) faults.push(`${name} is cut off`);
      // A slider has no text.
      if (!element.matches('[type="range"]') && parseFloat(getComputedStyle(element).fontSize) < 14)
        faults.push(`${name} has small text`);
      for (const { name: other, box: next } of items.slice(i + 1))
        if (box.left < next.right && next.left < box.right && box.top < next.bottom && next.top < box.bottom)
          faults.push(`${name} overlaps ${other}`);
    });
    for (const button of buttons) {
      const box = button.getBoundingClientRect();
      if (box.height < 44) faults.push(`${button.textContent} is ${box.height}px high`);
      const top = document.elementFromPoint((box.left + box.right) / 2, (box.top + box.bottom) / 2);
      if (!top || !button.contains(top)) faults.push(`${button.textContent} is covered`);
    }
    if (area.width / columns < tile) faults.push(`a tile is ${area.width / columns}px wide`);
    if (document.documentElement.scrollWidth > innerWidth) faults.push("the page scrolls sideways");
    // Scroll to the last button, because a low screen must let a player reach it.
    buttons.at(-1)?.scrollIntoView({ block: "end" });
    const last = buttons.at(-1)?.getBoundingClientRect();
    scrollTo(0, 0);
    return {
      faults,
      complete: buttons.length >= needed && text.every(selector => find(selector).length > 0),
      wide: document.documentElement.scrollWidth > innerWidth,
      beside: buttons.every(button => button.getBoundingClientRect().left >= area.right),
      below: buttons.some(button => button.getBoundingClientRect().top >= area.bottom),
      reached: !!last && last.top >= 0 && last.bottom <= innerHeight + 1,
    };
  }, parts);
}

/** A phone on its side shows the board beside the controls. Other screens keep one column. */
export async function checkBoardFit(page: Page, parts: Parts, name: string) {
  const before = page.viewportSize();
  for (const size of phones) {
    await page.setViewportSize(size);
    const { faults, beside } = await measure(page, parts);
    const label = `${name} at ${size.width}x${size.height}`;
    assert.deepEqual(faults, [], label);
    assert(beside, label);
  }
  for (const size of stacked) {
    await page.setViewportSize(size);
    const { below, beside, complete, reached, wide } = await measure(page, parts);
    assert.deepEqual(
      { below, beside, complete, reached, wide },
      { below: true, beside: false, complete: true, reached: true, wide: false },
      `${name} at ${size.width}x${size.height}`,
    );
  }
  if (before) await page.setViewportSize(before);
}

/** Tap just inside a corner of the board, where a wrong scale shows most. */
export async function tapCorner(page: Page, board: string, corner: "top right" | "bottom left") {
  const box = await page.locator(board).boundingBox();
  assert(box);
  const inset = 8;
  await page.touchscreen.tap(
    corner === "top right" ? box.x + box.width - inset : box.x + inset,
    corner === "top right" ? box.y + inset : box.y + box.height - inset * 2,
  );
}
