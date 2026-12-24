import { Parser, Lexer, Evaluator, data } from "@actions/expressions";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { shouldPublish, testedIntegrity } from "./publish.ts";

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

test("a retry cannot accept a changed prerelease tag", () => {
  const existing = { gitHead: target.sha, dist: { integrity: target.integrity } };
  const result = registry(target.version, { [target.version]: existing });
  result["dist-tags"].next = "0.3.0-rc.1";
  assert.throws(() => shouldPublish(target, result), /Unexpected npm tags/);
});

test("the release script requires the approved merge, main CI, latest release and tag on the workflow SHA", t => {
  const dir = mkdtempSync(join(tmpdir(), "release-gh-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const sha = "a".repeat(40);
  const pr = {
    number: 12,
    merged_at: "2026-12-20",
    merge_commit_sha: sha,
    base: { ref: "main" },
    user: { login: "github-actions[bot]" },
    head: { repo: { full_name: "owner/repo" }, ref: "release-please--branches--main" },
    labels: [{ name: "autorelease: pending" }],
  };
  writeFileSync(
    join(dir, "gh"),
    `#!/bin/bash
case "$2" in
  */commits/main) echo "$MAIN";;
  */commits/"$GITHUB_SHA"/pulls) echo "$MERGE";;
  */ci.yml/runs\\?branch=main\\&event=push\\&head_sha="$GITHUB_SHA"\\&status=success) echo "$CI_SHA";;
  */releases/latest) echo "$LATEST";;
  */commits/refs/tags/"$TAG") echo "$TAG_SHA";;
  *) exit 2;;
esac
`,
    { mode: 0o755 },
  );
  function run(changes = {}, mode = "verify") {
    return spawnSync("bash", ["test/release-target.sh", mode], {
      env: {
        ...process.env,
        PATH: dir + ":" + process.env.PATH,
        GITHUB_REPOSITORY: "owner/repo",
        GITHUB_SHA: sha,
        GITHUB_OUTPUT: join(dir, "output"),
        GITHUB_EVENT_NAME: "workflow_dispatch",
        MAIN: sha,
        MERGE: JSON.stringify([pr]),
        CI_SHA: sha,
        LATEST: "v0.2.10",
        TAG: "v0.2.10",
        TAG_SHA: sha,
        ...changes,
      },
    }).status;
  }
  assert.equal(run(), 0);
  // One accepted record would leave exactly one match, so one run covers every wrong pull request.
  const wrong = [
    { merged_at: null },
    { merge_commit_sha: "wrong" },
    { base: { ref: "dev" } },
    { user: { login: "other" } },
    { head: { ...pr.head, ref: "other" } },
    { head: { ...pr.head, repo: { full_name: "fork/repo" } } },
    { labels: [] },
  ].map(change => ({ ...pr, ...change }));
  assert.notEqual(run({ MERGE: JSON.stringify(wrong) }), 0);
  assert.equal(run({ MERGE: JSON.stringify([{ ...pr, labels: [{ name: "autorelease: tagged" }] }]) }), 0);
  for (const change of [
    { MAIN: "newer" },
    { MERGE: "[]" },
    { CI_SHA: "" },
    { CI_SHA: "other" },
    { LATEST: "v0.3.0" },
    { TAG_SHA: "other" },
    { TAG: "v0.2.10-rc.1" },
  ]) {
    assert.notEqual(run(change), 0, JSON.stringify(change));
  }
  assert.notEqual(run({ MERGE: "[]" }, "prepare"), 0);
  assert.equal(run({ MERGE: "[]", GITHUB_EVENT_NAME: "workflow_run" }, "prepare"), 0);
  assert.equal(readFileSync(join(dir, "output"), "utf8"), "release=false\n");
});

test("only the tested archive can reach npm", t => {
  const dir = mkdtempSync(join(tmpdir(), "release-integrity-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "simwren.tgz");
  const digest = "sha512-" + createHash("sha512").update("tested").digest("base64");
  writeFileSync(join(dir, "integrity"), digest + "\n");
  writeFileSync(file, "tested");
  assert.equal(testedIntegrity(file), digest);
  writeFileSync(file, "changed");
  assert.throws(() => testedIntegrity(file), /Archive differs/);
});
