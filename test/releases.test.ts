import { digest } from "../src/cli/bundle.ts";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { rmSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { text } from "node:stream/consumers";
import test from "node:test";
import { workspace } from "./starter-fixture.ts";
import { gameEvents } from "../src/cli/diagnostics.ts";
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
    "SIMWREN_RELEASE=" + project + "." + hash,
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
logs) test "$4" = ${id} || exit 1
  echo 'synthetic password' >&2
  echo '{"type":"joined","slot":0,"invite":"synthetic","input":"synthetic","view":"synthetic"}'
  echo '{"type":"closed","roomId":"private"}';;
image) case "$*" in *--all*) echo sha256:${id};; *) exit 1;; esac;;
ps) echo ${id};;
container) case "$4" in *private-host*) echo 1; exit 0;; esac; echo '${rows}';;
exec) if [ "$5" = drain ]; then d=true; else d=false; fi; echo "{\\"draining\\":$d,\\"waiting\\":0,\\"paused\\":0,\\"playing\\":0}";;
*) exit 1;;
esac`,
    { mode: 0o700 },
  );
  const other = "4" + project.slice(1);
  function invoke(action: string, owner = project, name = host, locked = false, digest = hash) {
    const command = [
      process.execPath,
      resolve("dist/src/cli/host-helper.js"),
      action,
      "1",
      owner,
      name,
      ...(action === "logs" ? [digest, "1"] : []),
      ...(action === "release" || action === "publish" ? [hash] : []),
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
  assert.equal(invoke("logs", project, host, false, id).code, "conflict");
  assert.equal(invoke("logs", other).code, "owner");
  assert.deepEqual(invoke("logs"), { ok: true, release: hash, events: [{ stage: "room", type: "closed" }] });
  assert.equal(invoke("logs", "2" + project.slice(1), "two.test").code, "logs");
  assert.equal(invoke("logs", project, "none.test").code, "missing");
  assert.equal(invoke("releases", other).code, "owner");
  const history = join(state, "history", project);
  mkdirSync(history, { recursive: true });
  mkdirSync(join(state, "routes"));
  writeFileSync(
    join(state, "routes", host),
    JSON.stringify({ project, host, container: id, hash, grant: id, generation: project, port: 19101 }),
  );
  assert.equal(invoke("logs", project, host, false, "current").release, hash);
  const routePath = join(state, "routes", host);
  const route = readFileSync(routePath, "utf8");
  writeFileSync(routePath, JSON.stringify({ ...JSON.parse(route), container: "b".repeat(64) }));
  assert.equal(invoke("logs").code, "conflict");
  writeFileSync(routePath, route);
  assert.deepEqual(invoke("releases"), { ok: true, release: hash, releases: [] });
  writeFileSync(join(history, "3" + project.slice(1)), "{");
  const old = "f".repeat(64);
  const record = { from: old, to: hash, previousImage: "sha256:" + id, image: "sha256:" + hash };
  writeFileSync(join(history, project), JSON.stringify(record));
  writeFileSync(join(history, other), JSON.stringify({ ...record, host: "other.test", from: id }));
  assert.deepEqual(invoke("releases"), {
    ok: true,
    release: hash,
    releases: [{ release: old, available: true }],
  });
  writeFileSync(join(history, project), JSON.stringify({ ...record, previousImage: "sha256:" + hash }));
  assert.deepEqual(invoke("releases").releases, [{ release: old, available: false }]);
  rmSync(join(state, "routes", host));
  assert.equal(invoke("release", other).code, "owner");
  assert.equal(invoke("publish").code, "exists");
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

test("retry after interruption preserves admission and deploy errors if cleanup fails", {
  skip: process.platform !== "linux",
}, t => {
  const home = workspace(t);
  const dir = join(home, ".local/state/simwren", host);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, "admission"), "drain");
  writeFileSync(
    join(home, "docker"),
    `#!/bin/sh
case "$1" in
ps|info) exit 0;;
network) [ "$2" = create ];;
image) exit 1;;
*) exit 1;;
esac`,
    { mode: 0o700 },
  );
  const child = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
 import {release} from "./src/cli/releases.ts";
 process.umask(0o077);
 console.log(JSON.stringify(await release(["release","1","${project}","${host}","${hash}"],async()=>({ok:true,image:"sha256:${id}"}))));
 `,
    ],
    {
      encoding: "utf8",
      env: { HOME: home, PATH: home + ":" + process.env.PATH, DOCKER_HOST: "unix:///fixture.sock" },
    },
  );
  assert.equal(child.status, 0, child.stderr);
  const result = JSON.parse(child.stdout);
  assert.equal(result.code, "image");
  assert.match(result.nextStep, /network simwren-/);
  assert.equal(readFileSync(join(dir, "admission"), "utf8"), "open");
  assert.equal(statSync(dir).mode & 0o777, 0o755);
  assert.equal(statSync(join(dir, "admission")).mode & 0o777, 0o644);
});

test("a stalled release upload frees the host lock", { skip: process.platform !== "linux" }, async t => {
  const home = workspace(t);
  writeFileSync(join(home, "docker"), "#!/bin/sh\nexit 0", { mode: 0o700 });
  const timer = join(home, "deadline.mjs");
  writeFileSync(
    timer,
    `const schedule=globalThis.setTimeout;
 globalThis.setTimeout=(fn,ms,...args)=>schedule(fn,ms===60000?10:ms,...args);`,
  );
  const child = spawn(
    process.execPath,
    ["--import", timer, resolve("dist/src/cli/host-helper.js"), "release", "1", project, host, hash],
    {
      timeout: 5000,
      env: { HOME: home, PATH: home + ":" + process.env.PATH, DOCKER_HOST: "unix:///fixture.sock" },
    },
  );
  const output = await text(child.stdout);
  assert.equal(JSON.parse(output).code, "transfer");
});

test("unroute checks identity and revokes during a build without Docker", {
  skip: process.platform !== "linux",
}, t => {
  const home = workspace(t);
  const state = join(home, ".local/state/simwren");
  const folder = join(state, "routes");
  mkdirSync(folder, { recursive: true });
  const path = join(folder, host);
  const route = {
    project,
    host,
    hash,
    container: id,
    port: 19101,
    grant: "b".repeat(64),
    generation: project,
  };
  const revoke = (owner = project, digest = hash) => {
    const child = spawnSync(
      "flock",
      [state, process.execPath, resolve("dist/src/cli/host-helper.js"), "unroute", "1", owner, host, digest],
      { encoding: "utf8", env: { HOME: home, PATH: process.env.PATH, DOCKER_HOST: "tcp://invalid" } },
    );
    return JSON.parse(child.stdout);
  };
  writeFileSync(path, JSON.stringify({ ...route, port: 80 }));
  assert.equal(revoke().code, "missing");
  writeFileSync(path, JSON.stringify(route));
  assert.equal(revoke("2" + project.slice(1)).code, "owner");
  assert.equal(revoke(project, "d".repeat(64)).code, "missing");
  assert.equal(revoke().routed, false);
  assert.equal(revoke().code, "missing");
});

test("check validates the route and private input before contacting Docker", {
  skip: process.platform !== "linux",
}, t => {
  const home = workspace(t);
  const dir = join(home, ".local/state/simwren/routes");
  mkdirSync(dir, { recursive: true });
  const grant = "e".repeat(64);
  function run(owner: string, input: string, expected: string) {
    const child = spawnSync(
      process.execPath,
      [resolve("dist/src/cli/host-helper.js"), "check", "1", owner, host, hash],
      { encoding: "utf8", input, env: { HOME: home, PATH: "" } },
    );
    assert.equal(child.status, expected === "protocol" ? 2 : 1);
    assert.equal(JSON.parse(child.stdout).code, expected);
    assert.ok(!(child.stdout + child.stderr).includes(grant));
  }
  run("invalid", grant, "protocol");
  run(project, grant, "route");
  writeFileSync(
    join(dir, host),
    JSON.stringify({
      project,
      host,
      hash,
      container: id,
      port: 19101,
      grant: "b".repeat(64),
      generation: project,
    }),
  );
  run("2" + project.slice(1), grant, "route");
  run(project, grant, "access");
  run(project, grant + grant, "access");
});

test("a failed first publication removes only its candidate, route, network and admission state", {
  skip: process.platform !== "linux",
}, t => {
  const home = workspace(t);
  const state = join(home, ".local/state/simwren");
  const routes = join(state, "routes");
  mkdirSync(routes, { recursive: true });
  writeFileSync(join(routes, "other.test"), "unchanged");
  writeFileSync(
    join(home, "docker"),
    `#!/bin/sh
set -eu
case "$1" in
ps|info|start) exit 0;;
network) echo "$2" >>"$HOME/actions"; if [ "$2" = rm ] && [ -e "$HOME/fail" ]; then exit 1; fi;;
image) echo project-v1;;
--config) echo ${id};;
inspect) echo running healthy;;
port) echo 127.0.0.1:19101;;
container) echo 1;;
exec) test -f "$HOME/.local/state/simwren/routes/${host}" && echo verified >>"$HOME/actions"; echo '{}';;
rm) echo "$@" >>"$HOME/actions";;
*) exit 1;;
esac`,
    { mode: 0o700 },
  );
  const invoke = () =>
    spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
 import http from "node:http";
 import {syncBuiltinESMExports} from "node:module";
 import {release} from "./src/cli/releases.ts";
 http.get=(opts,cb)=>{cb({statusCode:200,headers:opts.headers,resume(){}});return {on(){}}};
 syncBuiltinESMExports();
 globalThis.fetch=async()=>Response.json({ok:true});
 const result=await release(["publish","1","${project}","${host}","${hash}"],async()=>({ok:true,image:"sha256:${id}"}));
 console.log(JSON.stringify(result));
 `,
      ],
      {
        encoding: "utf8",
        env: { HOME: home, PATH: home + ":" + process.env.PATH, DOCKER_HOST: "unix:///fixture.sock" },
      },
    );
  const staleSlot = join(state, "slots", "19101");
  mkdirSync(staleSlot, { recursive: true });
  const child = invoke();
  assert.equal(child.status, 0, child.stderr);
  assert.equal(existsSync(staleSlot), false);
  assert.equal(JSON.parse(child.stdout).code, "control");
  assert.ok(!child.stdout.includes("/enter#"));
  assert.equal(readFileSync(join(home, "actions"), "utf8"), "create\nverified\nrm --force " + id + "\nrm\n");
  assert.equal(readFileSync(join(routes, "other.test"), "utf8"), "unchanged");
  assert.ok(!existsSync(join(routes, host)));
  assert.ok(!existsSync(join(state, host)));
  writeFileSync(join(home, "fail"), "");
  assert.equal(JSON.parse(invoke().stdout).cleanup, false);
  writeFileSync(
    join(routes, host),
    JSON.stringify({ host, project, hash, port: 19101, container: id, grant: hash, generation: project }),
  );
  assert.equal(JSON.parse(invoke().stdout).code, "stale");
});

test("status recovers both sides of a switch exactly once and respects revocation", {
  skip: process.platform !== "linux",
}, t => {
  const home = workspace(t);
  const state = join(home, ".local/state/simwren");
  const folder = join(state, "routes");
  const file = join(folder, host);
  const pending = join(state, "pending.json");
  const slot = join(state, "slots", "19102");
  const history = join(state, "history", project);
  const old = { project, host, hash, container: id, port: 19101, grant: "b".repeat(64), generation: project };
  const next = {
    ...old,
    container: "b".repeat(64),
    hash: "d".repeat(64),
    port: 19102,
    generation: "2" + project.slice(1),
  };
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(home, "docker"),
    `#!/bin/sh
case "$1" in
  ps) case "$*" in *label=org.simwren.owner*) if [ -e "$HOME/removed" ];then exit 0;fi;echo "$DROP";; *) echo "$KEEP";; esac;;
  container) case "$4" in *private-host*) echo 1;; *) echo "$ROW";; esac;;
  exec) test "$2" = "$KEEP" || exit 1; if [ "$5" = open ] && [ "$PHASE" = revoked ];then exit 1;fi; echo '{"draining":false,"waiting":0,"playing":0,"paused":0}';;
  inspect) echo false;;
  start) test -e "$HOME/removed" && touch "$HOME/restart";exit 1;;
  rm) test "$3" = "$DROP" || exit 1;touch "$HOME/removed";;
  network) test "$2" = ls;;
  *) exit 1;;
esac`,
    { mode: 0o700 },
  );
  const head = join(state, "saves", project);
  const previous = "simwren-" + project + "-" + project;
  const candidate = "simwren-" + project + "-" + next.generation;
  for (const phase of ["rollback", "revoked", "broken", "committed", "saved"]) {
    const committed = phase === "committed" || phase === "saved";
    const persistent = phase === "broken" || phase === "saved";
    mkdirSync(join(state, "saves"), { recursive: true });
    if (persistent) writeFileSync(head, JSON.stringify({ host, volume: previous }));
    else rmSync(head, { force: true });
    const keep = committed ? next : old,
      drop = committed ? old : next;
    mkdirSync(join(state, host), { recursive: true });
    mkdirSync(slot, { recursive: true });
    rmSync(join(home, "removed"), { force: true });
    if (phase === "revoked") rmSync(file);
    else writeFileSync(file, JSON.stringify(next));
    writeFileSync(
      pending,
      JSON.stringify({
        old,
        next,
        committed,
        hash: next.hash,
        port: next.port,
        network: "simwren-" + next.generation,
        oldNetwork: "simwren-" + project,
        generation: next.generation,
        image: "sha256:" + id,
        oldImage: "sha256:" + next.container,
        saves: persistent ? { previous, candidate } : undefined,
      }),
    );
    const run = (action: string, ...extra: string[]) => {
      const r = spawnSync(
        process.execPath,
        [resolve("dist/src/cli/host-helper.js"), action, "1", project, host, ...extra],
        {
          encoding: "utf8",
          env: {
            HOME: home,
            PATH: home + ":" + process.env.PATH,
            DOCKER_HOST: "unix:///fixture.sock",
            PHASE: phase,
            KEEP: keep.container,
            DROP: drop.container,
            ROW:
              (committed ? line + "\n" : "") +
              [keep.container, project, host, keep.hash, "127.0.0.1:" + keep.port].join(" ") +
              (persistent ? " " + (committed ? candidate : previous) : ""),
          },
        },
      );
      return JSON.parse(r.stdout);
    };
    for (let i = 0; i < 2; i++) {
      const result = run("status");
      assert.equal(result.release, keep.hash);
      assert.equal(result.routed, phase !== "revoked");
      assert.equal(existsSync(pending), false);
      assert.ok(existsSync(join(home, "removed")));
      assert.equal(readFileSync(join(committed ? slot : join(state, host), "admission"), "utf8"), "open");
      assert.equal(existsSync(history), committed);
      if (phase === "broken") assert.ok(existsSync(join(home, "restart")));
      if (persistent)
        assert.equal(JSON.parse(readFileSync(head, "utf8")).volume, committed ? candidate : previous);
    }
    assert.equal(run("update", "1".repeat(64), "2".repeat(64), "10", "5").code, "conflict");
    assert.equal(run("update", hash, next.hash, "301", "5").code, "protocol");
    if (persistent) {
      rmSync(head);
      assert.equal(run("route", keep.hash, hash).code, "saves");
    }
  }
  const record = JSON.parse(readFileSync(join(history, next.generation), "utf8"));
  assert.deepEqual([record.from, record.to], [hash, next.hash]);
});

test("update closes admission races, rolls back failed verification and commits only once", {
  skip: process.platform !== "linux",
}, t => {
  const home = workspace(t);
  const state = join(home, ".local/state/simwren");
  const routes = join(state, "routes");
  const candidate = "b".repeat(64),
    replacement = "e".repeat(64),
    secret = "f".repeat(64);
  mkdirSync(routes, { recursive: true });
  mkdirSync(join(state, host));
  writeFileSync(
    join(routes, host),
    JSON.stringify({
      host,
      project,
      hash,
      port: 19101,
      container: id,
      generation: project,
      grant: digest(Buffer.from(secret)),
    }),
  );
  writeFileSync(
    join(home, "docker"),
    `#!/bin/sh
set -eu
case "$1" in
ps) case "$*" in *owner*) if [ "$MODE" = success ];then echo ${id};else echo ${candidate};fi;; *) echo ${id};;esac;;
container) case "$4" in *private-host*) echo 1;; *) echo '${line}';;esac;;
exec)
 d=false; n=0
 if [ "$5" = drain ];then
   d=true
   if [ "$MODE" = race ] || [ "$MODE" = cleanup ];then n=1;fi
 fi
 echo "{\\"draining\\":$d,\\"waiting\\":$n,\\"paused\\":0,\\"playing\\":0}";;
inspect) case "$3" in *NetworkMode*) echo "simwren-${project} sha256:${id}";;*)echo running healthy;;esac;;
network|info|start) exit 0;;
rm) [ "$MODE" != cleanup ];;
image) echo project-v1;;
--config) echo ${candidate};;
port) echo 127.0.0.1:19102;;
*) exit 1;;
esac`,
    { mode: 0o700 },
  );
  for (const mode of ["cleanup", "race", "cancel", "verification", "success"]) {
    const child = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
 import http from "node:http";
 import {syncBuiltinESMExports,registerHooks} from "node:module";
 import {release,readRoute} from "./src/cli/releases.ts";
 const controller=new AbortController();
 http.get=(opts,cb)=>{cb({statusCode:200,headers:opts.headers,resume(){}});return {on(){}}};
 syncBuiltinESMExports();
 globalThis.fetch=async()=>Response.json({ok:true});
 globalThis.verify=()=>{
   if(readRoute("${host}").hash!=="${replacement}")throw Error();
   if(process.env.MODE==="cancel")controller.abort();
   return process.env.MODE==="verification"?{ok:false,code:"access"}:{ok:true};
 };
 registerHooks({load(url,context,next){
   if(url.endsWith("/deploy/verify.ts"))return {format:"module",shortCircuit:true,source:"export const verifyRelease=globalThis.verify;"};
   return next(url,context);
 }});
 console.log(JSON.stringify(await release(["update","1","${project}","${host}","${replacement}","${hash}","0","1"],async()=>({ok:true,image:"sha256:${candidate}"}),{controller,secret:"${secret}"})));
 `,
      ],
      {
        encoding: "utf8",
        env: {
          MODE: mode,
          HOME: home,
          PATH: home + ":" + process.env.PATH,
          DOCKER_HOST: "unix:///fixture.sock",
        },
      },
    );
    assert.equal(child.status, 0, child.stderr);
    const result = JSON.parse(child.stdout);
    const live = JSON.parse(readFileSync(join(routes, host), "utf8"));
    assert.equal(existsSync(join(state, "pending.json")), mode === "cleanup");
    if (mode === "success") {
      assert.equal(result.url, "https://" + host + "/enter#" + secret);
      assert.equal(live.hash, replacement);
      assert.equal(readFileSync(join(state, "slots", "19102", "admission"), "utf8"), "open");
      assert.ok(existsSync(join(state, "history", project, live.generation)));
    } else {
      assert.equal(live.hash, hash);
      assert.equal(readFileSync(join(state, host, "admission"), "utf8"), "open");
      assert.equal(
        result.code,
        mode === "verification" ? "access" : mode === "cancel" ? "cancelled" : "active",
      );
      if (result.code === "active") assert.equal(result.total, 1);
      if (mode === "cleanup") assert.equal(result.recovery, true);
    }
  }
});

test("unpublish requires the current owner and grant and recovers a partial removal", {
  skip: process.platform !== "linux",
}, t => {
  const home = workspace(t);
  const state = join(home, ".local/state/simwren"),
    folder = join(state, "routes"),
    dir = join(state, host);
  mkdirSync(folder, { recursive: true });
  mkdirSync(dir);
  const grant = "f".repeat(64),
    network = "simwren-" + project;
  const route = {
    host,
    project,
    hash,
    port: 19101,
    container: id,
    generation: project,
    grant: digest(Buffer.from(grant)),
  };
  writeFileSync(join(folder, host), JSON.stringify(route));
  writeFileSync(join(folder, "other.test"), "neighbour");
  writeFileSync(join(dir, "save"), "preserve");
  writeFileSync(join(dir, "admission"), "open");
  writeFileSync(
    join(home, "docker"),
    `#!/bin/sh
set -eu
case "$1" in
ps) if [ ! -e "$HOME/removed" ];then echo ${id};fi;;
container) case "$4" in *private-host*)echo 1;;*)echo '${line}';;esac;;
exec)
  test "$2" = "${id}"
  d=false; n=0
  if [ "$MODE" = unavailable ];then exit 1;fi
  if [ "$MODE" = reopen ] && [ "$5" = open ];then exit 1;fi
  if [ "$5" = drain ];then d=true; if [ "$MODE" = race ] || [ "$MODE" = reopen ];then n=1;fi;fi
  if [ "$MODE" = active ];then n=1;fi
  echo "{\\"draining\\":$d,\\"waiting\\":0,\\"paused\\":0,\\"playing\\":$n}";;
inspect) echo ${network};;
rm) test "$3" = "${id}";test ! -e "$HOME/.local/state/simwren/routes/${host}";touch "$HOME/removed";;
network) if [ "$2" = ls ];then echo ${network};else test "$3" = "${network}";test "$MODE" != fail;touch "$HOME/cleaned";fi;;
*)exit 1;;
esac`,
    { mode: 0o700 },
  );
  function run(mode: string, owner = project, input = grant) {
    const child = spawnSync(
      process.execPath,
      [
        resolve("dist/src/cli/host-helper.js"),
        mode === "status" ? "status" : "unpublish",
        "1",
        owner,
        host,
        ...(mode === "status" ? [] : mode === "no-confirm" ? [hash] : [hash, "confirm"]),
      ],
      {
        encoding: "utf8",
        input,
        env: {
          HOME: home,
          PATH: home + ":" + process.env.PATH,
          DOCKER_HOST: "unix:///fixture.sock",
          MODE: mode,
        },
      },
    );
    assert.ifError(child.error);
    assert.ok(!child.stdout.includes(grant));
    return JSON.parse(child.stdout);
  }
  assert.equal(run("no-confirm").code, "protocol");
  assert.equal(run("wrong", "2" + project.slice(1)).code, "owner");
  assert.equal(run("wrong", project, "a".repeat(64)).code, "conflict");
  assert.equal(run("unavailable").code, "unavailable");
  rmSync(join(folder, host));
  assert.equal(run("revoked").code, "unrouted");
  writeFileSync(join(folder, host), JSON.stringify(route));
  for (const wasDraining of [true, false]) {
    writeFileSync(join(dir, "admission"), "drain");
    writeFileSync(
      join(state, "pending.json"),
      JSON.stringify({ kind: "remove", old: route, network, committed: false, wasDraining }),
    );
    assert.equal(run("status").routed, true);
    assert.equal(readFileSync(join(dir, "admission"), "utf8"), wasDraining ? "drain" : "open");
  }
  for (const mode of ["active", "race", "reopen"]) {
    const result = run(mode);
    assert.equal(result.code, "active");
    assert.equal(result.playing, 1);
    if (mode === "reopen") assert.equal(result.recovery, true);
    assert.equal(readFileSync(join(dir, "admission"), "utf8"), "open");
    assert.ok(existsSync(join(folder, host)));
    assert.ok(!existsSync(join(home, "removed")));
  }
  const slot = join(state, "slots", "19101");
  mkdirSync(slot, { recursive: true });
  writeFileSync(join(slot, "admission"), "open");
  const failed = run("fail");
  assert.equal(failed.ok, false);
  assert.equal(failed.committed, true);
  assert.equal(failed.release, hash);
  assert.ok(existsSync(join(state, "pending.json")));
  assert.ok(existsSync(join(home, "removed")));
  assert.ok(!existsSync(join(folder, host)));
  assert.equal(run("retry").removed, true);
  assert.equal(run("retry").removed, true);
  assert.ok(!existsSync(join(state, "pending.json")));
  assert.ok(existsSync(join(home, "cleaned")));
  assert.ok(!existsSync(slot));
  assert.equal(run("status").code, "missing");
  assert.equal(readFileSync(join(folder, "other.test"), "utf8"), "neighbour");
  assert.equal(readFileSync(join(dir, "save"), "utf8"), "preserve");
});

test("diagnostics project only fixed event fields from bounded game output", () => {
  const lines = [
    "not JSON",
    "null",
    '{"type":"constructor"}',
    '{"type":"joined","roomId":"private","invite":"secret","view":"private","input":"secret"}',
    '{"type":"admission","draining":true}',
    '{"type":"admission","draining":"secret"}',
    '{"type":"ready","url":"https://private.invalid/enter#secret"}',
  ];
  assert.deepEqual(gameEvents(lines.join("\n"), 100), [
    { stage: "room", type: "joined" },
    { stage: "admission", type: "draining" },
    { stage: "startup", type: "ready" },
  ]);
  assert.deepEqual(gameEvents("", 30), []);
  assert.deepEqual(gameEvents(lines.join("\n"), 1), [{ stage: "startup", type: "ready" }]);
});
