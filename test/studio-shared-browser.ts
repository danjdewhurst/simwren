import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import type { Page } from "playwright-core";
import { launchChrome } from "./chrome.ts";
import { createStudioHost } from "../examples/studio/serve.ts";
import { readProject } from "../src/project3d.ts";

const members = ["Ada", "Bo", "Cy"].map((name, i) => ({
  name,
  role: i === 2 ? "viewer" : "editor",
  token: name.repeat(16),
}));
const { server, sockets } = createStudioHost(undefined, members);
const browser = await launchChrome({
  args: ["--enable-unsafe-swiftshader"],
});
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const port = address.port;
  const errors: string[] = [];
  async function open(index: number) {
    const page = await browser.newPage({ viewport: { width: 1340, height: 870 } });
    page.setDefaultTimeout(60000);
    page.on("pageerror", e => errors.push(e.message));
    await page.goto("http://127.0.0.1:" + port + "/#share=" + members[index]?.token);
    await page.locator("#notice").filter({ hasText: "Ready" }).waitFor();
    return page;
  }
  const a = await open(0),
    b = await open(1),
    v = await open(2);
  const status = (p: Page, text: string) => p.locator("#sync").filter({ hasText: text }).waitFor();
  const pick = async (p: Page, tool: string) => {
    await p.locator('[data-tool="' + tool + '"]').click();
    await p.locator("canvas").click();
  };
  await pick(b, "select");
  await a
    .locator("#authors")
    .filter({ hasText: /Bo · editor Sunrise Grove · X 10 Z 8.*Cy · viewer/ })
    .waitFor();
  if (process.env.STUDIO_SCREENSHOT) await a.screenshot({ path: process.env.STUDIO_SCREENSHOT });
  // A brush stroke is one edit for the other authors, however many cells it crosses.
  // A retry has the same ID.
  const edits = new Set<string>();
  a.on("request", request => {
    const { action, id } = request.postDataJSON() ?? {};
    if (action) edits.add(id);
  });
  const area = await a.locator("canvas").boundingBox();
  assert(area);
  const middle = { x: area.x + area.width / 2, y: area.y + area.height / 2 };
  async function stroke() {
    await a.locator('[data-tool="raise"]').click();
    await a.mouse.move(middle.x, middle.y);
    await a.mouse.down();
    await a.mouse.move(middle.x + 90, middle.y, { steps: 6 });
  }
  let release!: () => void;
  const held = new Promise<void>(resolve => {
    release = resolve;
  });
  await a.route("**/sync", async route => {
    if (route.request().postDataJSON().action) await held;
    await route.continue();
  });
  await stroke();
  assert.equal(edits.size, 0);
  await a.mouse.up();
  await a.locator("#notice").filter({ hasText: "Terrain updated" }).waitFor();
  // The reply to the first stroke leaves the next one open.
  await stroke();
  release();
  await a.waitForFunction(() => !(document.querySelector("#undo") as HTMLButtonElement).disabled);
  assert.match(await a.locator("#notice").innerText(), /Terrain updated/);
  assert.equal(edits.size, 1);
  await a.unrouteAll({ behavior: "wait" });
  await status(b, "Last edit by Ada");
  // An edit from another author drops an open stroke.
  await b.locator("#name").fill("Bo's hill");
  await b.locator("#name").blur();
  await a.locator("#notice").filter({ hasText: "Stroke cancelled" }).waitFor();
  await a.mouse.up();
  await status(a, "Last edit by Bo");
  assert.equal(await a.locator("#name").inputValue(), "Bo's hill");
  assert.equal(edits.size, 1);
  // It also does so if it conflicts with an edit that still waits, and nothing replaces the workspace.
  await a.context().setOffline(true);
  await status(a, "Offline");
  await a.locator("#name").fill("Ada's hill");
  await a.locator("#name").blur();
  await b.locator("#name").fill("Bo's valley");
  await b.locator("#name").blur();
  await status(b, "Last edit by Bo");
  await status(v, "Last edit by Bo");
  await v.waitForFunction(
    () => (document.querySelector("#name") as HTMLInputElement).value === "Bo's valley",
  );
  await stroke();
  await a.context().setOffline(false);
  await status(a, "Conflict with Bo");
  await a.mouse.up();
  assert.match(await a.locator("#notice").innerText(), /Stroke cancelled/);
  assert.equal(await a.locator("#name").inputValue(), "Ada's hill");
  await a.locator("#latest").click();
  await status(a, "Last edit by Bo");
  assert.equal(await a.locator("#name").inputValue(), "Bo's valley");
  await pick(a, "asset:crate");
  await Promise.all([a, b, v].map(p => status(p, "Last edit by Ada")));
  await b.context().setOffline(true);
  await status(b, "Offline");
  await pick(b, "select");
  await b.locator("#rotate").click();
  await pick(a, "erase");
  await status(a, "Last edit by Ada");
  await status(v, "Last edit by Ada");
  await b.context().setOffline(false);
  await status(b, "Conflict with Ada");
  await b.locator("#latest").click();
  assert(await v.locator("#name").evaluate(el => (el as HTMLInputElement).readOnly));
  await pick(v, "asset:pine");
  await v.locator("#notice").filter({ hasText: "Viewer access only" }).waitFor();
  async function save(p: Page) {
    const file = p.waitForEvent("download");
    await p.locator("#saveProject").click();
    return readProject(await readFile(await (await file).path(), "utf8"));
  }
  const expected = await save(a);
  assert(!expected.levels[0]?.objects.some(o => o.x === 10 && o.z === 8));
  assert.deepEqual(await save(b), expected);
  assert.deepEqual(await save(v), expected);
  await b.context().setOffline(true);
  await status(b, "Offline");
  await b.locator("#name").fill("New Grove");
  await b.locator("#name").blur();
  await b.context().setOffline(false);
  await Promise.all([a, b, v].map(p => status(p, "Last edit by Bo")));
  assert.equal((await save(a)).levels[0]?.name, "New Grove");
  await pick(v, "asset:pine");
  await v.locator("#width").fill("1.2");
  await v.locator("#width").blur();
  await a.locator("#undo").click();
  await Promise.all([a, b, v].map(p => status(p, "Last edit by Ada")));
  const restored = await save(v);
  assert.equal(restored.levels[0]?.name, "New Grove");
  assert(restored.levels[0]?.objects.some(o => o.x === 10 && o.z === 8));
  assert.deepEqual(await save(a), restored);
  assert.deepEqual(await save(b), restored);
  // A rename must not start while the host decides whether to apply history.
  let downloads = 0,
    reads = 0;
  await a.route("**/sync", async route => {
    const reply = await route.fetch();
    if ((await reply.json()).project) downloads++;
    else reads++;
    if (route.request().postDataJSON().action === "redo") {
      assert.equal(await a.locator("#name").isEditable(), false);
      await a.locator("#name").focus();
    }
    await route.fulfill({ response: reply });
  });
  await a.locator("#redo").click();
  await status(a, "Last edit by Ada");
  await a.waitForFunction(() => document.activeElement?.id === "name");
  await status(v, "Last edit by Ada");
  await a.waitForTimeout(1500);
  assert.equal(await a.locator("#name").inputValue(), "New Grove");
  assert(await a.locator("#name").isEditable());
  assert.equal(downloads, 1);
  assert(reads >= 1);
  await a.locator("#name").fill("New Grove");
  await a.locator("#name").blur();

  await a.waitForFunction(() => !(document.querySelector("#undo") as HTMLButtonElement).disabled);
  await status(b, "Last edit by Ada");
  // A committed checkbox or an untouched field must not hold back remote edits.
  await a.locator("#appearance").evaluate(node => {
    (node as HTMLDetailsElement).open = true;
  });
  for (const field of ["reduced", "calendar", "seed", "name"]) {
    await a.locator("#" + field).click();
    // Bo must hold Ada's edit first. An older revision would cause a conflict.
    if (field === "reduced" || field === "calendar")
      await b.locator("#" + field + ":checked").waitFor({ state: "attached" });
    await b.locator("#name").fill("During " + field);
    await b.locator("#name").blur();
    await a.waitForFunction(
      name => (document.querySelector("#name") as HTMLInputElement).value === name,
      "During " + field,
    );
    await status(a, "Last edit by Bo");
  }
  await pick(a, "asset:crate");
  await status(a, "Last edit by Ada");
  await pick(a, "select");
  await a.locator("#role").selectOption("lift");
  await a.locator("#elevation").fill("3");
  await a.locator("#elevation").blur();
  await b.waitForTimeout(1200);
  await b.locator("#name").fill("Bo's Grove");
  await b.locator("#name").blur();
  await status(a, "Last edit by Bo");
  assert.equal(await a.locator("#role").inputValue(), "lift");
  assert.equal(await a.locator("#elevation").inputValue(), "3");
  await a.locator("#saveObject").click();
  await status(a, "Conflict with Bo");
  await a.locator("#latest").click();
  await a.locator("#copyLevel").click();
  await b.locator("#levels button").nth(1).waitFor();
  // The host cannot take an edit while its history is pending. The valid change must survive every attempt.
  await a.locator("#logic button").first().click();
  // The earlier route fetches outside the page, so it would ignore the offline mode.
  await a.unrouteAll({ behavior: "wait" });
  await a.context().setOffline(true);
  await status(a, "Offline");
  await a.waitForFunction(() => !(document.querySelector("#undo") as HTMLButtonElement).disabled);
  await a.locator("#undo").click();
  await a.locator("#scale").fill("0.5");
  const cell = await a.locator("#selection").innerText();
  for (let i = 0; i < 3; i++) {
    await a.locator("#logic button").last().click();
    await a.locator("#notice").filter({ hasText: "The object change is still open" }).waitFor();
    assert.equal(await a.locator("#scale").inputValue(), "0.5");
    assert.equal(await a.locator("#selection").innerText(), cell);
  }
  await a.locator("#scale").fill("1");
  // A restored field lets the selection go, and then the update from the host can arrive.
  await a.locator("#logic button").last().click();
  await a.waitForFunction(text => document.querySelector("#selection")?.textContent !== text, cell);
  await a.context().setOffline(false);
  await a.waitForFunction(() => !(document.querySelector("#redo") as HTMLButtonElement).disabled);
  await a.locator("#redo").click();
  await b.locator("#levels button").nth(1).waitFor();
  await a.waitForFunction(() => document.querySelectorAll("#levels button").length === 2);
  await status(a, "Last edit by Ada");
  await pick(a, "select");
  await a.locator("#condition").selectOption("touch");
  await a.locator("#arrival").selectOption("1");
  await b.locator("#name").fill("Remote change");
  await b.locator("#name").blur();
  await status(a, "Last edit by Bo");
  assert.equal(await a.locator("#condition").inputValue(), "touch");
  assert.equal(await a.locator("#arrival").inputValue(), "1");
  const attempts: number[] = [];
  await b.route("**/sync", async route => {
    if (!route.request().postDataJSON().action && !attempts.length) return route.continue();
    attempts.push(Date.now());
    await route.fulfill({ status: attempts.length < 3 ? 503 : 403 });
  });
  await b.locator("#name").fill("Local copy");
  await b.locator("#name").blur();
  await status(b, "Access denied");
  assert.equal((await save(b)).levels[0]?.name, "Local copy");
  await b.waitForTimeout(1300);
  assert.equal(attempts.length, 3);
  assert((attempts[1] ?? 0) - (attempts[0] ?? 0) >= 900);
  assert((attempts[2] ?? 0) - (attempts[1] ?? 0) >= 1900);
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  sockets.close();
  server.close();
}
