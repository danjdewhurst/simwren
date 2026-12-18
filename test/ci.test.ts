import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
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
