import { Parser, Lexer, Evaluator, data } from "@actions/expressions";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  */issues\\?state=closed\\&labels=autorelease%3A%20pending) echo "$PENDING";;
  *) exit 2;;
esac
`,
    { mode: 0o755 },
  );
  function target(changes: object, mode: string) {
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
        PENDING: "[]",
        ...changes,
      },
      encoding: "utf8",
    });
  }
  const run = (changes = {}, mode = "verify") => target(changes, mode).status;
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
  const later = { MERGE: "[]", GITHUB_EVENT_NAME: "workflow_run" };
  // Release Please opens no release PR while a merged one still has the pending label.
  const untagged = JSON.stringify([{ number: 34, pull_request: { merged_at: "2026-12-20" } }]);
  const blocked = target({ ...later, PENDING: untagged }, "prepare");
  assert.notEqual(blocked.status, 0);
  assert.match(blocked.stderr, /release PR #34 .*Recover an untagged release merge.*docs\/release\.md/);
  assert.match(readFileSync("docs/release.md", "utf8"), /^### Recover an untagged release merge$/m);
  const unmerged = JSON.stringify([{ number: 34, pull_request: { merged_at: null } }]);
  assert.equal(run({ ...later, PENDING: unmerged }, "prepare"), 0);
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

test("a failed registry read after the upload does not fail the publication", t => {
  const dir = mkdtempSync(join(tmpdir(), "release-poll-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { version } = JSON.parse(readFileSync("package.json", "utf8"));
  const sha = "a".repeat(40);
  mkdirSync(join(dir, "package"));
  writeFileSync(
    join(dir, "package/package.json"),
    JSON.stringify({ name: "simwren", version, gitHead: sha }),
  );
  const file = join(dir, "simwren.tgz");
  execFileSync("tar", ["-czf", file, "-C", dir, "package"]);
  const integrity = "sha512-" + createHash("sha512").update(readFileSync(file)).digest("base64");
  writeFileSync(join(dir, "integrity"), integrity);
  writeFileSync(join(dir, "git"), `#!/bin/sh\necho ${sha}\n`, { mode: 0o755 });
  // This replaces the release-target.sh check, which has its own test.
  writeFileSync(join(dir, "bash"), "#!/bin/sh\n", { mode: 0o755 });
  writeFileSync(join(dir, "npm"), `#!/bin/sh\necho "$1" >> "${join(dir, "uploads")}"\n`, { mode: 0o755 });
  const before = registry("0.0.1");
  const after = (gitHead: string) => registry(version, { [version]: { gitHead, dist: { integrity } } });
  // Each reply answers one registry read. The polls wait for no time.
  function publish(replies: object[]) {
    writeFileSync(join(dir, "uploads"), "");
    const preload = `
      import timers from "node:timers/promises";
      import { syncBuiltinESMExports } from "node:module";
      timers.setTimeout = async () => {};
      syncBuiltinESMExports();
      const replies = ${JSON.stringify(replies)};
      globalThis.fetch = async () => {
        const reply = replies.shift();
        if (reply.drop) throw TypeError("fetch failed");
        return Response.json(reply.body ?? {}, { status: reply.status ?? 200 });
      };`;
    const child = spawnSync(
      process.execPath,
      ["--import", "data:text/javascript," + encodeURIComponent(preload), "test/publish.ts", version, file],
      {
        env: {
          ...process.env,
          PATH: dir + ":" + process.env.PATH,
          GITHUB_ACTIONS: "true",
          GITHUB_SHA: sha,
        },
        encoding: "utf8",
      },
    );
    return { ...child, uploads: readFileSync(join(dir, "uploads"), "utf8") };
  }
  const live = publish([
    { body: before },
    { status: 503 },
    { drop: true },
    { body: before },
    // The metadata appears first. The archive follows after a missing file and a dropped read.
    { body: after(sha) },
    { status: 404 },
    { body: after(sha) },
    { drop: true },
    { body: after(sha) },
    { status: 200 },
  ]);
  assert.equal(live.status, 0, live.stderr);
  assert.equal(live.uploads, "publish\n");
  // A retry never uploads again, but it waits for a late archive.
  const retry = publish([{ body: after(sha) }, { status: 404 }, { body: after(sha) }, { status: 200 }]);
  assert.equal(retry.status, 0, retry.stderr);
  assert.equal(retry.uploads, "");
  const late = publish([{ body: after(sha) }, { status: 404 }]);
  assert.notEqual(late.status, 0);
  assert.match(late.stderr, /Timed out waiting for npm/);
  assert.equal(late.uploads, "");
  // A read before the upload still stops it, and a wrong commit still fails.
  const early = publish([{ status: 503 }]);
  assert.notEqual(early.status, 0);
  assert.equal(early.uploads, "");
  const wrong = publish([{ body: before }, { status: 503 }, { body: after("other") }]);
  assert.notEqual(wrong.status, 0);
  assert.match(wrong.stderr, /Different commit already published/);
});
