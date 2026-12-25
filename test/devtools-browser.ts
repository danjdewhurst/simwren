import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import type { Browser, Page } from "playwright-core";
import { chromePath, launchChrome } from "./chrome.ts";

const fixture = resolve("test/fixtures/seed-dash.json");
// Seed Dash as a standalone project, with an extra point at tick 12 that disappears at tick 13.
const seedDash = readFileSync("examples/seed-dash/game.ts", "utf8")
  .replace("../../src/game.ts", "simwren")
  .replace("../../src/input.ts", "simwren/input");
const regression = `${seedDash}
const step = game.step;
game.step = (state, inputs) => {
  const next = step.call(game, state, inputs);
  const bird = next.birds[0];
  if (bird && next.tick === 12) bird.score++;
  if (bird && next.tick === 13) bird.score--;
  return next;
};
`;
const seedDashProject = `import { defineProject } from "simwren/project";
import { game } from "./game.ts";
export default defineProject(game, {
  gameId: "seed-dash",
  rulesRevision: "1",
  bots: [state => state.seed, (state, tick) => (tick % 3 === 1 ? state.seed : null)],
  maxTicks: 500,
  done: state => state.winner !== null,
});
`;
const seedDashClient = `import { connect } from "simwren/client";
const status = document.querySelector("#status");
connect<{ tick: number }, unknown>(({ state }) => {
  if (status) status.textContent = "Seed Dash tick " + state.tick;
}, () => {});
`;

/**
 * Edit a generated game under simwren dev. Check the overlay, a compile error, the automatic
 * reload and the replay debugger on the known tick 12 regression. Optionally save screenshots.
 */
export async function devTools(browser: Browser, screenshots?: string) {
  const root = mkdtempSync(join(tmpdir(), "simwren devtools "));
  const cwd = join(root, "reload game");
  const flags = { encoding: "utf8", timeout: 45000 } as const;
  const pages: Page[] = [];
  const errors: string[] = [];
  const write = (name: string, text: string) => writeFileSync(join(cwd, name), text);
  const read = (name: string) => readFileSync(join(cwd, name), "utf8");
  const shoot = async (page: Page, name: string) => {
    if (screenshots) await page.screenshot({ path: join(screenshots, name) });
  };
  try {
    execFileSync(process.execPath, ["dist/src/cli/bin.js", "create", cwd, "--json"], flags);
    const npm = process.env.npm_execpath;
    execFileSync(
      npm ? process.execPath : "npm",
      [
        ...(npm ? [npm] : []),
        "install",
        "--offline",
        "--no-save",
        "--no-audit",
        "--no-fund",
        "--ignore-scripts",
        ...["typescript", "@types/node", "playwright-core"].map(pkg => resolve("node_modules", pkg)),
      ],
      { ...flags, cwd },
    );
    const child = spawn(join(cwd, "node_modules/.bin/simwren"), ["dev", "--port", "0", "--json"], { cwd });
    const exited = once(child, "close");
    let stderr = "";
    child.stderr.on("data", chunk => {
      stderr += chunk;
    });
    try {
      const lines = createInterface({ input: child.stdout });
      const [line] = await Promise.race([
        once(lines, "line", { signal: AbortSignal.timeout(45000) }),
        exited.then(() => assert.fail(stderr)),
      ]);
      const url = `http://127.0.0.1:${JSON.parse(line).port}/`;
      async function open() {
        const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
        page.setDefaultTimeout(45_000);
        page.on("pageerror", error => errors.push(error.message));
        page.on("console", message => {
          if (message.type() === "error") errors.push(message.location().url + " " + message.text());
        });
        pages.push(page);
        return page;
      }
      // Before a player joins, the debugger explains that it has no match. This is no error.
      const live = await open();
      await live.goto(url + "simwren-dev/debugger");
      await live.getByText("Build 1 runs.").waitFor();
      await shoot(live, "after-debugger-start.png");
      const openLive = live.getByRole("button", { name: "Open the current match" });
      await openLive.click();
      await live.getByText("No match has started. Open the game page and play, then try again.").waitFor();
      assert.equal(await live.locator(".result .bad").count(), 0);
      assert.equal(await live.locator("main").isHidden(), true);

      const a = await open();
      const b = await open();
      await a.goto(url);
      await b.goto(url);
      await a.locator("#status").filter({ hasText: "Your turn" }).waitFor();

      // The overlay separates server step time from this tab's frame time.
      const pill = a.locator("[data-simwren-dev] button.pill");
      await pill.filter({ hasText: /^Sim \d+\.\d+ ms · Frame \d+\.\d+ ms$/ }).waitFor();
      await pill.click();
      assert.equal(await pill.getAttribute("aria-expanded"), "true");
      const panel = a.locator("[data-simwren-dev] .panel");
      await panel.getByText("Simulation · server").waitFor();
      await panel.getByText("Browser frames · last 240").waitFor();
      await panel
        .locator("dd")
        .filter({ hasText: /^\d+\.\d+ ms at tick \d+$/ })
        .waitFor();
      // Each tab gets its own snapshots, and every tab shows the traffic of both.
      await panel.getByText("Network · server to player").waitFor();
      for (const player of ["Player 1", "Player 2"])
        await panel
          .locator(`dt:text-is("${player}") + dd`)
          .filter({ hasText: /^\d+ B · [\d.]+ K?B\/s$/ })
          .waitFor();
      assert.equal(await panel.locator(".heavy").isHidden(), true);
      const frames = await panel.locator("dt:text('Frames timed') + dd").innerText();
      assert(Number(frames) > 0, frames);
      assert.equal(await a.locator("#one").isEnabled(), true);
      // The panel follows the pill, has a stable name and closes on Escape with focus on the pill.
      assert.equal(await pill.getAttribute("aria-controls"), "simwren-dev-panel");
      assert.equal(await pill.getAttribute("aria-label"), "Sim and frame times");
      assert.match((await a.locator("#simwren-dev-pill-description").textContent()) ?? "", /^Simulation /);
      await shoot(a, "after-overlay.png");
      const focused = () =>
        a.evaluate(
          () => document.querySelector("[data-simwren-dev]")?.shadowRoot?.activeElement?.className ?? "",
        );
      await pill.focus();
      await a.keyboard.press("Tab");
      assert.equal(await focused(), "hide");
      await a.keyboard.press("Tab");
      assert.equal(await focused(), "reset");
      await a.keyboard.press("Escape");
      assert.equal(await panel.isHidden(), true);
      assert.equal(await focused(), "pill");
      // Hide the overlay. The choice lasts for this tab across reloads.
      await a.locator("[data-simwren-dev] button.hide").click();
      const show = a.locator("[data-simwren-dev] button.show");
      await show.waitFor();
      assert.equal(await pill.isHidden(), true);
      await a.reload();
      await show.waitFor();
      assert.equal(await pill.isHidden(), true);
      if (screenshots) {
        await a.setViewportSize({ width: 390, height: 844 });
        await shoot(a, "after-overlay-phone.png");
        await a.setViewportSize({ width: 1280, height: 720 });
      }
      await show.click();
      await pill.waitFor();
      assert.equal(await b.locator("[data-simwren-dev] button.pill").isVisible(), true);

      // A compile error names the file and keeps the page. A fix reloads it.
      const client = read("client.ts");
      const index = read("index.html");
      write("client.ts", `${client}\nconst broken: number = "light";\n`);
      const where = `client.ts:${client.split("\n").length + 1}:7`;
      const banner = a.locator("[data-simwren-dev] .banner");
      await banner.filter({ hasText: where }).waitFor();
      assert.match(
        await banner.innerText(),
        /Build failed[\s\S]*TS2322[\s\S]*last successful build keeps running/,
      );
      assert.equal(await a.locator("h1").innerText(), "Last Light");
      const height = await banner.evaluate(node => node.getBoundingClientRect().height);
      assert(height <= 720 * 0.4 + 1, String(height));
      await shoot(a, "after-build-error.png");
      // The details collapse, so the banner does not cover the game controls.
      await banner.getByRole("button", { name: "Hide details" }).click();
      await banner.getByRole("button", { name: "Show details" }).waitFor();
      assert.equal(await banner.getByText("last successful build keeps running").isHidden(), true);
      const reloaded = a.waitForEvent("load");
      write("index.html", index.replace("<h1>Last Light</h1>", "<h1>Last Light, edited</h1>"));
      write("client.ts", client);
      await reloaded;
      await a.locator("h1").filter({ hasText: "Last Light, edited" }).waitFor();
      assert.equal(await banner.isHidden(), true);
      await b.locator("h1").filter({ hasText: "Last Light, edited" }).waitFor();

      // An error in the rules stops the match. The banner gives the cause and the line, also after a reload.
      const rules = read("game.ts");
      // After a reload, the tab that joins first has the first turn.
      const turn = () =>
        Promise.any(
          [a, b].map(async page => {
            const take = page.locator("#one:enabled");
            await take.waitFor();
            return take;
          }),
        );

      // One press opens the match that the author plays now, at its latest tick.
      await (await turn()).click();
      const state = live.locator("main pre");
      const latest = async () => {
        await openLive.click();
        await live.locator("button.primary[aria-disabled=false]").first().waitFor();
        return (await state.innerText()).includes('"lights": 10');
      };
      const deadline = Date.now() + 45_000;
      while (!(await latest())) {
        assert(Date.now() < deadline, await state.innerText());
        await live.waitForTimeout(100);
      }
      const tickNumber = live.getByLabel("Tick number");
      const opened = Number(await tickNumber.inputValue());
      await live.getByText(`Opened the current match up to tick ${opened}.`).waitFor();
      await live.getByText(`Tick ${opened} of ${opened}`, { exact: true }).waitFor();
      // Step back to the tick with the command of the player.
      for (let tick = opened; !(await live.locator("table").innerText()).includes('"take":1'); ) {
        assert(tick > 1, "no tick has the command");
        await live.getByRole("button", { name: "Previous tick" }).click();
        await live.getByText(`Recorded state after tick ${--tick}`, { exact: true }).waitFor();
      }
      assert.match(await live.locator(".changes").innerText(), /\$\.lights/);
      // The starter gives each match a random id, so the replay starts from the recorded state.
      await live.getByRole("button", { name: "Replay with current rules" }).click();
      await live.getByText(`Replay matches all ${opened} ticks.`).waitFor();
      await shoot(live, "after-debugger-live.png");
      // A long match says where its recording starts.
      await live.route("**/simwren-dev/live", async route => {
        const response = await route.fetch();
        await route.fulfill({ response, json: { ...(await response.json()), startTick: 4000 } });
      });
      await openLive.click();
      await live
        .getByText("This match is too long to hold from the start. Tick 0 here is match tick 4000.")
        .waitFor();
      await live.getByText(/^Tick (\d+) of \1 · match tick 4\d{3}$/).waitFor();
      await live.unroute("**/simwren-dev/live");

      const taken = "const lights = state.lights - take;";
      assert(rules.includes(taken));
      const failing = a.waitForEvent("load");
      write(
        "game.ts",
        rules.replace(taken, `${taken}\n    if (lights < 11) throw new Error("no lamp left");`),
      );
      await failing;
      await (await turn()).click();
      const stopped =
        /Match stopped\s+Room failed during tick at tick \d+\.\s+Error: no lamp left\s+at .*\(\.\/game\.ts:\d+:\d+\)/;
      await banner.filter({ hasText: "Match stopped" }).waitFor();
      assert.match(await banner.innerText(), stopped);
      await shoot(a, "after-match-error.png");
      // The debugger opens the stopped match up to its last complete tick and names the error.
      await openLive.click();
      const reason = live.getByText(
        /^The match stopped after match tick \d+\. Room failed during tick at tick/,
      );
      await reason.waitFor();
      const [, end] = /match tick (\d+)/.exec(await reason.innerText()) ?? [];
      assert.match(await reason.innerText(), /Error: no lamp left at .*\(\.\/game\.ts:\d+:\d+\)/);
      // A quick click can stop the match at its first step.
      const heading = end === "0" ? "Recorded initial state" : `Recorded state after tick ${end}`;
      await live.getByText(heading, { exact: true }).waitFor();
      assert.match(await state.innerText(), /"lights": 11/);
      await shoot(live, "after-debugger-stopped.png");
      await live.close();
      await a.reload();
      await banner.filter({ hasText: "no lamp left" }).waitFor();
      const recovered = a.waitForEvent("load");
      write("game.ts", rules);
      await recovered;
      await turn();
      assert.equal(await banner.isHidden(), true);

      // The page shows each kind of error in the client, and the host reports it once for both tabs.
      const status = async () => (await fetch(`${url}simwren-dev/status`)).json();
      const failures: { name: string; code: string; where: RegExp; message: string; key?: string }[] = [
        {
          name: "top",
          code: `${client}\nthrow new Error("test lamp: top");\n`,
          where: /^dist\/client\.js:\d+:\d+$/,
          message: "Error: test lamp: top",
        },
        {
          name: "draw",
          code: client.replace(
            "latest = state;",
            'latest = state;\n    if (state.lights) throw new Error("test lamp: draw");',
          ),
          where: /^dist\/client\.js:\d+:\d+$/,
          message: "Error: test lamp: draw",
        },
        {
          name: "key",
          code: `${client}\ndocument.addEventListener("keydown", () => { throw new Error("test lamp: <img src=x>"); });\n`,
          where: /^dist\/client\.js:\d+:\d+$/,
          message: "Error: test lamp: <img src=x>",
          key: "x",
        },
        {
          name: "promise",
          code: `${client}\nsetTimeout(() => void Promise.reject(new Error("test lamp: promise")));\n`,
          where: /^dist\/client\.js:\d+:\d+$/,
          message: "Error: test lamp: promise",
        },
        {
          name: "bare import",
          code: `import "simwren/random";\n${client}`,
          where: /^index\.html$/,
          message: 'TypeError: Failed to resolve module specifier "simwren/random".',
        },
        {
          name: "missing import",
          code: `// @ts-nocheck\nimport "./absent.js";\n${client}`,
          where: /^dist\/client\.js$/,
          message: "The browser cannot load this script or one of its imports.",
        },
      ];
      for (const { name, code, where, message, key } of failures) {
        assert.notEqual(code, client);
        const loads = [a, b].map(tab => tab.waitForEvent("load"));
        write("client.ts", code);
        await Promise.all(loads);
        for (const tab of [a, b]) {
          const shown = tab.locator("[data-simwren-dev] .banner");
          if (key) {
            await tab.locator("[data-simwren-dev] .pill:not(.offline)").waitFor();
            assert.equal(await shown.isHidden(), true, `${name} shows an earlier error`);
            // The same error twice still counts once.
            await tab.keyboard.press(key);
            await tab.keyboard.press(key);
          }
          await shown.filter({ hasText: message }).waitFor();
          assert.match(await shown.locator(".where").innerText(), where, name);
          assert.equal(await shown.locator("strong").innerText(), "Page error");
          assert.equal(await shown.locator("img").count(), 0);
          assert.doesNotMatch(await shown.innerText(), /more error/);
        }
        if (name === "top") await shoot(a, "after-page-error.png");
        const deadline = Date.now() + 45_000;
        while (!(await status()).client) assert(Date.now() < deadline, `${name}: no status`);
        const { client: reported } = await status();
        assert.equal(reported.code, "client");
        assert(reported.message.startsWith(message), reported.message);
        assert.match([reported.file, reported.line, reported.column].filter(Boolean).join(":"), where);
        if (reported.line) {
          const line = readFileSync(join(cwd, "dist/client.js"), "utf8").split("\n")[reported.line - 1];
          assert.equal(reported.source, line?.trim().replace(/\s+/g, " "));
          assert.match(reported.source, /test lamp/);
        }
        if (name !== "draw") continue;
        // The screenshot command stops at the error. A wait for the first draw prints no page error.
        const shot = spawn(join(cwd, "node_modules/.bin/simwren"), ["screenshot", "failed.png", "--json"], {
          cwd,
          env: { ...process.env, CHROME_PATH: chromePath() },
          timeout: 45000,
        });
        let output = "";
        let detail = "";
        shot.stdout.on("data", chunk => {
          output += chunk;
        });
        shot.stderr.on("data", chunk => {
          detail += chunk;
        });
        const [exit] = await once(shot, "close");
        assert.equal(exit, 1, detail);
        assert.equal(JSON.parse(output).code, "screenshot", detail);
        assert.doesNotMatch(output, /test lamp/);
        assert.match(detail, /^Page error: Error: test lamp: draw\n {4}at dist\/client\.js:\d+:\d+$/m);
      }
      // A classic script can fail before the page is complete. Repeats do not hide the next error.
      const html = readFileSync(join(cwd, "index.html"), "utf8");
      const classic = `<script>for (let i = 0; i < 10; i++) dispatchEvent(new ErrorEvent("error",
        { message: "test lamp: again", filename: location.href, lineno: 1 }));
        throw new Error("test lamp: classic");</script>`;
      const early = [a, b].map(tab => tab.waitForEvent("load"));
      write("client.ts", client);
      write("index.html", classic + html);
      await Promise.all(early);
      await banner.filter({ hasText: "test lamp: again" }).filter({ hasText: "1 more error." }).waitFor();
      assert.equal(await a.evaluate(() => "simwrenDevErrors" in window), false);
      const printed = Date.now() + 45_000;
      while (!stderr.includes("Page error: Error: test lamp: classic")) {
        assert(Date.now() < printed, stderr);
        await a.waitForTimeout(50);
      }

      // A fix reloads both tabs and clears the error.
      const fixed = [a, b].map(tab => tab.waitForEvent("load"));
      write("index.html", html);
      await Promise.all(fixed);
      await turn();
      for (const tab of [a, b])
        assert.equal(await tab.locator("[data-simwren-dev] .banner").isHidden(), true);
      assert.equal((await status()).client, undefined);
      for (const { message } of failures)
        assert.equal(stderr.split(`Page error: ${message}`).length, 2, `${message}\n${stderr}`);

      // Swap in the Seed Dash rules with the known regression. The debugger finds tick 12.
      const swapped = a.waitForEvent("load");
      write("game.ts", regression);
      write("simwren.ts", seedDashProject);
      write("client.ts", seedDashClient);
      await swapped;
      await a
        .locator("#status")
        .filter({ hasText: /Seed Dash tick \d+/ })
        .waitFor();
      const replay = spawnSync(join(cwd, "node_modules/.bin/simwren"), ["replay", fixture, "--json"], {
        cwd,
        encoding: "utf8",
      });
      assert.equal(replay.status, 1, replay.stderr);
      const cli = JSON.parse(replay.stdout);
      assert.equal(cli.tick, 12);

      const debug = await open();
      await debug.goto(url + "simwren-dev/debugger");
      await debug.getByText(/^Build \d+ runs\.$/).waitFor();
      // A trace over 16 MiB gets a 413 that the page can read, not a network error.
      const tooLarge = await debug.evaluate(async () => {
        const response = await fetch("/simwren-dev/trace", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: new Uint8Array(17 * 1024 * 1024).fill(32),
        });
        return { status: response.status, code: (await response.json()).code };
      });
      assert.deepEqual(tooLarge, { status: 413, code: "read" });
      await debug.locator("input[type=file]").setInputFiles(fixture);
      await debug.getByText("seed-dash · rules 1 · 51 ticks").waitFor();
      await debug.getByText("Tick 0 is the initial state").waitFor();
      await debug.getByRole("button", { name: "Replay with current rules" }).click();
      await debug.getByText(`First divergence at tick ${cli.tick}`).waitFor();
      assert.equal(await debug.getByLabel("Tick number").inputValue(), String(cli.tick));
      const field = debug.locator(".line.diverged");
      await field.waitFor();
      assert.equal(await field.getAttribute("data-path"), cli.path);
      assert.match(
        await field.innerText(),
        new RegExp(`"score": ${cli.expected},?\\s*← current rules: ${cli.actual}`),
      );
      const rows = await debug.locator("table tr").allInnerTexts();
      assert.deepEqual(
        rows.map(row => row.replace(/\s+/g, " ").trim()),
        cli.inputs.map(
          (command: unknown, slot: number) =>
            `Slot ${slot} ${command === null ? "null · no new command" : JSON.stringify(command)}`,
        ),
      );
      assert(await debug.locator(".line.changed").count());
      assert.match(await field.innerText(), /^≠/);
      assert.match(await debug.locator(".changes").innerText(), /^Changed: .*\$\.tick/);
      await shoot(debug, "after-debugger.png");
      await debug.getByRole("button", { name: "Next tick" }).click();
      await debug.getByText(`Recorded state after tick ${cli.tick + 1}`).waitFor();
      assert.equal(await debug.locator(".line.diverged").count(), 0);

      // A button with nothing to do keeps focus instead of dropping it to the page.
      const last = debug.getByRole("button", { name: "Next tick" });
      await debug.getByLabel("Tick number").fill("51");
      await debug.getByLabel("Tick number").press("Enter");
      await debug.getByText("Tick 51 of 51").waitFor();
      await last.focus();
      await last.press("Enter");
      assert.equal(await last.getAttribute("aria-disabled"), "true");
      assert.equal(
        await debug.evaluate(() => document.activeElement?.getAttribute("aria-label")),
        "Next tick",
      );
      await debug.getByText("Tick 51 of 51").waitFor();

      // A replay reply for an earlier trace does not touch the trace that is open now.
      let release = () => {};
      const held = new Promise<void>(resolve => {
        release = resolve;
      });
      await debug.route("**/simwren-dev/replay", async route => {
        const response = await route.fetch();
        await held;
        await route.fulfill({ response });
      });
      const replayButton = debug.getByRole("button", { name: "Replay with current rules" });
      await replayButton.click();
      const second = JSON.parse(readFileSync(fixture, "utf8"));
      second.rulesRevision = "second";
      // This trace predates a state field that the current rules add.
      for (const step of second.steps.slice(2)) delete step.expectedState.winner;
      await debug.locator("input[type=file]").setInputFiles({
        name: "second.json",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify(second)),
      });
      await debug.getByText("Opened second.json.").waitFor();
      await debug.getByText("Tick 0 is the initial state").waitFor();
      assert.equal(await replayButton.getAttribute("aria-disabled"), "true");
      release();
      await debug.locator("button.primary[aria-disabled=false]").waitFor();
      assert.equal(await debug.locator(".result").innerText(), "");
      assert.equal(await debug.getByLabel("Tick number").inputValue(), "0");
      await debug.unroute("**/simwren-dev/replay");
      // The button works again for the open trace.
      await replayButton.click();
      await debug.getByText("First divergence at tick 3").waitFor();
      await debug.getByText("Recorded state after tick 3").waitFor();
      assert.equal(await field.count(), 1);
      assert.equal(await field.getAttribute("data-path"), "$.winner");
      assert.match(await field.innerText(), /^≠\s*"winner": absent\s*← current rules: null/);

      // A new build marks the replay result stale.
      const generation = Number(/Build (\d+) runs/.exec(await debug.locator(".build").innerText())?.[1]);
      write("game.ts", `${regression}\n// edited\n`);
      await debug.getByText(`Build ${generation + 1} runs.`).waitFor();
      await debug
        .getByText(`Stale: build ${generation + 1} replaced the rules after this replay. Replay again.`)
        .waitFor();
      // The last build also reloads the game tabs. Close them first, or a reload can meet a stopped server.
      for (const page of pages) await page.close();
    } finally {
      child.kill("SIGTERM");
      await exited;
    }
    // Chrome logs the expected 413 and the absent module as failed resource loads.
    const expected =
      /\/simwren-dev\/trace .*\b413\b|\/absent\.js .*\b404\b|test lamp: |specifier "simwren\/random"/;
    assert.deepEqual(
      errors.filter(error => !expected.test(error)),
      [],
    );
  } finally {
    await Promise.allSettled(pages.map(page => page.close()));
    rmSync(root, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const browser = await launchChrome();
  try {
    await devTools(browser, process.env.SIMWREN_SCREENSHOTS);
    console.log("Live reload, diagnostics and the replay debugger passed.");
  } finally {
    await browser.close();
  }
}
