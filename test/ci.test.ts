import { seconds, shards } from "./ci-shard.ts";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { existsSync, globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import test from "node:test";
import { checkOpeningMove, readFrame } from "./smoke-frame.ts";
import { Parser, Lexer, Evaluator, data } from "@actions/expressions";

test("every CI job runs on a fresh hosted worker", () => {
  const yaml = readFileSync(".github/workflows/ci.yml", "utf8");
  const routes = [...yaml.matchAll(/^ +runs-on: (.*)$/gm)].map(([, label]) => label);
  assert.deepEqual(routes, [
    "ubuntu-24.04-arm",
    "ubuntu-24.04-arm",
    "ubuntu-24.04",
    "ubuntu-24.04",
    "ubuntu-24.04",
  ]);
});

test("only newer runs for the same PR cancel earlier CI runs", () => {
  const yaml = readFileSync(".github/workflows/ci.yml", "utf8");
  const group = yaml.match(/^ {2}group: simwren-checks-\$\{\{(.+?)\}\}$/m)?.[1];
  const cancel = yaml.match(/^ {2}cancel-in-progress: \$\{\{(.+?)\}\}$/m)?.[1];
  assert(group && cancel);
  const expressions = [group, cancel].map(source =>
    new Parser(new Lexer(source).lex().tokens, ["github"], []).parse(),
  );
  function policy(event_name: string, ref: string, run_id: string, run_attempt = "1") {
    const context = JSON.parse(
      JSON.stringify({ github: { event_name, ref, run_id, run_attempt } }),
      data.reviver,
    );
    return expressions.map(expression => new Evaluator(expression, context).evaluate().coerceString());
  }
  const pr = "refs/pull/1/merge";
  assert.deepEqual(policy("pull_request", pr, "1"), [pr, "true"]);
  assert.deepEqual(policy("pull_request", pr, "2"), [pr, "true"]);
  assert.deepEqual(policy("pull_request", "refs/pull/2/merge", "3"), ["refs/pull/2/merge", "true"]);
  assert.deepEqual(policy("pull_request", pr, "1", "2"), ["1", "false"]);
  for (const event of ["push", "workflow_dispatch"]) {
    assert.deepEqual(policy(event, "refs/heads/main", "4"), ["4", "false"]);
    assert.deepEqual(policy(event, "refs/heads/main", "5"), ["5", "false"]);
  }
});

test("browser smoke runs on an isolated hosted worker without artifact uploads", () => {
  const yaml = readFileSync(".github/workflows/ci.yml", "utf8");
  const job = yaml.split("\n  browser:\n")[1]?.split(/\n {2}\w+:/)[0];
  assert(job);
  assert.match(job, /^ {4}runs-on: ubuntu-24\.04$/m);
  // The checkout step fetches a public URL and stores no credentials.
  assert.match(job, /^ {6}- \*checkout$/m);
  assert.doesNotMatch(yaml, /actions\/checkout|github\.token|secrets\./);
  assert.match(job, /^ {4}timeout-minutes: 5$/m);
  assert.match(job, /^ {6}- run: node test\/browser-smoke\.ts\n {8}timeout-minutes: 2$/m);
  assert.match(
    job,
    /node test\/ci-install\.ts @biomejs[\s\S]*playwright-core install --only-shell chromium &/,
  );
  assert.match(job, /browser=\$!\s+node build\.mjs --shard\s+wait "\$browser"/);
  assert.doesNotMatch(job, /upload-artifact|continue-on-error/);
});

test("the PostgreSQL job runs every database test and fails without a database", () => {
  const yaml = readFileSync(".github/workflows/ci.yml", "utf8");
  const job = yaml.split("\n  postgres:\n")[1]?.split(/\n {2}\w+:/)[0];
  assert(job);
  assert.match(job, /^ {6}POSTGRES_IMAGE: postgres:17\.\d+-alpine@sha256:[a-f0-9]{64}$/m);
  assert.match(job, /^ {10}SIMWREN_REQUIRE_POSTGRES: 1$/m);
  assert.match(job, /^ {10}SIMWREN_TEST_POSTGRES_URL: postgres:/m);
  assert.doesNotMatch(job, /continue-on-error/);
  const files = job.match(/^ {6}- run: node --test (.+)$/m)?.[1]?.split(" ") ?? [];
  const users = globSync("test/*.test.ts").filter(file =>
    /^import .* from "\.\/postgres-url\.ts";$/m.test(readFileSync(file, "utf8")),
  );
  assert.deepEqual(files.sort(), users.sort());
  assert(files.length > 0);
  for (const file of files) {
    const result = spawnSync(process.execPath, [file], {
      encoding: "utf8",
      env: {
        ...process.env,
        NODE_TEST_CONTEXT: undefined,
        SIMWREN_REQUIRE_POSTGRES: "1",
        SIMWREN_TEST_POSTGRES_URL: undefined,
      },
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Set SIMWREN_TEST_POSTGRES_URL/);
  }
});

test("smoke diagnostics reject stale commands and omit malformed frame contents", () => {
  const move = { step: 0, take: 2, match: "current" };
  const check = (overrides: object) => checkOpeningMove(JSON.stringify({ ...move, ...overrides }), "current");
  check({});
  assert.throws(() => check({ step: 1 }), /Player 1 must send Take 2 at step 0/);
  assert.throws(() => check({ match: undefined }), /missing or stale match ID/);
  assert.throws(() => check({ match: "old" }), /missing or stale match ID/);
  assert.throws(() => readFrame("private-data", "Player 2 snapshot"), {
    message: "Player 2 snapshot: invalid JSON",
  });
});

test("the CI matrix runs every test file once per Node version", () => {
  const yaml = readFileSync(".github/workflows/ci.yml", "utf8");
  const matrix = yaml.match(/^ +shard: (\[.*\])$/m);
  assert(matrix?.[1]);
  const jobs = shards();
  assert.deepEqual(
    JSON.parse(matrix[1]),
    jobs.map((_, index) => index + 1),
  );
  assert.match(yaml, /^ +node: \[24, 26\]$/m);
  assert.match(yaml, /node test\/ci-shard\.ts \$\{\{ matrix.shard \}\}/);
  assert.match(yaml, /^ {10}node build\.mjs --shard$/m);
  // The guide tests need the screenshots.
  assert.match(yaml, /^ {6}SCREENSHOTS: \$\{\{ matrix\.shard == 8 \}\}$/m);
  for (const name of ["guides", "guides-checkout"]) assert(jobs[7]?.includes(`test/${name}.test.ts`), name);
  assert(jobs.every(files => files.length > 0));
  // A renamed or deleted file must not leave a stale weight.
  for (const name of Object.keys(seconds)) assert(existsSync(`test/${name}.test.ts`), name);
  assert.deepEqual(
    jobs.flat().sort(),
    [
      ...globSync("test/*.test.ts"),
      ...["effort", "layout", "reuse"].flatMap(name => globSync(`docs/benchmark/${name}/*.test.mjs`)),
    ].sort(),
  );
});

test("a CI shard reports a failing test and rejects an empty selection", t => {
  const cwd = mkdtempSync(join(tmpdir(), "simwren-shard-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, "test"));
  writeFileSync(join(cwd, "test/fixture.test.ts"), 'throw Error("fixture failed");');
  const run = (index: string, memoryLimit?: string) =>
    spawnSync(process.execPath, [join(import.meta.dirname, "ci-shard.ts"), index], {
      cwd,
      encoding: "utf8",
      env: {
        ...process.env,
        NODE_TEST_CONTEXT: undefined,
        SIMWREN_TEST_CONCURRENCY: undefined,
        GOMEMLIMIT: memoryLimit,
      },
    });
  const failed = run("1");
  assert.equal(failed.status, 1);
  assert.match(failed.stdout + failed.stderr, /fixture failed/);
  assert.match(failed.stdout, /Rerun: node --test test\/fixture.test.ts/);
  assert.equal(run("0").status, 1);
  writeFileSync(
    join(cwd, "test/fixture.test.ts"),
    `
    import test from "node:test";
    test("pass", () => console.log("limit", process.env.GOMEMLIMIT));
    test.todo("unfinished", () => { throw Error("expected"); });
  `,
  );
  const result = run("1");
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /unfinished/);
  assert.doesNotMatch(result.stdout, /Rerun:/);
  assert.match(result.stdout, /limit 1GiB/);
  assert.match(run("1", "512MiB").stdout, /limit 512MiB/);
});

test("list and run the same subset without silently accepting an empty run", t => {
  const cwd = mkdtempSync(join(tmpdir(), "simwren-select-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, "test"));
  writeFileSync(join(cwd, "test/a.test.ts"), 'console.log("selected");');
  writeFileSync(join(cwd, "test/b.test.ts"), 'throw Error("unselected");');
  let concurrency = "1";
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [join(import.meta.dirname, "ci-shard.ts"), ...args], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, NODE_TEST_CONTEXT: undefined, SIMWREN_TEST_CONCURRENCY: concurrency },
    });
  const list = run("--list", "a.");
  assert.equal(list.status, 0, list.stderr);
  assert.deepEqual(JSON.parse(list.stdout), [{ file: "test/a.test.ts", shard: 1 }]);
  assert.deepEqual(JSON.parse(run("--list").stdout), [
    { file: "test/a.test.ts", shard: 1 },
    { file: "test/b.test.ts", shard: 2 },
  ]);
  assert.deepEqual(JSON.parse(run("--list", "missing").stdout), []);
  const match = run("--match", "a.");
  assert.equal(match.status, 0, match.stderr);
  assert.match(match.stdout, /selected/);
  assert.doesNotMatch(match.stdout, /unselected/);
  for (const args of [["--match"], ["--match", ""], ["--match", "missing"], ["1", "extra"]]) {
    const invalid = run(...args);
    assert.equal(invalid.status, 2);
    assert.match(invalid.stderr, /--list/);
  }
  writeFileSync(
    join(cwd, "test/a.test.ts"),
    'import test from "node:test"; test("bad", () => { throw Error("bad"); });',
  );
  // Guide tests always go to shard 8 but should start before cheap files in a focused run.
  writeFileSync(join(cwd, "test/guides.test.ts"), 'console.log("guide");');
  const both = run("--match", ".test.ts");
  assert.ok(both.stdout.startsWith("test/guides.test.ts\n"), both.stdout);
  assert.equal(both.status, 1);
  assert.match(both.stdout, /Rerun: node --test --test-concurrency=1 test\/a.test.ts test\/b.test.ts/);
  writeFileSync(join(cwd, "test/with spaces.test.ts"), 'throw Error("fixture");');
  const spaced = run("--match", "with spaces");
  assert.equal(spaced.status, 1);
  assert.ok(spaced.stdout.includes('Failed test files: ["test/with spaces.test.ts"]'));
  assert.doesNotMatch(spaced.stdout, /Rerun:/);
  concurrency = "0";
  const invalidLimit = run();
  assert.equal(invalidLimit.status, 2);
  assert.match(invalidLimit.stderr, /SIMWREN_TEST_CONCURRENCY/);
  assert.equal(invalidLimit.stdout, "");
});

test("one CI job installs with npm, checks all types and runs every static check", () => {
  const yaml = readFileSync(".github/workflows/ci.yml", "utf8");
  const job = yaml.split("\n  static:\n")[1]?.split(/\n {2}\w+:/)[0];
  const steps = job?.split("\n    steps:\n")[1]?.trim().split(/\n */);
  assert.deepEqual(steps, [
    "- *checkout",
    "- run: npm ci --prefer-offline --no-fund",
    "- run: |",
    "npm run build &",
    "build=$!",
    "npm run lint",
    "npm run format:check",
    "npm run --silent playtest",
    "node docs/benchmark/effort/analyze.mjs",
    "node docs/benchmark/layout/analyze.mjs",
    "node docs/benchmark/reuse/analyze.mjs",
    'wait "$build"',
  ]);
});

test("fresh runners install the exact locked packages for their platform", {
  skip: process.platform !== "linux",
}, async t => {
  const cwd = mkdtempSync(join(tmpdir(), "simwren-ci-install-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, "package"));
  writeFileSync(join(cwd, "package/tool.js"), "#!/usr/bin/env node\nconsole.log('tool ran');");
  assert.equal(spawnSync("tar", ["-czf", "tool.tgz", "package"], { cwd }).status, 0);
  const archive = readFileSync(join(cwd, "tool.tgz"));
  const integrity = `sha512-${createHash("sha512").update(archive).digest("base64")}`;
  const requests: string[] = [];
  const registry = createServer((request, response) => {
    requests.push(request.url ?? "");
    response.end(archive);
  }).listen(0, "127.0.0.1");
  t.after(() => registry.close());
  await once(registry, "listening");
  const url = `http://127.0.0.1:${(registry.address() as AddressInfo).port}`;
  async function install(packages: object) {
    rmSync(join(cwd, "node_modules"), { recursive: true, force: true });
    rmSync(join(cwd, "node_modules.partial"), { recursive: true, force: true });
    writeFileSync(join(cwd, "package-lock.json"), JSON.stringify({ packages: { "": {}, ...packages } }));
    const script = join(import.meta.dirname, "ci-install.ts");
    const child = spawn(process.execPath, [script, "@lint"], { cwd });
    let stderr = "";
    child.stderr.on("data", chunk => {
      stderr += chunk;
    });
    const [code] = await once(child, "close");
    return { code, stderr };
  }
  const tool = (path: string, extra = {}) => ({ resolved: `${url}/${path}`, integrity, ...extra });
  const bin = { tool: "tool.js" };
  const result = await install({
    "node_modules/tool": tool("tool", { bin }),
    "node_modules/@scope/tool": tool("scoped", { bin: { scoped: "tool.js" }, os: ["linux"] }),
    "node_modules/tool/node_modules/@scope/nested": tool("nested", { bin }),
    "node_modules/@lint/lint": tool("omitted"),
    "node_modules/windows": tool("windows", { os: ["win32"] }),
    "node_modules/musl": tool("musl", { libc: ["musl"] }),
    "node_modules/other-cpu": tool("cpu", { cpu: ["none"] }),
  });
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(requests.sort(), ["/nested", "/scoped", "/tool"]);
  for (const path of [".bin/tool", ".bin/scoped", "tool/node_modules/.bin/tool"])
    assert.equal(execFileSync(join(cwd, "node_modules", path), { encoding: "utf8" }), "tool ran\n");

  const changed = await install({ "node_modules/tool": tool("tool", { integrity: "sha512-other" }) });
  assert.equal(changed.code, 1);
  assert.match(changed.stderr, /Cannot install .*\/tool\.[\s\S]*the integrity is sha512-/);
  assert(!existsSync(join(cwd, "node_modules")));
});
