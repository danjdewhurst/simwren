import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import test from "node:test";

test("registration pins the project and doctor only reads configuration", {
  skip: process.platform === "win32",
}, t => {
  const cwd = mkdtempSync(join(tmpdir(), "simwren-target-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(
    join(cwd, "ssh"),
    `#!/bin/sh
printf '%s\\n' "$@" > arguments
echo private-diagnostic >&2
echo login-banner
if [ "$STATUS" = 255 ]; then exit 255; fi
for command do :; done
case "$command" in
  *checkPort*mkdir*) cat >/dev/null; exit "$SETUP_EXIT";;
  *checkPort*) exit "$SETUP_EXIT";;
esac
PATH="$PWD" /bin/sh -c "$command"
`,
    { mode: 0o700 },
  );
  for (const [tool, status, output] of [
    ["uname", "10", "Linux"],
    ["docker", "11", ""],
    ["caddy", "12", ""],
    ["simwren-host", "13", '"$HELPER"'],
  ] as const) {
    writeFileSync(
      join(cwd, tool),
      `#!/bin/sh
if [ "$STATUS" = ${status} ]; then exit 1; fi
echo ${output}
`,
      { mode: 0o700 },
    );
  }
  writeFileSync(
    join(cwd, "resolver.mjs"),
    `import dns from 'node:dns/promises';
import child from 'node:child_process';
if(process.env.SLOW)child.spawnSync=()=>({error:{code:"ETIMEDOUT"}});
import {syncBuiltinESMExports} from 'node:module';
dns.lookup=async host=>{if(host!=='a.games.test'||process.env.NO_DNS)throw Error();return [{address:process.env.IP||'192.0.2.7',family:4}]};
syncBuiltinESMExports();`,
  );
  function run(args: string[], status = 0, env = {}) {
    const child = spawnSync(
      process.execPath,
      ["--import", "./resolver.mjs", resolve("src/cli/bin.ts"), "target", ...args, "--json"],
      {
        cwd,
        encoding: "utf8",
        env: {
          ...process.env,
          HELPER: "simwren-host 1",
          SETUP_EXIT: "0",
          SSH_CONNECTION: "192.0.2.1 23456 192.0.2.7 22",
          PATH: cwd + delimiter + process.env.PATH,
          ...env,
        },
      },
    );
    assert.equal(child.status, status, child.stderr);
    assert.doesNotMatch(child.stdout + child.stderr, /private-diagnostic/);
    const result = JSON.parse(child.stdout);
    assert.equal(result.ok, status === 0);
    if (status) assert.ok(result.nextStep);
    return result;
  }
  const add = ["add", "--name", "friends", "--ssh", "private", "--address", "192.0.2.7"];
  const first = [...add, "--hostname", "a.games.test"];
  const doctor = ["doctor", "--name", "friends"];
  const file = join(cwd, "simwren.publish.json");
  const target = join(cwd, ".simwren/targets/friends.json");
  for (const action of ["add", "doctor"]) assert.match(run([action, "--help"]).help, /target doctor/);
  assert.equal(run(doctor, 1).code, "unknown-target");
  assert.equal(run(add, 2).code, "usage");
  assert.equal(run([...add, "--hostname", "invalid/path"], 2).code, "usage");
  assert.equal(run(first, 1, { STATUS: "255" }).code, "ssh");
  assert.equal(run(first, 1, { SSH_CONNECTION: "192.0.2.1 23456 192.0.2.8 22" }).code, "address");
  assert.equal(existsSync(file), false);
  const project = run(first);
  assert.ok(project.projectId);
  writeFileSync(join(cwd, "game.ts"), "// edited");
  assert.deepEqual(run(add), project);
  assert.equal(run([...add, "--hostname", "other.games.test"], 1).code, "conflict");
  assert.equal(
    run(
      first.map(v => (v === "private" ? "changed" : v)),
      1,
    ).code,
    "conflict",
  );
  const setup = ["setup", "--name", "friends", "--archive", "sdk.tgz"];
  assert.match(run(["setup", "--help"]).help, /--approve DIGEST/);
  assert.equal(run(setup, 1).code, "archive");
  writeFileSync(join(cwd, "sdk.tgz"), "sample");
  const preview = run(setup, 0, { STATUS: "13" });
  assert.equal(preview.applied, false);
  assert.equal(preview.plan.host, "a.games.test");
  assert.match(preview.approval, /^[0-9a-f]{64}$/);
  assert.doesNotMatch(
    readFileSync(join(cwd, "arguments"), "utf8"),
    /mkdir|systemctl --user start|npm install/,
  );
  assert.equal(run([...doctor, "--approve", preview.approval], 2).code, "usage");
  assert.equal(run([...setup, "--approve", "yes"], 2).code, "usage");
  const apply = [...setup, "--approve", preview.approval];
  assert.equal(run(apply).applied, true);
  assert.equal(run(apply, 1, { STATUS: "13" }).code, "helper");
  assert.equal(run(setup, 1, { SETUP_EXIT: "27" }).code, "setup");
  writeFileSync(join(cwd, "sdk.tgz"), "changed");
  assert.equal(run([...setup, "--approve", preview.approval], 1).code, "approval");
  assert.equal(run(setup, 1, { NO_DNS: "1" }).code, "dns");
  const config = () => [file, target].map(f => readFileSync(f, "utf8"));
  const before = config();
  assert.equal(run(doctor).projectId, project.projectId);
  const args = readFileSync(join(cwd, "arguments"), "utf8");
  for (const flag of [
    "StrictHostKeyChecking=yes",
    "BatchMode=yes",
    "UpdateHostKeys=no",
    "docker info",
    "caddy version",
    "simwren-host version",
  ])
    assert.ok(args.includes(flag));
  for (const [status, code] of [
    [255, "ssh"],
    [10, "platform"],
    [11, "docker"],
    [12, "caddy"],
    [13, "helper"],
  ])
    assert.equal(run(doctor, 1, { STATUS: String(status) }).code, code);
  assert.equal(run(doctor, 1, { HELPER: "simwren-host 2" }).code, "helper");
  assert.equal(run(doctor, 1, { IP: "192.0.2.8" }).code, "dns");
  assert.equal(run(doctor, 1, { SSH_CONNECTION: "192.0.2.1 23456 192.0.2.8 22" }).code, "address");
  assert.equal(run(doctor, 1, { NO_DNS: "1" }).code, "dns");
  assert.equal(run(doctor, 1, { SLOW: "1" }).code, "timeout");
  assert.deepEqual(config(), before);
  writeFileSync(file, "{}");
  assert.equal(run(doctor, 1).code, "config");
  writeFileSync(file, before[0] ?? "");
  writeFileSync(target, '{"ssh":"-invalid","address":"192.0.2.7"}');
  assert.equal(run(doctor, 1).code, "config");
});
