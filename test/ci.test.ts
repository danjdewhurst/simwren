import { groups, shards } from "./ci-shard.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { existsSync, globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import test from "node:test";
import { checkOpeningMove, readFrame } from "./smoke-frame.ts";
import { Parser, Lexer, Evaluator, data } from "@actions/expressions";

test("only main pushes and trusted same-repository PRs use Simwren workers", () => {
  const yaml = readFileSync(".github/workflows/ci.yml", "utf8");
  const source = yaml.match(/^ {4}runs-on: >-\s+\$\{\{([\s\S]*?)\}\}/m)?.[1];
  assert(source);
  const expression = new Parser(new Lexer(source).lex().tokens, ["github", "matrix"], []).parse();
  const repo = "owner/simwren";
  function route(event_name: string, ref: string, head = "", author = "", shard = 1) {
    const github = {
      event_name,
      ref,
      repository: repo,
      event:
        event_name === "pull_request"
          ? {
              pull_request: { head: { repo: { full_name: head } }, user: { login: author } },
            }
          : {},
    };
    const context = JSON.parse(JSON.stringify({ github, matrix: { shard } }), data.reviver);
    return new Evaluator(expression, context).evaluate().coerceString();
  }
  const main = "refs/heads/main",
    pr = "refs/pull/1/merge";
  assert.equal(route("push", main), "simwren-trusted");
  assert.equal(route("push", main, "", "", 2), "ubuntu-24.04-arm");
  assert.equal(route("pull_request", pr, repo, "owner", 2), "ubuntu-24.04-arm");
  assert.equal(route("push", "refs/heads/dev"), "ubuntu-24.04-arm");
  assert.equal(route("pull_request", pr, repo, "owner"), "simwren-trusted");
  assert.equal(route("pull_request", pr, "other/fork", "guest"), "ubuntu-24.04-arm");
  assert.equal(route("pull_request", pr, repo, "dependabot[bot]"), "ubuntu-24.04-arm");
  assert.equal(route("workflow_dispatch", main), "ubuntu-24.04-arm");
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
  assert.match(job, /persist-credentials: false/);
  assert.match(job, /^ {4}timeout-minutes: 5$/m);
  assert.match(job, /^ {6}- run: node test\/browser-smoke\.ts\n {8}timeout-minutes: 2$/m);
  assert.match(job, /bash test\/ci-install\.sh[\s\S]*playwright-core install --only-shell chromium &/);
  assert.match(job, /browser=\$!\s+node build\.mjs --shard\s+wait "\$browser"/);
  assert.doesNotMatch(job, /upload-artifact|continue-on-error/);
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
  assert.match(yaml, /node build\.mjs .*matrix\.shard != 1 && '--shard' \|\| ''/);
  const checks = yaml.match(/^ {6}- if: matrix\.shard == (\d+)\n {8}run: \|\n((?: {10}.+\n)+)/m);
  assert(checks?.[2]);
  assert(jobs[Number(checks[1]) - 1]);
  assert.deepEqual(checks[2].trim().split(/\n +/), [
    "npm run lint",
    "npm run format:check",
    "npm run --silent playtest",
    "node docs/benchmark/effort/analyze.mjs",
    "node docs/benchmark/layout/analyze.mjs",
    "node docs/benchmark/reuse/analyze.mjs",
  ]);
  assert(jobs.every(files => files.length > 0));
  // A renamed or deleted file must not leave a stale scheduling hint.
  for (const name of groups.flat()) assert(existsSync(`test/${name}.test.ts`), name);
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
  const run = (index: string) =>
    spawnSync(process.execPath, [join(import.meta.dirname, "ci-shard.ts"), index], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, NODE_TEST_CONTEXT: undefined },
    });
  const failed = run("1");
  assert.equal(failed.status, 1);
  assert.match(failed.stdout + failed.stderr, /fixture failed/);
  assert.equal(run("0").status, 1);
  writeFileSync(
    join(cwd, "test/fixture.test.ts"),
    `
    import test from "node:test";
    test("pass", () => {});
    test.todo("unfinished", () => { throw Error("expected"); });
  `,
  );
  const result = run("1");
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /unfinished/);
});

test("only hosted non-lint shards use the reduced install", () => {
  const yaml = readFileSync(".github/workflows/ci.yml", "utf8");
  assert.match(
    yaml,
    /if \[\[ "\$\{\{ runner\.environment \}\}" == github-hosted && "\$\{\{ matrix\.shard \}\}" != 5 \]\]; then\s+bash test\/ci-install.sh\s+else\s+npm ci /,
  );
  const flags = yaml.match(/npm ci --prefer-offline --no-fund \$\{\{ (.+?) \}\}$/m)?.[1];
  assert(flags);
  const expression = new Parser(new Lexer(flags).lex().tokens, ["matrix"], []).parse();
  function auditFlag(shard: number) {
    const context = JSON.parse(JSON.stringify({ matrix: { shard } }), data.reviver);
    return new Evaluator(expression, context).evaluate().coerceString();
  }
  assert.equal(auditFlag(1), "--no-audit");
  assert.equal(auditFlag(5), "");
});

test("fresh workers omit only Biome and preserve the checkout manifests", {
  skip: process.platform !== "linux",
}, t => {
  const cwd = mkdtempSync(join(tmpdir(), "simwren-ci-install-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const manifest = readFileSync("package.json", "utf8");
  const lock = readFileSync("package-lock.json", "utf8");
  writeFileSync(join(cwd, "package.json"), manifest);
  writeFileSync(join(cwd, "package-lock.json"), lock);
  const stub = `npm() {
    test "$1" = ci
    mkdir node_modules
    cp package*.json node_modules/
  }
  source "$1"`;
  const result = spawnSync("bash", ["-c", stub, "bash", join(import.meta.dirname, "ci-install.sh")], {
    cwd,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  const expected = JSON.parse(manifest);
  delete expected.devDependencies["@biomejs/biome"];
  assert.deepEqual(JSON.parse(readFileSync(join(cwd, "node_modules/package.json"), "utf8")), expected);
  assert.equal(readFileSync(join(cwd, "node_modules/package-lock.json"), "utf8"), lock);
  assert.equal(readFileSync(join(cwd, "package.json"), "utf8"), manifest);
  assert.equal(readFileSync(join(cwd, "package-lock.json"), "utf8"), lock);
});
