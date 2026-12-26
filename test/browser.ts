import { createServer } from "node:http";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, writeFileSync, readFileSync, rmSync, statSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { installStarter, starterHost } from "./last-light.ts";
import assert from "node:assert/strict";
import { once } from "node:events";
import { type Browser, type Page, firefox, webkit } from "playwright-core";
import { chromePath, launchChrome } from "./chrome.ts";
import { createConstructionHost } from "../examples/construction/serve.ts";
import { createSeedDashHost, createSeedDashRooms, seedDashSaves } from "../examples/seed-dash/serve.ts";
import {
  gameNames,
  invite,
  inviteLinks,
  lobbyCount,
  partialRooms,
  recoverTideCall,
  retrySchedule,
  roomTabs,
  savedProfiles,
  silentReturn,
  tabTitles,
  waitingRoom,
} from "./room-browser.ts";
import { assetGame } from "./asset-browser.ts";
import { devTools } from "./devtools-browser.ts";
import { lobbyRecovery } from "./lobby-browser.ts";
import { practiceRooms } from "./practice-browser.ts";
import { seatFailures, seatMemory, seatsPage } from "./seats-browser.ts";
import {
  activate,
  checkCodes,
  checkHiddenCodes,
  checkInput,
  checkLook,
  checkMovement,
  checkLobbyHold,
  checkShadowModal,
  type Device,
  fakeGamepad,
} from "./input-browser.ts";
import { checkBoardFit, tapCorner } from "./board-fit.ts";
import { beamYardKeys } from "./construction-keys.ts";
import { burrowSprites, burrowWalk } from "./sprite-browser.ts";
import { audioGame } from "./audio-browser.ts";
import { checkRoomButton, exampleRooms } from "./example-rooms-browser.ts";
import { landscapePhones } from "./phone-browser.ts";
import { roomClientFiles } from "../src/server/client-files.ts";
import { createTideCallHost, createTideCallRooms } from "../examples/tide-call/serve.ts";

type Host = ReturnType<typeof createTideCallHost>;

async function smoke(browser: Browser, host: Host, check: (a: Page, b: Page) => Promise<void>) {
  const { server, sockets } = host;
  const errors: string[] = [];
  const pages: Page[] = [];
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening", { signal: AbortSignal.timeout(5000) });
    const address = server.address();
    assert(address && typeof address === "object");
    const url = `http://127.0.0.1:${address.port}/`;
    async function player(width: number, height: number, touch: boolean) {
      const page = await browser.newPage({ viewport: { width, height }, hasTouch: touch });
      pages.push(page);
      page.setDefaultTimeout(30_000);
      page.on("pageerror", e => errors.push(e.message));
      page.on("console", msg => {
        if (msg.type() === "error") errors.push(msg.location().url + " " + msg.text());
      });
      const solo =
        "rooms" in host
          ? page.locator("#invite").waitFor()
          : page
              .waitForEvent("websocket")
              .then(peer => peer.waitForEvent("framereceived", { timeout: 5000 }));
      await Promise.all([page.goto(url), solo]);
      assert.equal(page.url(), url);
      return page;
    }
    const a = await player(1280, 720, false);
    const b = await player(390, 844, true);
    if ("rooms" in host) await invite(a, b);
    await check(a, b);
    assert.deepEqual(errors, []);
  } finally {
    await Promise.allSettled(pages.map(page => page.close()));
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    server.close();
  }
}

const yardParts = { board: "#board", columns: 10, tile: 44, text: ["#player", "output"], buttons: 7 };

async function beamYard(a: Page, b: Page) {
  await a.getByText(/Duo/).waitFor();
  await checkBoardFit(b, yardParts, "Beam Yard with two players");
  // The corner cells must take a tap on a phone on its side.
  await b.setViewportSize({ width: 844, height: 390 });
  await tapCorner(b, "#board", "top right");
  await b.getByText(/^J6 · /).waitFor();
  await tapCorner(b, "#board", "bottom left");
  await b.getByText(/^A1 · /).waitFor();
  await b.setViewportSize({ width: 390, height: 844 });
  const cell = (page: Page, name: string) => page.locator(`[aria-label^="${name} "]`);
  await cell(a, "D1").click();
  await a.mouse.move(1, 1);
  await cell(a, "C1").focus();
  await a.keyboard.press("ArrowRight");
  assert(await cell(a, "D1").evaluate(el => el.matches(":focus-visible") && !el.matches(":hover")));
  assert.equal(await cell(a, "D1").evaluate(el => getComputedStyle(el).outlineStyle), "solid");
  await cell(a, "I1").click();
  await a.getByText(/Outside grid/).waitFor();
  assert(await a.locator("#confirm").isDisabled());
  await a.getByText(/Horizontal/).click();
  assert.equal(await a.locator(".ghost").count(), 3);
  assert(
    await a.evaluate(() => {
      const confirm = document.querySelector<HTMLButtonElement>("#confirm");
      const second = document.querySelector<HTMLButtonElement>('[aria-label^="A1 "]');
      if (!confirm || !second) throw new Error("Missing controls");
      confirm.click();
      second.click();
      if (!confirm.disabled) return false;
      confirm.click();
      return confirm.disabled;
    }),
  );
  await b.locator('[aria-label^="I3 P1 floor"]').waitFor();
  await cell(a, "I1").click();
  await cell(b, "G1").tap();
  await b.getByText(/Overlap/).waitFor();
  assert(await b.locator("#confirm").isDisabled());
  await b.locator("nav button").filter({ hasText: "remove" }).tap();
  await cell(b, "I2").tap();
  await b.getByText(/Other player's part/).waitFor();
  assert(await b.locator("#confirm").isDisabled());
  await b.locator("nav button").filter({ hasText: "roof" }).tap();
  await cell(b, "H4").tap();
  await b.locator("#confirm").tap();
  await a.locator('[aria-label^="I4 P2 roof"]').waitFor();
  await a.locator("nav button").filter({ hasText: "remove" }).click();
  await a.getByText(/Estimated collapse count: 1/).waitFor();
  await checkBoardFit(a, yardParts, "Beam Yard before a removal");
  await a.locator("#confirm").click();
  for (const page of [a, b]) {
    await page.locator(".built").first().waitFor({ state: "detached" });
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  await a.close();
  await b.getByText(/Solo/).waitFor();
  await checkBoardFit(b, yardParts, "Beam Yard alone");
}

async function seedDash(a: Page, b: Page) {
  await a.getByText(/Two players/).waitFor();
  await b.locator("#sky").filter({ hasText: "you" }).waitFor();
  if (await b.locator("#options").count()) await checkRoomButton(b, "Seed Dash");
  await b.locator("canvas").tap();
  for (const page of [a, b]) await page.locator("#sky").filter({ hasText: "· 1" }).waitFor();
  // The room acknowledged the tap, so the predicting client reports its measured delay.
  await b
    .locator("#network")
    .filter({ hasText: /^Prediction on · Delay \d+ ms$/ })
    .waitFor();
  // Play the next seed with the keyboard alone. The cursor starts at the centre.
  const board = a.getByRole("application", { name: /^Seed Dash field/ });
  await board.focus();
  for (let i = 0; i < 5; i++) await a.keyboard.press("ArrowLeft");
  for (let i = 0; i < 4; i++) await a.keyboard.press("ArrowDown");
  assert.equal(await a.locator("#tile").textContent(), "Column 2, row 9. Seed here.");
  await a.waitForFunction(() => {
    const context = document.querySelector("canvas")?.getContext("2d");
    return context?.getImageData(24, 8 * 24, 1, 1).data.join() === "255,247,219,255";
  });
  await a.keyboard.press("Enter");
  for (const page of [a, b]) await page.locator("#coral").filter({ hasText: "· 1" }).waitFor();
  // A press moves the bird before the release, so a slow click adds no delay.
  const box = await board.boundingBox();
  assert(box);
  await a.mouse.move(box.x + (9.5 * box.width) / 13, box.y + (2.5 * box.height) / 9);
  await a.mouse.down();
  for (const page of [a, b]) await page.locator("#coral").filter({ hasText: "· 2" }).waitFor();
  await a.mouse.up();
  await b.close();
  if (await a.locator("#options").count()) await a.getByText("Match paused").waitFor();
  else {
    await a.getByText(/Solo practice/).waitFor();
    // A new tab with #motion=off shows each snapshot as it arrives and still reports the delay.
    const browser = a.context().browser();
    assert(browser);
    const c = await browser.newPage();
    try {
      await c.goto(new URL("/#motion=off", a.url()).href);
      await c.locator("#sky").filter({ hasText: "you" }).waitFor();
      await c
        .locator("#network")
        .filter({ hasText: /^Prediction off$/ })
        .waitFor();
      await c.locator("canvas").click();
      await c
        .locator("#network")
        .filter({ hasText: /^Prediction off · Delay \d+ ms$/ })
        .waitFor();
    } finally {
      await c.close();
    }
  }
}

async function tideCall(a: Page, b: Page) {
  await a.waitForSelector("#hand button:enabled");
  await b.waitForSelector("#hand button:enabled");
  const scores = [0, 0];
  for (let round = 1; round <= 5; round++) {
    const left = a.locator("#hand button").first();
    const right = b.locator("#hand button").last();
    const x = Number(await left.textContent()),
      y = Number(await right.textContent());
    const before = await a.locator("main").innerText();
    await right.tap();
    await b.locator("#prompt").filter({ hasText: "locked" }).waitFor();
    assert.equal(await a.locator("main").innerText(), before);
    await left.focus();
    await a.keyboard.down("Enter");
    for (const page of [a, b])
      await page
        .locator("#result")
        .filter({ hasText: "Round " + round })
        .waitFor();
    // Key repeats must not activate the next focused card or the new-match link.
    await a.keyboard.down("Enter");
    await a.keyboard.up("Enter");
    const winner = (round % 2 ? x > y : x < y) ? 0 : 1;
    scores[winner] = (scores[winner] ?? 0) + 1;
    for (const [slot, page] of [a, b].entries()) {
      assert.equal(await page.locator("#you").textContent(), String(scores[slot]));
      assert.equal(await page.locator("#rival").textContent(), String(scores[1 - slot]));
      assert.equal(await page.locator("#mine .card").textContent(), String(slot === 0 ? x : y));
      assert.equal(await page.locator("#theirs .card").textContent(), String(slot === 0 ? y : x));
      assert.equal(await page.locator("#hand button").count(), 5 - round);
      assert.equal(await page.locator("#hand .chosen").count(), 0);
    }
    if (round === 1) {
      for (const [width, height] of [
        [568, 320],
        [600, 500],
        [480, 400],
        [1280, 720],
      ] as const) {
        await a.setViewportSize({ width, height });
        for (const place of ["#mine", "#theirs"]) {
          const card = await a.locator(place + " .card").boundingBox();
          const label = await a.locator(place + " > span").boundingBox();
          assert(card && label && label.y >= card.y + card.height);
        }
      }
    }
  }
  // The shared host keeps its reload link and lets both players start again without it.
  const link = a.getByRole("link", { name: "New match" });
  await link.waitFor();
  assert.equal(await link.getAttribute("href"), "/");
  // The button ignores a press just after the final reveal.
  await a.waitForTimeout(500);
  for (const page of [a, b]) await page.getByRole("button", { name: "Play again" }).click();
  for (const page of [a, b]) {
    await page.waitForSelector("#hand button:enabled");
    assert.equal(await page.locator("#hand button").count(), 5);
    assert.equal(await page.locator("#next > *:visible").count(), 0);
  }
  await b.close();
  await a.waitForSelector("#hand button:disabled");
}

async function checkUi(page: Page) {
  // Removing the focused child can redirect a real key press to the page body.
  await page.evaluate(async () => {
    const entry = "simwren/ui";
    const { bindControls }: typeof import("../src/client/ui.ts") = await import(entry);
    const dialog = document.createElement("dialog");
    dialog.id = "shortcut-modal";
    const target = document.createElement("button");
    const background = document.createElement("button");
    dialog.append(target);
    document.body.append(background, dialog);
    const release = bindControls([
      {
        button: background,
        key: "k",
        run: () => {
          dialog.dataset.moved = "yes";
        },
      },
    ]);
    dialog.addEventListener(
      "close",
      () => {
        release();
        background.remove();
        dialog.remove();
      },
      { once: true },
    );
    dialog.showModal();
    target.focus();
    target.remove();
  });
  await page.keyboard.press("k");
  const blocked = await page.locator("#shortcut-modal").evaluate((dialog: HTMLDialogElement) => {
    dialog.close();
    return !dialog.dataset.moved;
  });
  assert(blocked, "A modal without a focused child must still block background shortcuts.");
  const result = await page.evaluate(async () => {
    const entry = "simwren/ui";
    const { bindControls, canvas2d, scoreboard }: typeof import("../src/client/ui.ts") = await import(entry);
    const root = document.createElement("div");
    const status = document.createElement("p");
    scoreboard(root, status, ["<b>A</b>", "B"])(
      { slot: 0, connected: [true, true] },
      { scores: [1, 2], winner: 1 },
    );
    const button = document.createElement("button");
    const input = document.createElement("input");
    document.body.append(button, input);
    let hits = 0;
    const unbind = bindControls([{ button, key: "j", run: () => hits++ }]);
    const shortcut = button.getAttribute("aria-keyshortcuts");
    const press = (target: HTMLElement, options?: KeyboardEventInit) =>
      target.dispatchEvent(
        new KeyboardEvent("keydown", { key: "j", bubbles: true, cancelable: true, ...options }),
      );
    press(input);
    press(document.body, { isComposing: true });
    press(document.body, { ctrlKey: true });
    press(document.body, { repeat: true });
    button.disabled = true;
    press(document.body);
    button.disabled = false;
    button.hidden = true;
    press(document.body);
    button.hidden = false;
    const ignored = hits;
    const consumed = !press(document.body);
    button.click();
    const active = hits;
    unbind();
    press(document.body);
    button.click();
    const removed = !button.hasAttribute("aria-keyshortcuts");
    button.remove();
    input.remove();

    const frame = document.createElement("iframe");
    document.body.append(frame);
    const doc = frame.contentDocument;
    if (!doc) throw new Error("Missing iframe document.");
    const outside = doc.createElement("button");
    const editable = doc.createElement("input");
    const dialog = doc.createElement("dialog");
    const inside = doc.createElement("button");
    dialog.append(inside);
    doc.body.append(outside, editable, dialog);
    outside.setAttribute("aria-keyshortcuts", "old");
    const actions: string[] = [];
    const release = bindControls([
      { button: outside, key: "2", run: () => actions.push("move") },
      { button: inside, key: "x", run: () => actions.push("dialog") },
    ]);
    press(editable, { key: "2" });
    const adopted = document.createElement("input");
    doc.body.append(adopted);
    press(adopted, { key: "2" });
    dialog.showModal();
    press(inside, { key: "2" });
    press(inside, { key: "x" });
    dialog.close();
    press(doc.body, { key: "2", shiftKey: true });
    Object.defineProperty(outside, "checkVisibility", { value: undefined });
    outside.style.display = "none";
    press(doc.body, { key: "2" });
    outside.style.display = "";
    press(doc.body, { key: "2" });
    try {
      const duplicate = bindControls([{ button: outside, key: "z", run() {} }]);
      duplicate();
      actions.push("duplicate");
    } catch {
      actions.push("rejected");
    }
    document.body.append(outside);
    press(doc.body, { key: "2" });
    release();
    const reuse = bindControls([{ button: outside, key: "z", run: () => actions.push("rebound") }]);
    outside.click();
    reuse();
    actions.push(outside.getAttribute("aria-keyshortcuts") ?? "missing");
    frame.remove();
    outside.remove();

    const source = document.createElement("canvas");
    source.width = 20;
    source.height = 10;
    const sprite = canvas2d(source);
    sprite.rect(0, 0, 10, 10, "red");
    sprite.circle(15, 5, 5, "blue");
    const canvas = document.createElement("canvas");
    const art = canvas2d(canvas);
    const { ctx } = art;
    ctx.fillStyle = "#abcdef";
    ctx.beginPath();
    ctx.rect(80, 0, 10, 10);
    art.circle(100, 20, 4, "red");
    art.sprite(source, { x: 0, y: 0, width: 20, height: 10 });
    art.sprite(source, { x: 25, y: 0, width: 10, height: 10 }, { x: 10, y: 0, width: 10, height: 10 });
    art.bar({ x: 40, y: 0, width: 20, height: 10 }, 0.5, "red", "blue");
    art.text("A", 50, 40, "20px sans-serif", "red");
    ctx.fill();
    const pixels = [5, 15, 30, 45, 55, 85].map(x => Array.from(ctx.getImageData(x, 5, 1, 1).data));
    const text = ctx.getImageData(35, 25, 30, 30).data.some(n => n > 0);
    art.clear();
    const blank = !ctx.getImageData(0, 0, canvas.width, canvas.height).data.some(n => n > 0);
    return {
      actions,
      literal: root.querySelector("span")?.textContent,
      ignored,
      consumed,
      active,
      hits,
      shortcut,
      removed,
      pixels,
      text,
      blank,
    };
  });
  const red = [255, 0, 0, 255];
  const blue = [0, 0, 255, 255];
  assert.deepEqual(result, {
    actions: ["dialog", "move", "move", "rejected", "rebound", "old"],
    literal: "<b>A</b> (you)",
    ignored: 0,
    consumed: true,
    active: 2,
    hits: 2,
    shortcut: "j",
    removed: true,
    pixels: [red, blue, blue, red, blue, [171, 205, 239, 255]],
    text: true,
    blank: true,
  });
}

async function checkBoard(page: Page, finished: boolean) {
  assert.deepEqual(await page.locator("#scores strong").allTextContents(), [finished ? "1" : "0", "0"]);
  const lit = await page.locator("canvas").evaluate((canvas: HTMLCanvasElement) => {
    const context = canvas.getContext("2d");
    return context?.getImageData(0, 0, canvas.width, canvas.height).data.some(value => value > 0);
  });
  assert.equal(lit, !finished);
}

async function checkPhone(page: Page, finished: boolean) {
  for (const [width, height] of [
    [320, 568],
    [568, 320],
    [390, 844],
  ] as const) {
    await page.setViewportSize({ width, height });
    assert(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <= innerWidth &&
          document.documentElement.scrollHeight <= innerHeight,
      ),
    );
    const lines = await page.locator(".player span").evaluateAll(nodes =>
      nodes.map(node => {
        const range = document.createRange();
        range.selectNodeContents(node);
        return range.getClientRects().length;
      }),
    );
    assert.deepEqual(lines, [1, 1], "Each player label should fit on one line");
    const controls = await page.locator(finished ? "#restart:visible" : "#controls button:visible").all();
    assert.equal(controls.length, finished ? 1 : 2);
    const options = page.getByRole("button", { name: "Room options" });
    const room = (await options.isVisible()) ? await options.boundingBox() : null;
    if (room) assert(room.width >= 44 && room.height >= 44);
    for (const control of controls) {
      const box = await control.boundingBox();
      assert(box && box.width >= 44 && box.height >= 44);
      if (room)
        assert(
          room.x + room.width <= box.x ||
            room.y + room.height <= box.y ||
            room.x >= box.x + box.width ||
            room.y >= box.y + box.height,
          "Room controls must not cover game controls",
        );
    }
  }
}

async function lastLight(a: Page, b: Page, responsive: boolean) {
  await a.locator("#status").filter({ hasText: "Your turn" }).waitFor();
  await b
    .locator("#status")
    .filter({ hasText: responsive ? "Player 1’s turn" : "Rival" })
    .waitFor();
  if (responsive) {
    await checkUi(a);
    // checkUi removes a focused frame. Return focus as a player would before a gamepad move.
    await a.evaluate(() => window.focus());
    await checkInput(b);
    await checkMovement(b);
    await checkLook(b);
    await checkCodes(b);
    await checkHiddenCodes(b);
    await a.getByText("Player 1 (you)").waitFor();
    await b.getByText("Player 2 (you)").waitFor();
    assert.equal(await b.locator("#count").getAttribute("aria-live"), "polite");
    assert(await b.locator("#one").isDisabled());
    for (const page of [a, b]) await checkBoard(page, false);
    await checkPhone(b, false);
  } else {
    await a.getByText(/Player 1 · Your turn/).waitFor();
    await b.getByText(/Player 2 · Rival/).waitFor();
  }
  const take = responsive ? await b.locator("#two").boundingBox() : null;
  // The responsive sample binds each move to a key, a click, a tap and a gamepad button.
  const devices: Device[] = ["keyboard", "touch", "gamepad", "keyboard", "mouse", "gamepad", "keyboard"];
  if (responsive) for (const page of [a, b]) await fakeGamepad(page);
  for (let remaining = 11, turn = 0; remaining > 0; turn++) {
    const device = responsive ? (devices[turn] ?? "keyboard") : remaining % 3 === 2 ? "keyboard" : "touch";
    if (remaining % 3 === 2) {
      await activate(a, device, { selector: "#two", key: "2", gamepad: 15 });
      remaining -= 2;
    } else {
      await activate(b, device, { selector: "#one", key: "1", gamepad: 14 });
      remaining--;
    }
    for (const page of [a, b])
      await page
        .locator("#count")
        .filter({ hasText: new RegExp("^" + remaining + " lights? left$") })
        .waitFor();
  }
  await a.getByText(/You won/).waitFor();
  await b.getByText(responsive ? /Player 1 won/ : /Your rival won/).waitFor();
  if (responsive) {
    await checkPhone(b, true);
    // A second tap at the original move coordinates must not start another match.
    assert(take);
    const restart = await b.locator("#restart").boundingBox();
    assert(restart && restart.y + restart.height <= take.y, "Separate rematch from the move row");
    await b.touchscreen.tap(take.x + take.width / 2, take.y + take.height / 2);
    for (const page of [a, b]) await checkBoard(page, true);
  }
  // The responsive sample also binds the rematch to the bottom face button.
  if (responsive) await activate(b, "gamepad", { selector: "#restart", key: "", gamepad: 0 });
  else await b.locator("#restart").tap();
  for (const page of [a, b]) {
    await page.getByText("11 lights left").waitFor();
    if (responsive) await checkBoard(page, false);
  }
  await b.close();
  if (await a.locator("#options").count()) await a.getByText("Match paused").waitFor();
  else await a.getByText(/Open a second tab/).waitFor();
  assert(await a.locator("#one").isDisabled());
}

async function starter(browser: Browser, layout: "minimal" | "responsive") {
  const root = mkdtempSync(join(tmpdir(), "simwren browser "));
  const cwd = join(root, "new game");
  try {
    installStarter(cwd, layout);
    const screenshot = async (status: number, ...args: string[]) => {
      const child = spawn(join(cwd, "node_modules/.bin/simwren"), ["screenshot", ...args, "--json"], {
        cwd,
        env: { ...process.env, CHROME_PATH: chromePath() },
        timeout: 45000,
      });
      let stdout = "",
        stderr = "";
      child.stdout.on("data", chunk => {
        stdout += chunk;
      });
      child.stderr.on("data", chunk => {
        stderr += chunk;
      });
      const [code] = await once(child, "close");
      assert.equal(code, status, stderr);
      return JSON.parse(stdout);
    };
    const file = join(cwd, "one.png");
    const result = await screenshot(0, file, "--width", "390", "--height", "844");
    assert.deepEqual(result, { ok: true, file, width: 390, height: 844 });
    const png = readFileSync(file);
    assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    assert.equal(png.readUInt32BE(16), 390);
    assert.equal(png.readUInt32BE(20), 844);
    if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal((await screenshot(1, file)).code, "write");
    assert.deepEqual(readFileSync(file), png);
    const { project, files, host } = await starterHost(cwd);
    // Count commands before the room can combine two restarts in a single tick.
    let restarts = 0;
    let moves = 0;
    host.sockets.on("connection", socket => {
      socket.on("message", data => {
        const { take } = JSON.parse(data.toString());
        if (take === "restart") restarts++;
        if (typeof take === "number") moves++;
      });
    });
    await smoke(browser, host, (a, b) => lastLight(a, b, layout === "responsive"));
    assert.equal(restarts, 1, "Only the deliberate rematch tap should send a restart");
    assert.equal(moves, 7, "Each press of any device should send one move");
    assert(project.createRoomHost);
    const privateHost = project.createRoomHost({ ...files, ...roomClientFiles() });
    await smoke(browser, privateHost, async (a, b) => {
      if (layout === "responsive") {
        // The move buttons are available, so only the lobby's modal can stop these presses.
        await a.locator("#status").filter({ hasText: "Your turn" }).waitFor();
        await a.locator("#one:enabled").waitFor();
        await checkLobbyHold(a, b);
      }
      await a.getByRole("button", { name: "Room options" }).click();
      if (layout === "responsive") await checkShadowModal(a, [14, 15, 0]);
      await a.getByRole("button", { name: "End match" }).click();
      await a.getByRole("button", { name: "End for everyone" }).click();
      for (const page of [a, b]) await page.getByText("A player ended the match.").waitFor();
      await invite(a, b);
      await lastLight(a, b, layout === "responsive");
    });
    if (layout === "responsive") return;

    // A slow first draw must win over the blank page and subsequent fast ticks.
    const html = join(cwd, "index.html");
    const bare =
      '<script type="importmap">{"imports":{"simwren/client":"/simwren-client.js"}}</script><script type="module" src="/client.js"></script><body></body>';
    writeFileSync(html, bare);
    const client = join(cwd, "client.ts");
    writeFileSync(
      client,
      `import {connect} from "simwren/client";
    let draws=0;
    connect(async()=>{
      draws++;
      await new Promise(resolve=>setTimeout(resolve,300));
      document.body.style.background=draws===1?"#154a78":"red";
    },()=>{});`,
    );
    const slow = join(cwd, "slow.PNG");
    await screenshot(0, slow);
    async function firstPixel(image: string) {
      const viewer = await browser.newPage();
      try {
        return await viewer.evaluate(async src => {
          const image = new Image();
          image.src = src;
          await image.decode();
          const ctx = document.createElement("canvas").getContext("2d");
          ctx?.drawImage(image, 0, 0);
          return Array.from(ctx?.getImageData(0, 0, 1, 1).data ?? []);
        }, "data:image/png;base64," + readFileSync(image).toString("base64"));
      } finally {
        await viewer.close();
      }
    }
    assert.deepEqual(await firstPixel(slow), [21, 74, 120, 255]);

    // Encode the recorded tick, slot, roster and state in one colour. A command must not change the view.
    writeFileSync(
      client,
      `import {connect} from "simwren/client";
    import type {Move,State} from "./game.ts";
    const room=connect<State,Move>(({slot,tick,connected,state})=>{
      const seats=connected.filter(Boolean).length;
      document.body.style.background="rgb("+[slot*100+seats,state.lights,tick]+")";
      setTimeout(()=>room.send({match:state.match,step:state.step,take:1}));
    },()=>{document.body.style.background="red";});`,
    );
    const trace = join(cwd, "match.json");
    execFileSync(join(cwd, "node_modules/.bin/simwren"), ["playtest", "--record", trace, "--json"], { cwd });
    const { initialState, steps } = JSON.parse(readFileSync(trace, "utf8"));
    for (const [args, tick, slot] of [
      [["--tick", "3", "--slot", "1"], 3, 1],
      [["--tick", "0"], 0, 0],
      [[], steps.length, 0],
    ] as const) {
      const image = join(cwd, `tick-${tick}.png`);
      const result = await screenshot(0, image, "--trace", trace, ...args);
      assert.deepEqual(result, { ok: true, file: image, width: 1280, height: 720, tick, slot });
      const { lights } = tick ? steps[tick - 1].expectedState : initialState;
      assert.deepEqual(await firstPixel(image), [slot * 100 + 2, lights, tick, 255]);
    }

    // A failed DNS lookup would also cause a console error. Prove neither
    // HTTP nor WebSocket traffic reaches another server in the first place.
    let hits = 0;
    const other = createServer((_, response) => {
      hits++;
      response.writeHead(200, { "Access-Control-Allow-Origin": "*" }).end("ok");
    });
    other.on("upgrade", (_, socket) => {
      hits++;
      socket.destroy();
    });
    other.listen(0, "127.0.0.1");
    const blocked = join(cwd, "blocked.png");
    try {
      await once(other, "listening", { signal: AbortSignal.timeout(5000) });
      const address = other.address();
      assert(address && typeof address === "object");
      const target = "127.0.0.1:" + address.port;
      writeFileSync(
        html,
        bare +
          '<script>fetch("http://' +
          target +
          '/").catch(()=>{});new WebSocket("ws://' +
          target +
          '/play");</script>',
      );
      assert.equal((await screenshot(1, blocked)).code, "screenshot");
      assert.equal(hits, 0);
    } finally {
      other.closeAllConnections();
      other.close();
    }
    writeFileSync(html, bare);
    writeFileSync(
      client,
      'import {connect} from "simwren/client"; const room=connect(()=>room.close(),()=>{});',
    );
    assert.equal((await screenshot(1, blocked)).code, "screenshot");
    writeFileSync(
      client,
      'import {connect} from "simwren/client";connect(async()=>{await new Promise(resolve=>setTimeout(resolve,800));},()=>{});',
    );
    const rules = join(cwd, "game.ts");
    writeFileSync(
      rules,
      readFileSync(rules, "utf8").replace(
        "step(state, inputs) {",
        'step(state, inputs) { if (state.step===0) throw new Error("bad game");',
      ),
    );
    assert.equal((await screenshot(1, blocked)).code, "screenshot");
    assert(!existsSync(blocked));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

async function privateExamples(browser: Browser) {
  await smoke(browser, createSeedDashRooms(), seedDash);
  const saves = mkdtempSync(join(tmpdir(), "simwren-browser-saves-"));
  try {
    const storage = { fail: false };
    const base = seedDashSaves(join(saves, "saves"));
    const store = {
      read: (game: string, key: string) =>
        storage.fail ? Promise.reject(new Error("Test outage")) : base.store.read(game, key),
      write: (game: string, key: string, text: string) => base.store.write(game, key, text),
      close: () => base.store.close?.() ?? Promise.resolve(),
    };
    const saving = createSeedDashRooms({ saves: { ...base, store } });
    // The host logs the test outage. Keep it out of the test output.
    const log = console.error;
    console.error = () => {};
    try {
      await smoke(browser, saving, (a, b) => savedProfiles(a, b, saving, storage));
    } finally {
      console.error = log;
      await saving.rooms.stop();
    }
  } finally {
    rmSync(saves, { recursive: true, force: true });
  }
  const rooms = createTideCallRooms();
  await smoke(browser, rooms, async (a, b) => {
    await recoverTideCall(a, b, rooms);
    await roomTabs(a, b, rooms);
    await retrySchedule(browser, a.url());
  });
  for (const host of [createTideCallRooms(), createSeedDashRooms()]) await silentReturn(browser, host);
  for (const host of [createTideCallRooms(), createSeedDashRooms()]) await inviteLinks(browser, host);
  for (const host of [createTideCallRooms(), createSeedDashRooms()]) await tabTitles(browser, host);
  for (const host of [createTideCallRooms(), createSeedDashRooms()]) await waitingRoom(browser, host);
  await lobbyCount(browser);
  await lobbyRecovery(browser);
  await partialRooms(browser);
  await practiceRooms(browser);
  await gameNames(browser, createTideCallRooms(), createSeedDashRooms());
  console.log(
    browser.browserType().name(),
    browser.version(),
    "passed private rooms, recovery and a new match.",
  );
}

const browser = await launchChrome();
try {
  await starter(browser, "minimal");
  await starter(browser, "responsive");
  console.log("Last Light and private screenshot checks passed.");
  await assetGame(browser);
  console.log("Declared assets passed through dev and private rooms.");
  await audioGame();
  console.log("Audio passed blocked playback, retry, volumes, mute, scene changes and cleanup.");
  await devTools(browser);
  console.log("Live reload, diagnostics and the replay debugger passed.");
  await seatMemory(browser);
  console.log("Two tabs kept their seats in ten reloads.");
  await seatsPage(browser);
  await seatFailures(browser);
  console.log("The seats page showed and played every seat.");
  await smoke(browser, createConstructionHost(), beamYard);
  await smoke(browser, createConstructionHost(), beamYardKeys);
  console.log("Beam Yard passed.");
  await smoke(browser, createSeedDashHost(), seedDash);
  console.log("Seed Dash passed.");
  await landscapePhones(browser);
  console.log("Seed Dash, Burrow Run and Burrowbound fit on a phone on its side.");
  await burrowSprites(browser);
  await burrowWalk(browser);
  console.log("Burrow Run sprites, layers, camera, text scores and fallbacks passed.");
  await privateExamples(browser);
  await exampleRooms();
  console.log("The other two-player examples passed by invite.");
  await smoke(browser, createTideCallHost(), tideCall);
  console.log("Tide Call passed.");
} finally {
  await browser.close();
}

for (const [engine, executablePath] of [
  [firefox, process.env.FIREFOX_PATH],
  [webkit, process.env.WEBKIT_PATH],
] as const) {
  if (!executablePath) continue;
  const other = await engine.launch({ executablePath });
  try {
    await privateExamples(other);
  } finally {
    await other.close();
  }
}
