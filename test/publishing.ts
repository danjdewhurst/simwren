import { execFile, execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { Page } from "playwright-core";
import { archive } from "../examples/studio/archive.ts";
import { runtime } from "../examples/studio/runtime.ts";
import { puzzle } from "../examples/studio/two-switch.ts";
import { parseProject } from "../src/project3d.ts";
import { launchChrome } from "./chrome.ts";

// test/publishing.sh prepares a private, disposable worker. Never log a receipt or a browser error.
const root = process.env.TRIAL;
if (!root || process.env.SIMWREN_WORKER !== "github-hosted") throw Error("Use test/publishing.sh");
const file = (name: string) => join(root, name);
const journal = file("host/.local/state/simwren/pending.json");
const receipt = file("pair.json");
const read = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const pair = read(receipt);
const update = ["publish", "--target", "trial", "--update", receipt];
const rollback = (release: string) =>
  cli("pair", "rollback", "--target", "trial", "--to", release, "--confirm", receipt);
let step = "startup";
function expect(ok: unknown, label: string) {
  if (!ok) {
    console.error("Failed assertion", label);
    throw Error();
  }
  console.log(label);
}
function cli(game: string, ...args: string[]) {
  const child = spawnSync("simwren", [...args, "--json"], {
    cwd: file(game),
    encoding: "utf8",
    timeout: 300000,
  });
  const response = JSON.parse(child.stdout);
  if (!response.ok && /^[a-z-]{1,32}$/.test(response.code)) {
    console.log(game, args[0], child.status, response.code);
  }
  if (child.status !== (response.ok ? 0 : 1)) throw Error();
  return response;
}
async function until(test: () => boolean) {
  const deadline = performance.now() + 90000;
  while (!test()) {
    if (performance.now() >= deadline) throw Error();
    await delay(250);
  }
}
async function end(page: Page) {
  await page.getByRole("button", { name: "Room options" }).click();
  await page.getByText("End match", { exact: true }).click();
  await page.getByText("End for everyone", { exact: true }).click();
  await page.getByText("Create room", { exact: true }).waitFor();
}
async function scenario() {
  const browser = await launchChrome({ chromiumSandbox: true, args: ["--enable-unsafe-swiftshader"] });
  async function enter(url: string) {
    const page = await browser.newPage({ ignoreHTTPSErrors: true });
    page.setDefaultTimeout(10000);
    await page.goto(url);
    await page.waitForURL(new URL(url).origin + "/");
    return page;
  }
  async function match(url = pair.url, lights = 11, returning?: Page) {
    const a = returning ?? (await enter(url)),
      b = await enter(url);
    if (returning) {
      await a.goto(url);
      await a.waitForURL(new URL(url).origin + "/");
    }
    await a.getByText("Create room", { exact: true }).click();
    await b.locator("#invite").fill(await a.getByLabel("Invite code", { exact: true }).inputValue());
    await b.locator("#join").click();
    await a.locator("#one:enabled").click();
    await b.locator("#one:enabled").waitFor();
    await b.reload();
    await b.locator("#one:enabled").waitFor();
    expect((await b.locator("#count").textContent()) === lights - 1 + " lights left", "multiplayer resumed");
    return a;
  }
  try {
    if (process.argv[2] === "recover") {
      step = "daemon recovery";
      await until(() => ["pair", "solo"].every(name => cli(name, "status").routed));
      await end(await match());
      step = "publish Studio beside the solo game";
      const path = file("game.tar");
      const publishStudio = () => cli("pair", ...update, "--studio", path);
      const prefix = runtime();
      async function exportGame(name: string) {
        const game = archive(prefix, parseProject({ ...puzzle, name }));
        writeFileSync(path, Buffer.from(await game.arrayBuffer()));
      }
      await exportGame("First");
      const studio = publishStudio();
      expect(studio.ready && studio.url === pair.url, "Studio published at existing link");
      writeFileSync(receipt, JSON.stringify(studio));
      const a = await enter(studio.url),
        b = await enter(studio.url);
      await a.getByText("Create room", { exact: true }).click();
      await b.locator("#invite").fill(await a.getByLabel("Invite code", { exact: true }).inputValue());
      await b.locator("#join").click();
      await a.locator("#score").filter({ hasText: "P1" }).waitFor();
      await b.locator("#score").filter({ hasText: "P2" }).waitFor();
      // A route switch invalidates old sessions even when the private URL stays the same.
      const level = async () => {
        const page = await enter(studio.url);
        try {
          return await page.evaluate(async () => (await fetch("/level.json")).json());
        } finally {
          await page.close();
        }
      };
      expect((await level()).assets[0].id === "crate", "Studio asset loaded");
      await end(a);
      step = "Studio update and rollback";
      writeFileSync(path, "invalid");
      expect(publishStudio().code === "studio", "malformed archive refused");
      await exportGame("Second");
      writeFileSync(file("wrong"), "");
      const failed = publishStudio();
      rmSync(file("wrong"));
      expect(failed.code === "access" && (await level()).name === "First", "Studio recovered");
      const changed = publishStudio();
      expect(
        changed.ready && changed.url === studio.url && (await level()).name === "Second",
        "updated Studio level",
      );
      writeFileSync(receipt, JSON.stringify(changed));
      const restored = rollback(studio.release);
      expect(
        restored.ready && restored.url === studio.url && (await level()).name === "First",
        "restored Studio level",
      );
      writeFileSync(receipt, JSON.stringify(restored));
      expect(cli("solo", "status").release === read(file("solo.json")).release, "solo game unchanged");
      for (const name of ["pair", "solo"]) {
        expect(
          cli(name, "unpublish", "--target", "trial", "--confirm", file(name + ".json")).removed,
          "removed " + name,
        );
        expect(cli(name, "status").code === "missing", "absent " + name);
        const old = new URL("/enter", read(file(name + ".json")).url);
        expect((await fetch(old)).status === 404, "private entry removed for " + name);
      }
      step = "publish with player saves";
      const entry = file("pair/simwren.ts");
      const source = readFileSync(entry, "utf8")
        .replace("import { createHost,", "import { createLocalSaveStore, createHost,")
        .replace(
          "...options,",
          `...options,
        saves: {
          gameId:"garden", store:createLocalSaveStore("data"),
          progress:(s:State)=>s.lights,
          accepts:(v:unknown):v is number=>typeof v==="number",
          restore:(s:State,slot:number,v:number)=>slot===0?{...s,lights:v}:s
        },`,
        );
      writeFileSync(entry, source.replace('typeof v==="number"', 'typeof v==="number" && v>=10'));
      function publish(...args: string[]) {
        const result = cli("pair", "publish", "--target", "trial", ...args);
        expect(result.ready, "persistent release ready");
        writeFileSync(receipt, JSON.stringify(result));
        return result;
      }
      const first = publish();
      const player = await match(first.url);
      await end(player);
      step = "retain progress on update";
      appendFileSync(file("pair/index.html"), "\n<!-- saves -->");
      writeFileSync(entry, source);
      const next = publish("--update", receipt);
      expect(next.release !== first.release, "updated saved game");
      await end(await match(next.url, 10, player));
      step = "restart a writer killed with a live lock";
      const docker = (...args: string[]) =>
        execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
      const writer = docker(
        "ps",
        "--no-trunc",
        "-q",
        "--filter",
        "label=org.simwren.hostname=pair.games.test",
      );
      expect(/^[a-f0-9]{64}$/.test(writer), "one live writer");
      docker("exec", writer, "test", "-s", "/app/data/.lock");
      docker("kill", writer);
      docker("start", writer);
      await until(() => docker("inspect", "--format", "{{.State.Health.Status}}", writer) === "healthy");
      expect(cli("pair", "status").release === next.release, "writer restarted");
      step = "refuse rollback to an incompatible save format";
      expect(rollback(first.release).code === "health", "incompatible rollback refused");
      expect(cli("pair", "status").release === next.release, "current game survived failed rollback");
      step = "restore original writer after incompatible startup";
      writeFileSync(entry, source.replace('typeof v==="number"', 'typeof v==="number" && v===11'));
      expect(cli("pair", ...update).code === "health", "rejected incompatible saves");
      expect(cli("pair", "status").release === next.release, "old release restored");
      await end(await match(next.url, 9, player));
      step = "retain progress on removal";
      const remove = () =>
        expect(
          cli("pair", "unpublish", "--target", "trial", "--confirm", receipt).removed,
          "removed persistent release",
        );
      remove();
      writeFileSync(entry, source);
      const again = publish();
      await end(await match(again.url, 8, player));
      remove();
      return;
    }
    step = "private access and solo play";
    expect((await fetch(new URL("/", pair.url))).status === 403, "anonymous access denied");
    const solo = await enter(read(file("solo.json")).url);
    await solo.getByText("Create room", { exact: true }).click();
    await solo.getByText(/HP 9/).waitFor();
    await solo.keyboard.press("d");
    await solo.getByText(/Tonics 0/).waitFor();
    await end(solo);
    step = "busy match";
    const a = await match();
    appendFileSync(file("pair/index.html"), "\n<!-- update -->");
    expect(cli("pair", ...update).playing === 1, "occupied release refused");
    step = "isolate game diagnostics";
    const logs = cli("pair", "logs", "--release", pair.release, "--limit", "20");
    expect(
      logs.release === pair.release && logs.events.some((e: { type: string }) => e.type === "resumed"),
      "pair resume visible",
    );
    const other = cli("solo", "logs");
    expect(
      other.release !== pair.release && other.events.every((e: { type: string }) => e.type !== "resumed"),
      "solo logs isolated",
    );
    expect(cli("solo", "logs", "--release", pair.release).code === "conflict", "wrong digest refused");
    expect(cli("pair", "logs", "--limit", "1").events.length <= 1, "bounded output");
    step = "interrupt during drain";
    const interrupted = new Promise<number | null>(resolve => {
      const child = execFile("simwren", [...update, "--wait", "90", "--json"], {
        cwd: file("pair"),
        timeout: 180000,
      });
      child.once("close", code => resolve(code));
    });
    await until(
      () =>
        existsSync(journal) &&
        read(journal).next &&
        readFileSync(file("host/.local/state/simwren/pair.games.test/admission"), "utf8") === "drain",
    );
    expect(
      cli("pair", "unpublish", "--target", "trial", "--confirm", receipt).code === "busy",
      "host lock held",
    );
    step = "stop the updating helper";
    const pid = Number(readFileSync(file("updater"), "utf8"));
    if (!readFileSync("/proc/" + pid + "/cmdline", "utf8").includes("simwren-host")) throw Error();
    process.kill(pid, "SIGKILL");
    expect((await interrupted) === 1, "no success after interruption");
    step = "recover the interrupted update";
    await until(() => !existsSync(journal));
    const restored = cli("pair", "status");
    expect(
      restored.release === pair.release && restored.playing === 1 && !restored.draining,
      "old room retained",
    );
    await end(a);
    step = "wrong upstream";
    writeFileSync(file("wrong"), "");
    const failed = cli("pair", ...update);
    rmSync(file("wrong"));
    expect(
      failed.code === "access" && cli("pair", "status").release === pair.release,
      "wrong route rolled back",
    );
    await end(await match());
    step = "repeat publish";
    const next = cli("pair", ...update);
    expect(next.ready && next.url === pair.url && next.release !== pair.release, "same link, new release");
    writeFileSync(receipt, JSON.stringify(next));
    step = "select a retained image";
    const listed = cli("pair", "releases");
    expect(
      listed.release === next.release &&
        listed.releases[0].release === pair.release &&
        listed.releases[0].available &&
        !JSON.stringify(listed).includes("/enter"),
      "old release available",
    );
    const playing = await match();
    expect(rollback(pair.release).code === "active", "busy rollback refused");
    await end(playing);
    writeFileSync(file("wrong"), "");
    const bad = rollback(pair.release);
    rmSync(file("wrong"));
    expect(
      bad.code === "access" && cli("pair", "status").release === next.release,
      "failed rollback restored current release",
    );
    step = "disconnect from rollback before commit";
    const project = read(file("pair/simwren.publish.json"));
    const connection = execFile(
      "ssh",
      [
        "trial",
        "simwren-host",
        "rollback",
        "1",
        project.projectId,
        project.hostname,
        pair.release,
        next.release,
      ],
      { timeout: 180000 },
    );
    const closed = new Promise<number | null>(resolve => connection.once("close", resolve));
    connection.stdin?.write(new URL(next.url).hash.slice(1));
    await until(() => existsSync(journal));
    connection.stdin?.end();
    expect(
      (await closed) === 1 && cli("pair", "status").release === next.release,
      "rollback cancelled on EOF",
    );
    step = "rollback at the same link";
    const back = rollback(pair.release);
    expect(
      back.ready && back.release === pair.release && back.url === pair.url,
      "rolled back at original link",
    );
    writeFileSync(receipt, JSON.stringify(back));
  } finally {
    await browser.close();
  }
}
await scenario().catch(() => {
  console.error("Publishing trial failed during " + step);
  process.exitCode = 1;
});
