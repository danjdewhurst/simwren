import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
  copyFileSync,
  existsSync,
  globSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { puzzle } from "../examples/studio/two-switch.ts";
import { counter } from "./guide-sdk.ts";
import type { Snippet } from "./guides.ts";
import { commandHere } from "./cli-process.ts";
import { emitOnly, linkStarter, skipLibraries, skipTypeChecks } from "./starter-fixture.ts";

// CI has already installed, built and entered check. Never recurse into it.
const setup = ["(", ")", "set -e", "umask 077", "npm ci", "npm run build", "trace_dir=$(mktemp -d)"];

// The commands behind the npm scripts of a new project.
const scripts: Record<string, string> = {
  check: "simwren check --json",
  dev: "simwren dev",
  playtest: "simwren playtest --json",
};

export function checkScripts(cwd: string) {
  const manifest = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8"));
  for (const [name, script] of Object.entries(scripts)) assert.equal(manifest.scripts[name], script);
}

/** List the commands of a block. Write equal commands in one form, so that each needs only one run. */
export function steps({ kind, code }: Pick<Snippet, "kind" | "code">) {
  let project = kind === "starter" || kind === "create";
  const lines: string[] = [];
  for (const raw of code.split("\n")) {
    let line = raw.trim().replaceAll(/ --json\b| --port 0\b/g, "");
    if (setup.includes(line) || (!project && line === "npm run check")) continue;
    if (line.startsWith("cd ../")) project = !line.startsWith("cd ../../");
    // Every project command uses the same installed executable.
    line = line.replace(/^(npx |\.\/node_modules\/\.bin\/)simwren\b/, "simwren");
    if (project) {
      line = line
        .replace(
          /^npm run (?:--silent )?(check|dev|playtest)(?: --(?= |$))?(?= |$)/,
          (_, name) => scripts[name] ?? "",
        )
        .replace(/ --json\b/, "")
        .replace('"$trace_dir/proof.json"', "match.json");
      if (kind === "create") line = line.replace(/^(simwren create|cd) [a-z-]+/, "$1 game");
    } else line = line.replace(/^npm run (?:--silent )?simwren -- /, "node examples/cli.ts ");
    lines.push(line);
  }
  if (kind === "starter")
    return ["simwren create game", "cd game", "npm install", ...lines.filter(line => line !== "npm install")];
  if (kind === "export") return ["npm run export:studio -- project.json game.tar", ...lines];
  return lines;
}

/** Leave out a block when another block runs all its steps in the same order. */
export function plan<Block extends Pick<Snippet, "kind" | "code">>(blocks: Block[]) {
  const all = blocks.map(block => ({ ...block, steps: steps(block) }));
  const covers = (whole: string[], part: string[]) => {
    let next = 0;
    for (const step of whole) if (step === part[next]) next++;
    return next === part.length;
  };
  return all.filter(
    (block, i) =>
      !all.some(
        (other, j) =>
          i !== j && covers(other.steps, block.steps) && (other.steps.length > block.steps.length || j < i),
      ),
  );
}

export function benchmarkFiles(cwd: string, pattern: string) {
  assert.match(pattern, /^docs\/benchmark\/[a-z]+\/\*\.test\.mjs$/);
  const files = globSync(pattern, { cwd });
  assert(files.length, pattern);
  return files;
}

export function copyMedia(root: string, cwd: string, line: string) {
  const match =
    /^cp examples\/(assets|audio)\/assets\.json examples\/\1\/client\.ts examples\/\1\/index\.html \.\.\/([a-z-]+)\/$/.exec(
      line,
    );
  assert(match?.[1] && match[2], line);
  const dest = resolve(cwd, "..", match[2]);
  assert.equal(realpathSync(dest), join(realpathSync(root), match[2]));
  for (const name of ["assets.json", "client.ts", "index.html"]) {
    const file = join(cwd, "examples", match[1], name);
    assert.equal(realpathSync(file), resolve("examples", match[1], name));
    const target = join(dest, name);
    assert(!lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink());
    copyFileSync(file, target);
  }
}

/** Run a checkout command in this process. The CLI tests launch each command. */
async function checkoutCommand(cwd: string, args: string[]) {
  const home = process.cwd();
  process.chdir(cwd);
  try {
    return await commandHere(args);
  } finally {
    process.chdir(home);
  }
}

async function serve(cwd: string, args: string[], capture = false) {
  const child = spawn(process.execPath, args, {
    cwd,
    env: {
      ...process.env,
      SIMWREN_STUDIO_MEMBERS: undefined,
      SIMWREN_PROFILE: undefined,
      PORT: "0",
      SIMWREN_CAPTURE: capture ? "1" : "0",
    },
    stdio: ["ignore", "pipe", "inherit"],
    timeout: 30000,
  });
  const closed = once(child, "close");
  try {
    for await (const line of createInterface({ input: child.stdout })) {
      const port = Number(line.match(/ready on port (\d+)/)?.[1] ?? JSON.parse(line).port);
      assert(port > 0);
      const page = await fetch("http://127.0.0.1:" + port + "/", {
        redirect: "error",
        signal: AbortSignal.timeout(5000),
      });
      assert.equal(page.status, 200);
      assert.match(await page.text(), /<html/i);
      return;
    }
    assert.fail("Host exited before readiness");
  } finally {
    child.kill();
    await closed;
  }
}

// The offline fixture substitutes the local archive only for its exact registry version.
export function checkInstallGuides(blocks: Snippet[], version: string) {
  const installs = blocks.filter(block => block.kind === "install");
  for (const file of ["docs/reference.md", "docs/studio-mcp.md"]) {
    assert(
      installs.some(block => block.source.startsWith(file + " block ")),
      file,
    );
  }
  for (const { code, source } of installs) {
    assert.equal(code, `npm install --save-exact simwren@${version}`, source);
  }
}

// A block with commands that this runner does not start.
const inert = ["upgrade", "recover", "manual", "privileged", "fragment"];

// These commands play a long match. test/lantern-yard.test.ts runs the same match and replay through the CLI.
const lantern = [
  "node examples/cli.ts playtest --game lantern-yard --record match.json",
  "node examples/cli.ts replay match.json",
  "node examples/cli.ts inspect match.json --tick 22",
].join("\n");

/**
 * Run the commands for a checkout, or all other commands, so that two test files share the work.
 * Interpret the supported commands as argv. Never evaluate guide text in a shell.
 */
export async function checkCommands(directory: string, blocks: Snippet[], checkout: boolean) {
  const commands = blocks.filter(
    ({ language, kind }) =>
      language === "sh" && !inert.includes(kind) && ["checkout", "export"].includes(kind) === checkout,
  );
  assert(commands.length);
  // Parse only. The command adapters below control what actually runs.
  for (const { code } of commands) execFileSync("sh", ["-n"], { input: code, timeout: 30_000 });
  for (const { source, kind, code, steps } of plan(commands)) {
    if (steps.join("\n") === lantern) continue;
    const root = mkdtempSync(join(directory, "guide-"));
    let cwd = join(root, "repo");
    mkdirSync(cwd);
    const run = (...args: string[]) =>
      execFileSync(process.execPath, args, {
        cwd,
        encoding: "utf8",
        timeout: 30000,
        env: { ...process.env, NODE_TEST_CONTEXT: undefined },
      });
    if (kind === "checkout" || kind === "export") {
      for (const file of [
        "src",
        "examples",
        "dist",
        "docs",
        "test",
        "deploy",
        "LICENSE",
        "package.json",
        "node_modules",
      ])
        symlinkSync(resolve(file), join(cwd, file));
      writeFileSync(join(cwd, "project.json"), JSON.stringify(puzzle));
    } else if (kind === "counter") {
      const projects = blocks.filter(block => block.kind === "project");
      assert.equal(projects.length, 1);
      assert(projects[0]);
      writeFileSync(join(cwd, "game.ts"), counter);
      writeFileSync(join(cwd, "simwren.ts"), projects[0].code);
      writeFileSync(join(cwd, "package.json"), JSON.stringify({ type: "module" }));
      symlinkSync(join(directory, "node_modules"), join(cwd, "node_modules"));
    } else if (kind === "install") {
      run("--input-type=module", "-e", 'import "simwren/inventory"; import "simwren/rpg";');
      continue;
    } else if (kind === "mcp") {
      assert.equal(code, "./node_modules/.bin/simwren-studio-mcp /path/to/project.json");
      writeFileSync(join(cwd, "project.json"), JSON.stringify(puzzle));
      const ping = execFileSync(join(directory, "node_modules/.bin/simwren-studio-mcp"), ["project.json"], {
        cwd,
        encoding: "utf8",
        timeout: 30_000,
        input: '{"jsonrpc":"2.0","method":"ping","id":1}\n',
      });
      assert.deepEqual(JSON.parse(ping).result, {});
      continue;
    } else assert(["starter", "create"].includes(kind), kind);
    for (const line of steps) {
      try {
        if (line === "npm install") {
          checkScripts(cwd);
          linkStarter(cwd);
          skipLibraries(cwd);
          continue;
        }
        if (line === "mkdir -p .simwren/traces" || line === "(umask 077 && mkdir -p .simwren/traces)") {
          mkdirSync(join(cwd, ".simwren/traces"), { recursive: true });
          continue;
        }
        if (line === "mkdir game") {
          mkdirSync(join(cwd, "game"));
          continue;
        }
        if (line === "tar -xf game.tar -C game") {
          execFileSync("tar", ["-xf", "game.tar", "-C", "game"], { cwd, timeout: 15000 });
          continue;
        }
        if (line === "node start.mjs") {
          await serve(cwd, ["start.mjs"]);
          continue;
        }
        if (line.startsWith("cd ")) {
          cwd = resolve(cwd, line.slice(3));
          assert(cwd.startsWith(root + "/"));
          continue;
        }
        if (line.startsWith("cp examples/")) {
          copyMedia(root, cwd, line);
          continue;
        }
        const scene = line.match(
          /^node --input-type=module -e 'import \{ (puzzle|momentum) \} from "(\.\/examples\/studio\/[\w-]+\.ts)"; console\.log\(JSON\.stringify\(\1\)\)' > ([\w-]+\.json)$/,
        );
        if (scene) {
          writeFileSync(
            join(cwd, scene[3] ?? ""),
            run("--input-type=module", "-e", line.split("'")[1] ?? ""),
          );
          continue;
        }
        if (
          line === "npm start" ||
          line === "SIMWREN_CAPTURE=1 npm start" ||
          line === "npm run start:tide-call"
        ) {
          await serve(
            cwd,
            ["dist/examples/" + (line.includes("tide-call") ? "tide-call" : "seed-dash") + "/serve.js"],
            line.startsWith("SIMWREN_CAPTURE"),
          );
          continue;
        }
        if (/^npm run (start|export):studio -- /.test(line)) {
          const args = line.split(" ").slice(4);
          if (line.includes("start:")) await serve(cwd, ["dist/examples/studio/serve.js", ...args]);
          else run("dist/examples/studio/export.js", ...args);
          continue;
        }
        const balance = line.match(/^npm run --silent balance -- (\d) > (\.simwren\/traces\/\w+\.json)$/);
        if (balance?.[1] && balance[2]) {
          // The balance test compares the reports of one and several workers.
          if (balance[1] === "1") writeFileSync(join(cwd, balance[2]), run("examples/balance/run.ts", "1"));
          else assert.equal(balance[1], "3");
          continue;
        }
        if (line.startsWith("node --test docs/benchmark/")) {
          // CI also runs these files as separate tests.
          for (const pattern of line.split(" ").slice(2)) benchmarkFiles(cwd, pattern);
          continue;
        }
        if (
          /^node (examples\/(shared-world\/run|studio\/check-routes|assets\/media|audio\/media)\.ts|docs\/benchmark\/(reuse|layout)\/analyze\.mjs)\b/.test(
            line,
          )
        ) {
          run(...line.split(" ").slice(1));
          continue;
        }
        if (line === "npm run export") {
          const manifest = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8"));
          assert.equal(manifest.scripts.export, "node export.mjs");
          // The template test checks the types of each export.
          emitOnly(cwd);
          run("export.mjs");
          continue;
        }
        const cli = line.match(/^(simwren|node (?:examples\/cli|\.\.\/\.\.\/\.\.\/src\/cli\/bin)\.ts) (.+)$/);
        assert(cli?.[1] && cli[2], "Unsupported guide command");
        // A project runs its own command. Only the first create needs the command beside the new directory.
        const bin = "node_modules/.bin/simwren";
        const local = join(existsSync(join(cwd, bin)) ? cwd : directory, bin);
        const executable = cli[1] === "simwren" ? local : cli[1].slice("node ".length);
        const args = cli[2]
          .replace("$(mktemp -u)", "$new")
          .split(" ")
          .map(arg => (arg === '"$new"' ? join(root, "trace.json") : arg.replace(/^'(.*)'$/, "$1")));
        const [command = ""] = args;
        assert(
          ["create", "check", "--help", "playtest", "replay", "inspect", "dev", "rooms", "fuzz"].includes(
            command,
          ),
        );
        if (["dev", "rooms"].includes(command)) {
          // The check command of the agent guide covers the starter, and the media test both media examples.
          if (executable === local) skipTypeChecks(cwd);
          await serve(cwd, [executable, ...args, "--port", "0", "--json"]);
        } else {
          const result =
            executable === "examples/cli.ts"
              ? await checkoutCommand(cwd, args)
              : JSON.parse(run(executable, ...args, "--json"));
          assert.equal(result.ok, true);
          if (kind === "counter" && command === "playtest") {
            assert.equal(result.gameId, "counter");
            assert.equal(result.report.score, 10);
          }
        }
      } catch (cause) {
        throw new Error(source + ": " + line, { cause });
      }
    }
  }
}

// Keep the shell recipe fixed. Run the documented JS as a separate module from a file.
export function checkSave(directory: string, blocks: Snippet[]) {
  const pair = blocks.filter(block => block.kind === "upgrade" || block.kind === "recover");
  const [upgrade, recovery] = pair;
  assert(upgrade && recovery && pair.length === 2);
  const setup = `set -eu
umask 077
work=$(mktemp -d)
mkdir -p "$work/saves/tally"
id=$(node -p 'require("./test/fixtures/save-v1.json").profile')
file="$work/saves/tally/$id.json"
cp test/fixtures/save-v1.json "$file"
cp -p "$file" "$work/original.json"
cmp "$file" "$work/original.json"`;
  const prefix = setup + `\n\nnode --input-type=module - "$work/saves" "$id" <<'JS'\n`;
  assert(upgrade.code.startsWith(prefix) && upgrade.code.endsWith("\nJS"));
  const script = upgrade.code.slice(prefix.length, -3);
  const restore = `backup=$(mktemp "$work/before-recovery.XXXXXX")
cp "$file" "$backup"
cmp "$file" "$backup"
tmp=$(mktemp "$file.XXXXXX")
cp "$work/original.json" "$tmp"
cmp "$work/original.json" "$tmp"
mv "$tmp" "$file"
cmp "$work/original.json" "$file"`;
  assert.equal(recovery.code, restore);
  const cwd = mkdtempSync(join(directory, "save-"));
  mkdirSync(join(cwd, "test/fixtures"), { recursive: true });
  for (const file of ["test/fixtures/save-v1.json", "test/save-game.ts"]) copyFileSync(file, join(cwd, file));
  writeFileSync(join(cwd, "convert.mjs"), script);
  const output = execFileSync(
    "sh",
    [
      "-c",
      `${setup}
node convert.mjs "$work/saves" "$id"
cp "$file" "$work/upgraded"
${restore}
first="$backup"
${restore}
cmp "$work/upgraded" "$first"
cmp "$file" "$work/original.json"`,
    ],
    { cwd, encoding: "utf8", timeout: 15000, env: { ...process.env, TMPDIR: cwd } },
  );
  assert.equal(output, "upgraded\nunchanged\n");
}
