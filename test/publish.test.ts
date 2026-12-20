import { Parser, Lexer, Evaluator, data } from "@actions/expressions";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { shouldPublish } from "./publish.ts";

const target = { version: "0.2.10", sha: "abc", integrity: "sha512-archive" };
const registry = (latest: string, versions = {}) => ({
  "dist-tags": { latest, next: "0.2.0-rc.1" },
  versions,
});

test("only a newer stable version can advance latest", () => {
  assert(shouldPublish(target, registry("0.2.9")));
  assert(shouldPublish(target, registry("0.1.999")));
  for (const latest of ["0.2.10", "0.3.0", "1.0.0", "next", ""]) {
    assert.throws(() => shouldPublish(target, registry(latest)));
  }
  for (const version of ["0.3.0-rc.1", "0.03.0", "1.0", "latest"]) {
    assert.throws(() => shouldPublish({ ...target, version }, registry("0.2.0")));
  }
});

test("a retry verifies the same commit, archive and latest tag without another publish", () => {
  const existing = { gitHead: target.sha, dist: { integrity: target.integrity } };
  const versions = { [target.version]: existing };
  const current = registry(target.version, versions);
  assert.equal(shouldPublish(target, current), false);
  assert.throws(() => shouldPublish({ ...target, sha: "def" }, current), /commit/);
  assert.throws(() => shouldPublish({ ...target, integrity: "other" }, current), /archive/);
  assert.throws(() => shouldPublish(target, registry("0.2.9", versions)), /not latest/);
});

test("the release manifest and marked installation guides track the package version", () => {
  const read = (path: string) => readFileSync(path, "utf8");
  const { version } = JSON.parse(read("package.json"));
  assert.deepEqual(JSON.parse(read(".release-please-manifest.json")), { ".": version });
  const config = JSON.parse(read("release-please-config.json")).packages["."];
  assert.equal(config["bump-minor-pre-major"], true);
  assert.equal(config["bump-patch-for-minor-pre-major"], true);
  assert.deepEqual(config["extra-files"], ["docs/reference.md", "docs/studio-mcp.md"]);
  for (const file of config["extra-files"]) {
    const block = read(file).match(
      /<!-- x-release-please-start-version -->([\s\S]*?)<!-- x-release-please-end -->/,
    );
    assert(block?.[1]?.includes(`npm install --save-exact simwren@${version}`), file);
  }
});

test("only successful main push CI on the current commit or explicit main recovery starts release", () => {
  const workflow = readFileSync(".github/workflows/release.yml", "utf8");
  const source = workflow.match(/release:\n {4}if: >-\n([\s\S]*?)\n {4}runs-on:/)?.[1];
  assert(source);
  const expression = new Parser(new Lexer(source).lex().tokens, ["github"], []).parse();
  const repository = "danjdewhurst/simwren";
  const run = {
    event: "push",
    head_repository: { full_name: repository },
    head_sha: "abc",
    conclusion: "success",
  };
  function eligible(changes = {}, overrides = {}) {
    const github = {
      repository,
      ref: "refs/heads/main",
      sha: "abc",
      event_name: "workflow_run",
      event: { workflow_run: { ...run, ...changes } },
      ...overrides,
    };
    const context = JSON.parse(JSON.stringify({ github }), data.reviver);
    return new Evaluator(expression, context).evaluate().coerceString();
  }
  assert.equal(eligible(), "true");
  for (const changes of [
    { event: "pull_request" },
    { event: "workflow_dispatch" },
    { head_repository: { full_name: "fork/simwren" } },
    { head_sha: "older" },
    { conclusion: "failure" },
  ]) {
    assert.equal(eligible(changes), "false");
  }
  assert.equal(eligible({}, { repository: "fork/simwren" }), "false");
  assert.equal(eligible({}, { event_name: "workflow_dispatch" }), "true");
  assert.equal(eligible({}, { event_name: "workflow_dispatch", ref: "refs/heads/other" }), "false");
});
