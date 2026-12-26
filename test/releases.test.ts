import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { workspace } from "./starter-fixture.ts";
import { inventory } from "../src/cli/releases.ts";
import { createArgs } from "../deploy/docker.ts";

const host = "game.example.test",
  project = "11111111-1111-4111-8111-111111111111",
  hash = "c".repeat(64);
const id = "a".repeat(64);
const line = [id, project, host, hash, "127.0.0.1:19101"].join(" ");
test("host release inventory requires the recorded loopback slot", () => {
  assert.deepEqual(inventory(line), [{ container: id, project, host, hash, port: 19101 }]);
  for (const bad of ["0.0.0.0:19101", "127.0.0.1:9999", "127.0.0.1:19101:22"])
    assert.throws(() => inventory(line.replace("127.0.0.1:19101", bad)));
  const args = createArgs(
    {
      game: "project",
      port: 19101,
      maxRooms: 4,
      release: { projectId: project, hostname: host, hash, network: "private", admission: "/state/game" },
    },
    id,
    "trial",
    "cid",
  );
  for (const value of [
    "--restart=unless-stopped",
    "--cpus=1",
    "--memory=256m",
    "127.0.0.1:19101:8080",
    "private",
    "org.simwren.owner=" + project,
    "type=bind,readonly,src=/state/game,dst=/run/simwren",
  ])
    assert.ok(args.includes(value), value);
});

test("release ownership, capacity, locking and durable admission", {
  skip: process.platform !== "linux",
}, t => {
  const home = workspace(t),
    state = join(home, ".local/state/simwren"),
    dir = join(state, host);
  mkdirSync(dir, { recursive: true });
  const rows = [
    line,
    line
      .replace(host, "two.test")
      .replace("19101", "19102")
      .replace(project, "2" + project.slice(1))
      .replace(id, "b".repeat(64)),
    line
      .replace(host, "three.test")
      .replace("19101", "19103")
      .replace(project, "3" + project.slice(1))
      .replace(id, "d".repeat(64)),
  ].join("\n");
  writeFileSync(
    join(home, "docker"),
    `#!/bin/sh
case "$1" in
ps) echo ${id};;
container) case "$4" in *private-host*) echo 1; exit 0;; esac; echo '${rows}';;
exec) if [ "$5" = drain ]; then d=true; else d=false; fi; echo "{\\"draining\\":$d,\\"waiting\\":0,\\"paused\\":0,\\"playing\\":0}";;
*) exit 1;;
esac`,
    { mode: 0o700 },
  );
  const other = "4" + project.slice(1);
  function invoke(action: string, owner = project, name = host, locked = false) {
    const command = [
      process.execPath,
      resolve("dist/src/cli/host-helper.js"),
      action,
      "1",
      owner,
      name,
      ...(action === "release" ? [hash] : []),
    ];
    const child = spawnSync(
      locked ? "flock" : process.execPath,
      locked ? [state, ...command] : command.slice(1),
      {
        encoding: "utf8",
        env: { HOME: home, PATH: home + ":" + process.env.PATH, DOCKER_HOST: "unix:///fixture.sock" },
      },
    );
    assert.ifError(child.error);
    return JSON.parse(child.stdout);
  }
  assert.equal(invoke("release", other).code, "owner");
  assert.equal(invoke("open", other).code, "owner");
  assert.equal(invoke("release", project, "new.test").code, "exists");
  assert.equal(invoke("release", other, "new.test").code, "capacity");
  assert.equal(invoke("release", other, "new.test", true).code, "busy");
  assert.equal(invoke("release", other, "../invalid").code, "protocol");
  for (const action of ["drain", "open"]) {
    assert.equal(invoke(action).draining, action === "drain");
    assert.equal(readFileSync(join(dir, "admission"), "utf8"), action);
  }
});
