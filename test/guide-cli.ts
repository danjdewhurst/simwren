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
import { npm } from "./guide-npm.ts";
import { counter } from "./guide-sdk.ts";
import type { Snippet } from "./guides.ts";

export function devExecutable(cwd: string) {
  const manifest = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8"));
  assert.equal(manifest.scripts.dev, "simwren dev");
  return join(cwd, "node_modules/.bin/simwren");
}

export function benchmarkFiles(cwd: string, pattern: string) {
  assert.match(pattern, /^docs\/benchmark\/[a-z]+\/\*\.test\.mjs$/);
  const files = globSync(pattern, { cwd });
  assert(files.length, pattern);
  return files;
}

export function starterCommand(line: string) {
  return /^npm run (?:--silent )?(?:check|playtest(?: -- --record match\.json)?|export)$/.test(line);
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

// Give each command block one owner. Keep all snippets available for cross-block checks.
export function commandGroup({ source, kind }: Snippet) {
  if (kind === "starter") return source.startsWith("docs/") ? "projects" : "starter";
  if (kind === "create") return "create";
  if (kind === "checkout") {
    if (source.startsWith("docs/benchmark/layout/")) return "layout";
    if (source.startsWith("docs/benchmark/reuse/")) return "reuse";
    return source.startsWith("examples/") ? "examples" : "checkout";
  }
  if (kind === "export") return "examples";
  return "sdk";
}

export type CommandGroup = ReturnType<typeof commandGroup>;

// Interpret the supported commands as argv. Never evaluate guide text in a shell.
export async function checkCommands(directory: string, blocks: Snippet[], group: CommandGroup) {
  if (group === "sdk") {
    const installed = JSON.parse(readFileSync(join(directory, "node_modules/simwren/package.json"), "utf8"));
    assert.equal(installed.name, "simwren");
    checkInstallGuides(blocks, installed.version);
    checkSave(directory, blocks);
  }
  const commands = blocks.filter(
    block =>
      block.language === "sh" &&
      !["upgrade", "recover", "manual", "privileged", "fragment"].includes(block.kind) &&
      commandGroup(block) === group,
  );
  assert(commands.length, group);
  const bin = join(directory, "node_modules/.bin/simwren");
  for (const { source, kind, code } of commands) {
    // Parse only. The command adapters below control what actually runs.
    execFileSync("sh", ["-n"], { input: code, timeout: 30_000 });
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
    const install = () =>
      npm(
        cwd,
        "install",
        "--no-save",
        resolve("node_modules/typescript"),
        resolve("node_modules/@types/node"),
      );
    if (kind === "checkout") {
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
    } else if (kind === "export") {
      assert.equal(code, "mkdir game\ntar -xf game.tar -C game\ncd game\nnode start.mjs");
      writeFileSync(join(cwd, "project.json"), JSON.stringify(puzzle));
      execFileSync(
        process.execPath,
        ["dist/examples/studio/export.js", join(cwd, "project.json"), join(cwd, "game.tar")],
        { timeout: 15000 },
      );
      mkdirSync(join(cwd, "game"));
      execFileSync("tar", ["-xf", "game.tar", "-C", "game"], { cwd, timeout: 15000 });
      await serve(join(cwd, "game"), ["start.mjs"]);
      continue;
    } else if (kind === "counter") {
      const projects = blocks.filter(block => block.kind === "project");
      assert.equal(projects.length, 1);
      assert(projects[0]);
      writeFileSync(join(cwd, "game.ts"), counter);
      writeFileSync(join(cwd, "simwren.ts"), projects[0].code);
      writeFileSync(join(cwd, "package.json"), JSON.stringify({ type: "module" }));
      symlinkSync(join(directory, "node_modules"), join(cwd, "node_modules"));
    } else if (kind === "starter") {
      run(bin, "create", "game", "--json");
      cwd = join(cwd, "game");
      if (!code.startsWith("npm install")) install();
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
    } else assert.equal(kind, "create");
    for (const raw of code.split("\n")) {
      const line = raw.trim();
      try {
        // CI has already installed, built and entered check. Never recurse into it.
        if (
          ["(", ")", "set -e", "umask 077", "npm ci", "npm run build", "trace_dir=$(mktemp -d)"].includes(
            line,
          ) ||
          (line === "npm run check" && cwd === join(root, "repo"))
        )
          continue;
        if (line === "npm install") {
          install();
          continue;
        }
        if (line === "mkdir -p .simwren/traces" || line === "(umask 077 && mkdir -p .simwren/traces)") {
          mkdirSync(join(cwd, ".simwren/traces"), { recursive: true });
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
        if (line === "npm run package:studio -- two-switch.json desktop linux") {
          const build = "dist/examples/studio/platform/build.js";
          assert.equal(
            JSON.parse(readFileSync(join(cwd, "package.json"), "utf8")).scripts["package:studio"],
            "npm run build && node " + build,
          );
          run(build, "two-switch.json", "desktop", "linux");
          assert(existsSync(join(cwd, "desktop/linux.tar.gz")));
          continue;
        }
        if (/^npm run (start|export):studio -- /.test(line)) {
          const args = line.split(" ").slice(4);
          if (line.includes("start:")) await serve(cwd, ["dist/examples/studio/serve.js", ...args]);
          else run("dist/examples/studio/export.js", ...args);
          continue;
        }
        if (/^npm run --silent balance -- [13] > /.test(line)) {
          const balance = line.match(/-- (\d) > (\.simwren\/traces\/\w+.json)$/);
          assert(balance?.[1] && balance[2]);
          writeFileSync(join(cwd, balance[2]), run("examples/balance/run.ts", balance[1]));
          continue;
        }
        if (line.startsWith("node --test docs/benchmark/")) {
          run(
            "--test",
            ...line
              .split(" ")
              .slice(2)
              .flatMap(pattern => benchmarkFiles(cwd, pattern)),
          );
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
        if (starterCommand(line)) {
          const output = npm(cwd, ...line.split(" ").slice(1));
          if (source.startsWith("docs/examples.md")) {
            const result = JSON.parse(output);
            assert.equal(result.ticks, 7);
            assert.equal(result.report.winner, 0);
          }
          continue;
        }
        const cli = line
          .replace('"$trace_dir/proof.json"', "proof.json")
          .replace('"$(mktemp -u)"', join(root, "trace.json"))
          .match(
            /^(npm run (?:--silent )?simwren --|npx simwren|\.\/node_modules\/\.bin\/simwren|node \.\.\/\.\.\/\.\.\/src\/cli\/bin.ts|npm run (?:--silent )?dev)(?: (.*))?$/,
          );
        assert(cli?.[1], "Unsupported guide command");
        const command = cli[1];
        let executable =
          command.startsWith("npm run") && command.includes("simwren")
            ? "examples/cli.ts"
            : command.startsWith("node ")
              ? command.slice(5)
              : command.startsWith("./")
                ? command
                : bin;
        if (command.endsWith("dev")) {
          assert([undefined, "-- --port 0 --json"].includes(cli[2]));
          executable = devExecutable(cwd);
        }
        const args = command.endsWith("dev")
          ? ["dev", "--port", "0", "--json"]
          : (cli[2] ?? "").split(" ").map(arg => arg.replace(/^'(.*)'$/, "$1"));
        assert(
          ["create", "check", "--help", "playtest", "replay", "inspect", "dev", "rooms", "fuzz"].includes(
            args[0] ?? "",
          ),
        );
        if (["dev", "rooms"].includes(args[0] ?? "")) await serve(cwd, [executable, ...args]);
        else {
          const output = run(executable, ...args);
          if (kind === "counter" && args[0] === "playtest") {
            const result = JSON.parse(output);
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
function checkSave(directory: string, blocks: Snippet[]) {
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
