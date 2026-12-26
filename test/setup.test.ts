import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setupPlan } from "../src/cli/setup.ts";
import { sdkVersion } from "../src/cli/cli.ts";

test("setup installs once, respects other units and recovers a partial installation", {
  skip: process.platform !== "linux",
}, t => {
  const home = mkdtempSync(join(tmpdir(), "setup-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const file = (name: string) => join(home, name);
  const tool = (name: string, body: string) =>
    writeFileSync(file(name), "#!/bin/sh\n" + body + "\n", { mode: 0o700 });
  const host = "garden.games.test";
  const address = "192.0.2.7";
  writeFileSync(file("sdk.tgz"), "test");
  const prepared = setupPlan("friends", address, host, file("sdk.tgz"));
  const run = (expected: number, input = prepared.archive, ip = address) => {
    const r = spawnSync("/bin/sh", ["-c", prepared.script], {
      input,
      encoding: "utf8",
      cwd: home,
      env: {
        PATH: home + ":" + file(".local/bin") + ":/usr/bin:/bin",
        HOME: home,
        SSH_CONNECTION: "192.0.2.8 22 " + ip + " 22",
      },
    });
    assert.equal(r.status, expected, r.stderr);
  };
  tool(
    "systemctl",
    `case "$2" in
cat) exit 1;;
is-active) test -f "$4.running";;
start) if [ "$3" = simwren-proxy.service ] && [ -f fail ]; then exit 1; fi; touch "$3.running";;
stop) rm -f "$3.running";;
esac`,
  );
  tool("ss", "if [ -f occupied ]; then echo busy; fi");
  tool("loginctl", "echo yes");
  tool("node", "exit 0");
  tool("caddy", "exit 0");
  tool(
    "npm",
    `[ "$1" = install ] || exit 0
echo install >> installs
mkdir -p "$6/node_modules/.bin"
cd "$6/node_modules/.bin"
printf '#!/bin/sh\\necho ${sdkVersion()}\\n' >simwren
chmod 700 simwren
touch simwren-host`,
  );
  run(14, prepared.archive, "192.0.2.9");
  run(20);
  mkdirSync(file(".config/simwren/tls"), { recursive: true });
  for (const suffix of ["crt", "key"])
    writeFileSync(file(".config/simwren/tls/" + host + "." + suffix), "fixture");
  writeFileSync(file("occupied"), "");
  run(27);
  rmSync(file("occupied"));
  run(22, Buffer.from("truncated"));
  const unit = file(".config/systemd/user/simwren-proxy.service");
  writeFileSync(unit, "keep");
  run(23);
  assert.equal(readFileSync(unit, "utf8"), "keep");
  assert.equal(existsSync(file("installs")), false);
  rmSync(unit);
  writeFileSync(file("fail"), "");
  run(25);
  assert.equal(existsSync(file("simwren-gate.service.running")), false);
  rmSync(file("fail"));
  run(0);
  run(0);
  rmSync(unit);
  run(23);
  rmSync(file("simwren-proxy.service.running"));
  rmSync(file(".local/bin/simwren-host"));
  run(0);
  assert.match(readFileSync(unit, "utf8"), /caddy run/);
  assert.match(readFileSync(unit, "utf8"), /XDG_CONFIG_HOME=.*simwren-publisher\/config/);
  assert.ok(existsSync(file(".local/bin/simwren-host")));
  assert.equal(readFileSync(file("installs"), "utf8"), "install\n");
});
