import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { checkOpeningMove, readFrame } from "./smoke-frame.ts";
import { Parser, Lexer, Evaluator, data } from "@actions/expressions";

test("only main pushes and trusted same-repository PRs use Simwren workers", () => {
  const yaml = readFileSync(".github/workflows/ci.yml", "utf8");
  const source = yaml.match(/^ {4}runs-on: >-\s+\$\{\{([\s\S]*?)\}\}/m)?.[1];
  assert(source);
  const expression = new Parser(new Lexer(source).lex().tokens, ["github"], []).parse();
  const repo = "owner/simwren";
  function route(event_name: string, ref: string, head = "", author = "") {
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
    const context = JSON.parse(JSON.stringify({ github }), data.reviver);
    return new Evaluator(expression, context).evaluate().coerceString();
  }
  const main = "refs/heads/main",
    pr = "refs/pull/1/merge";
  assert.equal(route("push", main), "simwren-trusted");
  assert.equal(route("push", "refs/heads/dev"), "ubuntu-latest");
  assert.equal(route("pull_request", pr, repo, "owner"), "simwren-trusted");
  assert.equal(route("pull_request", pr, "other/fork", "guest"), "ubuntu-latest");
  assert.equal(route("pull_request", pr, repo, "dependabot[bot]"), "ubuntu-latest");
  assert.equal(route("workflow_dispatch", main), "ubuntu-latest");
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
  assert.match(job, /^ {6}- run: npm run test:smoke\n {8}timeout-minutes: 2$/m);
  assert.match(job, /npm ci[\s\S]*playwright-core install --only-shell chromium[\s\S]*npm run test:smoke/);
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
