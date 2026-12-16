import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import type { Browser, Page } from "playwright-core";

const fixture = resolve("test/fixtures/seed-dash.json");
// Seed Dash as a standalone project, with an extra point at tick 12 that disappears at tick 13.
const seedDash = readFileSync("examples/seed-dash/game.ts", "utf8").replace("../../src/game.ts", "simwren");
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
        ...["typescript", "@types/node"].map(pkg => resolve("node_modules", pkg)),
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
        page.setDefaultTimeout(10000);
        page.on("pageerror", error => errors.push(error.message));
        page.on("console", message => {
          if (message.type() === "error") errors.push(message.location().url + " " + message.text());
        });
        pages.push(page);
        return page;
      }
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
      await panel.getByText("Browser frames · this tab").waitFor();
      await panel
        .locator("dd")
        .filter({ hasText: /^\d+\.\d+ ms at tick \d+$/ })
        .waitFor();
      const frames = await panel.locator("dt:text('Frames timed') + dd").innerText();
      assert(Number(frames) > 0, frames);
      assert.equal(await a.locator("#one").isEnabled(), true);
      await shoot(a, "after-overlay.png");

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
      await shoot(a, "after-build-error.png");
      const reloaded = a.waitForEvent("load");
      write("index.html", index.replace("<h1>Last Light</h1>", "<h1>Last Light, edited</h1>"));
      write("client.ts", client);
      await reloaded;
      await a.locator("h1").filter({ hasText: "Last Light, edited" }).waitFor();
      assert.equal(await banner.isHidden(), true);
      await b.locator("h1").filter({ hasText: "Last Light, edited" }).waitFor();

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
      await shoot(debug, "after-debugger.png");
      await debug.getByRole("button", { name: "Next tick" }).click();
      await debug.getByText(`Recorded state after tick ${cli.tick + 1}`).waitFor();
      assert.equal(await debug.locator(".line.diverged").count(), 0);
    } finally {
      child.kill("SIGTERM");
      await exited;
    }
    assert.deepEqual(errors, []);
  } finally {
    await Promise.allSettled(pages.map(page => page.close()));
    rmSync(root, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  try {
    await devTools(browser, process.env.SIMWREN_SCREENSHOTS);
    console.log("Live reload, diagnostics and the replay debugger passed.");
  } finally {
    await browser.close();
  }
}
