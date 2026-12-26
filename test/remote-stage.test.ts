import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync, readFileSync, symlinkSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { digest } from "../src/cli/bundle.ts";
import { createCommand } from "../src/cli/create.ts";
import { workspace, linkStarter, skipLibraries } from "./starter-fixture.ts";

const helper = resolve("dist/src/cli/host-helper.js");
test("staging rejects incompatible, interrupted and malformed input before invoking Docker", () => {
  const complete = '[["../outside",""]]';
  for (const [version, input, code] of [
    ["2", complete, "protocol"],
    ["1", complete.slice(0, -1), "transfer"],
    ["1", complete, "bundle"],
    ["1", "[]", "bundle"],
    ["1", '[["data/save","AA=="]]', "bundle"],
  ] as const) {
    const hash = digest(Buffer.from(code === "transfer" ? complete : input));
    const child = spawnSync(process.execPath, [helper, "stage", version, hash], {
      input,
      env: { PATH: "" },
      encoding: "utf8",
    });
    assert.equal(JSON.parse(child.stdout).code, code, child.stderr);
    assert.equal(child.status, code === "protocol" ? 2 : 1);
  }
});

test("a fresh client transfers the staged runtime and verifies the candidate receipt", {
  skip: process.platform === "win32",
}, async t => {
  const root = workspace(t);
  const cwd = join(root, "game");
  assert.ok((await createCommand.run({ argument: cwd, options: new Map() })).ok);
  linkStarter(cwd);
  skipLibraries(cwd);
  const remote = join(root, "remote");
  mkdirSync(remote);
  symlinkSync(helper, join(remote, "simwren-host"));
  function script(path: string, body: string) {
    writeFileSync(path, "#!/bin/sh\nset -eu\n" + body, { mode: 0o700 });
  }
  script(
    join(root, "ssh"),
    `for cmd do :; done
PATH="$REMOTE:$PATH" SSH_CONNECTION="192.0.2.1 1234 127.0.0.1 22" /bin/sh -c "$cmd"`,
  );
  script(join(remote, "caddy"), "echo test");
  script(
    join(remote, "docker"),
    `case "$1" in
 info) exit 0;;
 build) find app -type f > "$REMOTE/files"; echo sha256:${"a".repeat(64)};;
 run) cd app; for arg do :; done; exec node --input-type=module -e "$arg";;
 *) exit 1;;
esac`,
  );
  script(join(root, "docker"), "exit 90");
  writeFileSync(
    join(root, "dns.mjs"),
    `import dns from 'node:dns/promises';import {syncBuiltinESMExports} from 'node:module';dns.lookup=async()=>[{address:'127.0.0.1',family:4}];syncBuiltinESMExports();`,
  );
  for (const file of [".env", "personal.log"]) writeFileSync(join(cwd, file), "private");
  function run(args: string[], status = 0) {
    const result = spawnSync(
      process.execPath,
      ["--import", join(root, "dns.mjs"), resolve("dist/src/cli/bin.js"), "target", ...args, "--json"],
      { cwd, encoding: "utf8", env: { ...process.env, REMOTE: remote, PATH: root + ":" + process.env.PATH } },
    );
    assert.equal(result.status, status, result.stderr + result.stdout);
    return JSON.parse(result.stdout);
  }
  run([
    "add",
    "--name",
    "test",
    "--ssh",
    "test",
    "--hostname",
    "game.example.test",
    "--address",
    "127.0.0.1",
  ]);
  const args = ["stage", "--name", "test"];
  const result = run(args);
  assert.equal(result.image, "sha256:" + "a".repeat(64));
  assert.match(result.hash, /^[a-f0-9]{64}$/);
  const files = readFileSync(join(remote, "files"), "utf8");
  assert.match(files, /dist\/live\/game.js/);
  assert.doesNotMatch(files, /\.env|personal.log|\.ts$|simwren.publish.json|\.simwren\//m);
  const entry = join(cwd, "simwren.ts");
  writeFileSync(
    entry,
    readFileSync(entry, "utf8").replace(
      "...options,",
      "...options, saves: {gameId: 'test', store: {read: async () => undefined, write: async () => {}}, progress: () => 1, accepts: (v): v is number => typeof v === 'number', restore: s => s},",
    ),
  );
  assert.equal(run(args, 1).code, "saves");
});
