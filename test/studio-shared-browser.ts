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
let { server, sockets } = createStudioHost(undefined, members);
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

  /** Two authors work at the same time, and the host restarts below them. */
  async function together() {
    await Promise.all(browser.contexts().map(context => context.close()));
    const a = await open(0),
      b = await open(1),
      v = await open(2);
    async function rename(p: Page, name: string) {
      await p.locator("#name").fill(name);
      await p.locator("#name").blur();
    }
    const named = (p: Page, name: string) =>
      p.waitForFunction(name => (document.querySelector("#name") as HTMLInputElement).value === name, name);
    const pressed = (p: Page) => p.locator('[data-tool][aria-pressed="true"]').getAttribute("data-tool");
    const help = (p: Page) => p.locator("#help").innerText();

    // An edit from another author keeps the tool and the selection.
    for (const tool of ["asset:pine", "erase", "raise"]) {
      await b.locator('[data-tool="' + tool + '"]').click();
      await rename(a, "While " + tool);
      await named(b, "While " + tool);
      assert.equal(await pressed(b), tool);
    }
    const crate = (p: Page) => p.locator("#logic button").first();
    await crate(b).click();
    const cell = await b.locator("#selection").innerText();
    await b.locator("#duplicate").click();
    await rename(a, "While Bo copies");
    await named(b, "While Bo copies");
    assert.match(await help(b), /destination for the copy/);
    assert.equal(await b.locator("#selection").innerText(), cell);
    // The source of the copy goes, so the copy ends.
    await a.locator('[data-tool="asset:crate"]').click();
    await a.locator("canvas").click();
    await b.locator('[data-tool="select"]').click();
    await b.waitForFunction(() => document.querySelector("#sync")?.textContent?.includes("by Ada"));
    await b.locator("canvas").click();
    await b.locator("#selection").filter({ hasText: "crate" }).waitFor();
    await b.locator("#duplicate").click();
    await a.locator('[data-tool="erase"]').click();
    await a.locator("canvas").click();
    await b.locator("#help").filter({ hasText: "Select or drag an item" }).waitFor();
    assert.equal(await b.locator("#selection").innerText(), "Terrain");

    // A field with its old value again does not hold back Bo's work.
    const scale = a.locator("#scale");
    await crate(a).click();
    const before = await scale.inputValue();
    await scale.fill("0.5");
    await scale.fill(before);
    await scale.blur();
    await rename(b, "Bo's work");
    await named(a, "Bo's work");
    // A real change does. Studio says so in the strip and with the download.
    await scale.fill("0.5");
    await rename(b, "Bo's next work");
    await status(a, "Changes from Bo are waiting");
    if (process.env.STUDIO_SCREENSHOT)
      await a.screenshot({ path: process.env.STUDIO_SCREENSHOT.replace(/(\.\w+)?$/, "-waiting$1") });
    const file = await save(a);
    assert.equal(file.levels[0]?.name, "Bo's work");
    assert(file.levels[0]?.objects.some(o => o.scale === 0.5));
    await a.locator("#notice").filter({ hasText: "Changes from Bo are not included" }).waitFor();
    await status(a, "Conflict with Bo");
    // The choice would replace the map under a playtest.
    await a.locator("#test").click();
    assert(await a.locator("#latest").isHidden());
    await a.locator("#stop").click();
    await a.locator("#latest").click();
    await status(a, "Last edit by Bo");

    // Undo with an open field warns first. The next edit is then no conflict with the author's own Undo.
    await rename(a, "Ada's work");
    await status(b, "Last edit by Ada");
    await a.waitForFunction(() => !(document.querySelector("#undo") as HTMLButtonElement).disabled);
    await crate(a).click();
    await scale.fill("0.75");
    await a.locator("#undo").click();
    await a.locator("#notice").filter({ hasText: "The object change is not applied" }).waitFor();
    await a.waitForTimeout(800);
    assert.equal(await b.locator("#name").inputValue(), "Ada's work");
    await a.locator("#undo").click();
    await named(a, "Bo's next work");
    assert.equal(await scale.inputValue(), before);
    await scale.fill("0.75");
    await a.locator("#saveObject").click();
    await a.waitForFunction(() => !(document.querySelector("#undo") as HTMLButtonElement).disabled);
    await status(a, "Last edit by Ada");
    assert(await a.locator("#latest").isHidden());

    // The author's own Undo can also wait for an open field. The download says so.
    let answer!: () => void;
    const answered = new Promise<void>(resolve => {
      answer = resolve;
    });
    await a.route("**/sync", async route => {
      if (route.request().postDataJSON().action === "undo") await answered;
      await route.continue();
    });
    await a.locator("#undo").click();
    await scale.fill("0.5");
    answer();
    await status(a, "Your Undo or Redo is waiting");
    const own = await save(a);
    assert(own.levels[0]?.objects.some(o => o.scale === 0.5));
    await a.locator("#notice").filter({ hasText: "Your Undo or Redo is not included" }).waitFor();
    await a.unrouteAll({ behavior: "wait" });
    await a.locator("#latest").click();
    await status(a, "Last edit by Ada");

    // A refused edit explains itself, and the fields show the project again.
    await a.locator('[data-tool="npc"]').click();
    await a.locator("canvas").click();
    await v.locator("#npcPanel").waitFor();
    await v.locator("#behaviour").selectOption("chase");
    const refused = v.locator("#notice").filter({ hasText: "Viewer access only" });
    await refused.waitFor();
    assert.equal(await v.locator("#behaviour").inputValue(), "patrol");
    await v.locator('[data-tool="select"]').click();
    await v.locator("canvas").click();
    await refused.waitFor({ state: "detached" });
    await a.locator("#model").setInputFiles({
      name: "tent.obj",
      mimeType: "text/plain",
      buffer: Buffer.from("v 0 0 0\nv 1 0 0\nv 0 1 1\nf 1 2 3"),
    });
    await v.locator('[data-tool="asset:tent"]').click();
    await v.locator("#remove").click();
    await refused.waitFor();

    // The open tabs have the only copies after the host stops. A new host must not replace them.
    await rename(a, "An hour of work");
    await Promise.all([b, v].map(p => named(p, "An hour of work")));
    const work = await save(a);
    const stopped = once(server, "close");
    sockets.close();
    server.close();
    server.closeAllConnections();
    await stopped;
    await status(a, "Offline");
    ({ server, sockets } = createStudioHost(undefined, members));
    server.listen(port, "127.0.0.1");
    await once(server, "listening");
    await Promise.all([a, b, v].map(p => status(p, "The host restarted without your version")));
    assert.deepEqual(await save(b), work);
    assert(await v.locator("#latest").isVisible());
    assert(await v.locator("#replace").isHidden());
    if (process.env.STUDIO_SCREENSHOT)
      await a.screenshot({ path: process.env.STUDIO_SCREENSHOT.replace(/(\.\w+)?$/, "-restart$1") });
    a.once("dialog", dialog => void dialog.accept());
    await a.locator("#replace").click();
    // The other tabs hold the same copy, so they have nothing to decide.
    await Promise.all([a, b, v].map(p => status(p, "Last edit by Ada")));
    for (const p of [a, b, v]) assert(await p.locator("#latest").isHidden());
    assert.deepEqual(await save(v), work);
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
  await status(a, "Changes from Bo are waiting");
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
  // Bo must see the undone copy first. An older revision would cause a conflict below.
  await b.waitForFunction(() => document.querySelectorAll("#levels button").length === 1);
  await a.locator("#redo").click();
  await b.locator("#levels button").nth(1).waitFor();
  await a.waitForFunction(() => document.querySelectorAll("#levels button").length === 2);
  await status(a, "Last edit by Ada");
  await pick(a, "select");
  await a.locator("#condition").selectOption("touch");
  await a.locator("#arrival").selectOption("1");
  await b.locator("#name").fill("Remote change");
  await b.locator("#name").blur();
  await status(a, "Changes from Bo are waiting");
  assert.notEqual((await save(a)).levels[0]?.name, "Remote change");
  await a.locator("#notice").filter({ hasText: "Changes from Bo are not included" }).waitFor();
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
  // The host takes no edit now, but the author still gets a file.
  await b.locator("#logic button").first().click();
  await b.locator("#scale").fill("0.5");
  assert.equal((await save(b)).levels[0]?.name, "Local copy");
  await b.locator("#notice").filter({ hasText: "The open object change is not included" }).waitFor();
  await b.waitForTimeout(1300);
  assert.equal(attempts.length, 3);
  assert((attempts[1] ?? 0) - (attempts[0] ?? 0) >= 900);
  assert((attempts[2] ?? 0) - (attempts[1] ?? 0) >= 1900);
  await together();
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  sockets.close();
  server.close();
}
