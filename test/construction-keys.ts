import assert from "node:assert/strict";
import type { Page } from "playwright-core";

const cell = (page: Page, name: string) => page.locator(`#board [aria-label^="${name} "]`);
const tool = (page: Page, name: string) => page.locator("nav button").filter({ hasText: name });

/** Name the control with the focus: a cell such as D1, the text of another button, or BODY. */
function focused(page: Page) {
  return page.evaluate(() => {
    const element = document.activeElement;
    if (!element || element === document.body) return "BODY";
    return element.getAttribute("aria-label")?.split(" ")[0] ?? element.textContent;
  });
}

function onGrid(page: Page) {
  return page.evaluate(() => !!document.activeElement?.closest("#board"));
}

async function press(page: Page, ...keys: string[]) {
  for (const key of keys) await page.keyboard.press(key);
}

/** Wait until the page can take the next edit. An edit that waits for its acknowledgement blocks Confirm. */
async function ready(page: Page, text: RegExp) {
  await page.locator("output").filter({ hasText: text }).waitFor();
  await page.locator("#confirm:enabled").waitFor();
}

/** Play Beam Yard with keys alone. The focus must stay on the grid through each change of the room. */
export async function beamYardKeys(a: Page, b: Page) {
  await a.getByText(/Duo/).waitFor();
  // The grid is one Tab stop, between the tools and Confirm.
  await tool(a, "Horizontal").focus();
  await press(a, "Tab");
  assert.equal(await focused(a), "D1");
  await press(a, "Enter");
  await ready(a, /^D1 · Ready/);
  await press(a, "Tab");
  assert.equal(await focused(a), "Confirm");
  await press(a, "Shift+Tab");
  assert.equal(await focused(a), "D1");
  assert.equal(await a.locator('#board button[tabindex="0"]').count(), 1);

  const moves: [key: string, name: string][] = [
    ["ArrowRight", "E1"],
    ["ArrowUp", "E2"],
    ["ArrowLeft", "D2"],
    ["ArrowDown", "D1"],
    ["ArrowDown", "D1"],
    ["Home", "A1"],
    ["ArrowLeft", "A1"],
    ["End", "J1"],
    ["ArrowRight", "J1"],
    ...[2, 3, 4, 5, 6, 6].map((row): [string, string] => ["ArrowUp", `J${row}`]),
    ["Home", "A6"],
    // Browser shortcuts such as Alt+Left keep their keys.
    ["Control+ArrowRight", "A6"],
    ["Shift+End", "A6"],
  ];
  // The page must not scroll on a key that the grid takes, also at an edge.
  await a.evaluate(() =>
    addEventListener("keydown", event => {
      document.body.dataset.taken = String(event.defaultPrevented);
    }),
  );
  for (const [key, name] of moves) {
    await press(a, key);
    assert.equal(await focused(a), name, key);
    assert.equal(await a.locator("body").getAttribute("data-taken"), String(!key.includes("+")), key);
  }
  // A move selects nothing. The Tab stop follows the focus.
  assert.match(await a.locator("output").innerText(), /^D1 · /);
  await press(a, "Tab", "Shift+Tab");
  assert.equal(await focused(a), "A6");

  // Screen readers get a grid with rows and cells. Each cell keeps its native button.
  const tree = await a.locator("#board").ariaSnapshot();
  assert.match(tree, /^- grid "Construction grid":\n {2}- row "/);
  assert.deepEqual(
    await a.evaluate(() =>
      Array.from(document.querySelectorAll('#board > [role="row"]'), row => [
        row.querySelectorAll(':scope > [role="gridcell"] > button').length,
        row.childElementCount,
      ]),
    ),
    Array.from({ length: 6 }, () => [10, 10]),
  );

  // Place two parts. The second one takes seven keys.
  await press(a, "End", ...Array.from({ length: 5 }, () => "ArrowDown"), "Home", "Enter");
  await ready(a, /^A1 · Ready/);
  // The focus returns to the selected cell, not to the last cell that had it.
  await press(a, "ArrowRight", "Tab", "Enter");
  assert.equal(await focused(a), "A1");
  assert(await cell(a, "A1").evaluate(el => el.matches(":focus-visible")));
  await cell(b, "A1").and(b.locator(".other")).waitFor();
  await press(a, "ArrowRight", "ArrowRight", "ArrowRight", "Space");
  await ready(a, /^D1 · Ready/);
  await press(a, "Tab", "Space");
  assert.equal(await focused(a), "D1");
  await cell(b, "F1").and(b.locator(".other")).waitFor();

  // A removal returns to the empty cell.
  await tool(a, "remove").focus();
  await press(a, "Enter");
  assert.equal(await focused(a), "× remove");
  await ready(a, /^D1 · Remove/);
  await press(a, "Tab", "Tab", "Enter");
  assert.equal(await focused(a), "D1");
  await cell(a, "D1").and(a.locator("[aria-label*=empty]")).waitFor();
  assert.equal(await focused(a), "D1");

  // The other player builds on the focused cell.
  await cell(b, "D1").tap();
  await b.locator("#confirm").tap();
  await a.locator('[aria-label="D1 P2 floor"]').waitFor();
  assert.equal(await focused(a), "D1");
  assert(!(await onGrid(b)), "A tap on Confirm must not move the focus to the grid");

  // The other player builds on the selected cells while Confirm has the focus.
  await tool(a, "floor").focus();
  await press(a, "Enter", "Tab", "Tab", "Tab", "Tab", "ArrowUp", "Enter");
  await ready(a, /^D2 · Ready/);
  await press(a, "Tab");
  assert.equal(await focused(a), "Confirm");
  await cell(b, "D2").tap();
  await b.locator("#confirm").tap();
  await a.getByText(/^D2 · Overlap/).waitFor();
  assert.equal(await focused(a), "D2");

  // Hold the snapshots of this page, so it sends an edit that the host rejects.
  let held: (string | Buffer)[] | undefined;
  let release = () => {};
  let disconnect = async () => {};
  await a.routeWebSocket(/\/play$/, page => {
    const host = page.connectToServer();
    disconnect = () => page.close();
    host.onMessage(message => {
      if (held) held.push(message);
      else page.send(message);
    });
    release = () => {
      for (const message of held ?? []) page.send(message);
      held = undefined;
    };
  });

  // A departure and a join each reset the yard. Both keep the focus on the grid.
  await b.bringToFront();
  await cell(b, "G1").focus();
  await a.reload();
  await a.getByText(/Duo/).waitFor();
  await b.locator(".built").first().waitFor({ state: "detached" });
  await b.getByText("Select a snap point", { exact: true }).waitFor();
  assert.equal(await focused(b), "G1");

  await a.bringToFront();
  await cell(a, "D1").focus();
  await press(a, "Enter");
  await ready(a, /^D1 · Ready/);
  held = [];
  await cell(b, "D1").tap();
  await b.locator("#confirm").tap();
  await b.locator('[aria-label="D1 P2 floor"], [aria-label="D1 P1 floor"]').waitFor();
  await press(a, "Tab", "Enter");
  assert.equal(await focused(a), "D1");
  release();
  await cell(a, "D1").and(a.locator(".other")).waitFor();
  await a.getByText("Select a snap point", { exact: true }).waitFor();
  assert.equal(await focused(a), "D1");
  // Confirm waits for the host's answer, so the host has rejected the edit when Confirm is ready again.
  await press(a, "ArrowUp", "Enter");
  await ready(a, /^D2 · Ready/);
  assert.equal(await a.locator(".built:not(.other)").count(), 0);

  // The other player leaves while Confirm has the focus.
  await press(a, "Tab");
  assert.equal(await focused(a), "Confirm");
  await b.close();
  await a.getByText(/Solo/).waitFor();
  assert.equal(await focused(a), "D2");

  await cell(a, "D1").click();
  await a.locator("#confirm").click();
  await cell(a, "D1").and(a.locator(".built")).waitFor();
  assert(!(await onGrid(a)), "A click on Confirm must not move the focus to the grid");

  // The connection closes while Confirm has the focus.
  await cell(a, "D2").focus();
  await press(a, "Enter");
  await ready(a, /^D2 · Ready/);
  await press(a, "Tab");
  assert.equal(await focused(a), "Confirm");
  await disconnect();
  await a.getByText("Disconnected").waitFor();
  assert.equal(await focused(a), "D2");
}
