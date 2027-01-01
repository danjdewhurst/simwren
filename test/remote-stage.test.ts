import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync, readFileSync, readdirSync, symlinkSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { digest } from "../src/cli/bundle.ts";
import { createCommand } from "../src/cli/create.ts";
import { workspace, linkStarter, skipLibraries } from "./starter-fixture.ts";

const helper = resolve("dist/src/cli/host-helper.js");
test("staging rejects incompatible, interrupted and malformed input before invoking Docker", () => {
  const wrongVersion = JSON.stringify(
    [
      "package.json",
      "dist/deploy/project.js",
      "dist/live/index.html",
      "dist/live/client.js",
      "dist/live/game.js",
      "dist/live/simwren.js",
    ].map(path => [path, Buffer.from('{"version":"0.0.0-test"}').toString("base64")]),
  );
  const complete = '[["../outside",""]]';
  for (const [version, input, code] of [
    ["2", complete, "protocol"],
    ["1", wrongVersion, "protocol"],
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
  skip: process.platform === "win32" || spawnSync("flock", ["--version"]).status !== 0,
}, async t => {
  const root = workspace(t);
  const cwd = join(root, "game");
  assert.ok((await createCommand.run({ argument: cwd, options: new Map() })).ok);
  linkStarter(cwd);
  skipLibraries(cwd);
  const remote = join(root, "remote");
  const temporary = join(root, "temporary");
  mkdirSync(remote);
  mkdirSync(temporary);
  symlinkSync(helper, join(remote, "simwren-host"));
  function script(path: string, body: string) {
    writeFileSync(path, "#!/bin/sh\nset -eu\n" + body, { mode: 0o700 });
  }
  script(
    join(root, "ssh"),
    `for cmd do :; done
filler() { head -c 20000 /dev/zero | tr '\\0' x; }
case "$cmd" in
 *"exec simwren-host publish"*|*"exec simwren-host update"*|*"exec simwren-host stage"*)
   case "$FAULT" in
     interrupt) kill -INT "$PPID"; exit 1;;
     draining) echo '{"ok":false,"code":"draining"}'; exit 1;;
     noisy) filler >&2; echo '{"ok":false,"code":"startup","reason":"failed","nextStep":"retry"}'; exit 1;;
     flood) cat "$HOME/flood"; exit 1;;
   esac;;
esac
case "$cmd" in
 *"exec simwren-host logs"*)
   case "$FAULT" in
     offline) echo "synthetic-secret" >&2;exit 255;;
     missing) echo '{"ok":false,"code":"logs","reason":"synthetic-secret"}'; exit 1;;
     unsafe) echo '{"ok":true,"release":"${"a".repeat(64)}","events":[{"type":"synthetic-secret"}]}';exit 0;;
   esac
   echo '{"ok":true,"release":"${"a".repeat(64)}","events":[{"type":"resumed","stage":"secret","token":"private"}],"url":"secret"}';exit 0;;
 *"exec simwren-host releases"*)
   echo '{"ok":true,"release":"${"a".repeat(64)}","url":"private","releases":[{"release":"${"b".repeat(64)}","available":false,"grant":"private"}]}';exit 0;;
 *"exec simwren-host rollback"*)
   case "$cmd" in *"${"d".repeat(64)}"*) exit 99;; esac
   if [ "$FAULT" = owner ]; then echo '{"ok":false,"code":"owner"}';exit 1;fi
   [ "$(head -c 64)" = "${"d".repeat(64)}" ] || exit 98
   echo '{"ok":false,"code":"unavailable_image","detail":"private"}';exit 1;;
 *"exec simwren-host unpublish"*)
   case "$cmd" in *"${"d".repeat(64)}"*) exit 99;; esac
   [ "$(cat)" = "${"d".repeat(64)}" ] || exit 98
   hash=\${cmd% confirm};hash=\${hash##* }
   if [ "$FAULT" = recovery ];then printf '{"ok":false,"code":"recovery","committed":true,"release":"%s"}' "$hash";exit 1;fi
   if [ "$FAULT" = active ];then echo '{"ok":false,"code":"active","playing":1,"total":1,"paused":0,"waiting":0,"recovery":true}';exit 1;fi
   if [ "$FAULT" = stale ];then hash="${"b".repeat(64)}";fi
   printf '{"ok":true,"removed":true,"release":"%s","url":"https://game.example.test","secret":"ignored"}' "$hash";exit 0;;
 *"exec simwren-host status"*)
   echo '{"ok":true,"release":"${"c".repeat(64)}","url":"https://game.example.test","routed":true,"draining":false,"total":3,"waiting":1,"playing":2,"paused":0,"secret":"redacted"}'; exit 0;;
 *"exec simwren-host update"*)
   case "$cmd" in *"${"d".repeat(64)}"*) exit 99;; esac
   [ "$(head -c 64)" = "${"d".repeat(64)}" ] || exit 98
   if [ "$FAULT" = probe ];then echo '{"ok":false,"code":"asset","cleanup":false}';exit 1;fi
   echo '{"ok":false,"code":"active","waiting":1,"playing":1,"paused":1,"total":3,"secret":"redacted"}'; exit 1;;
 *"exec simwren-host publish"*)
   case "$FAULT" in
     exists) echo '{"ok":false,"code":"exists"}'; exit 1;;
     health) cat >/dev/null; echo '{"ok":false,"code":"health"}'; exit 1;;
     protocol) cat >/dev/null; echo '{"ok":false,"code":"protocol"}'; exit 2;;
     cleanup) cat >/dev/null; echo '{"ok":false,"code":"health","cleanup":false}'; exit 1;;
   esac
   if [ "$FAULT" = success ] || [ "$FAULT" = invalid ]; then
     cat >/dev/null
     hash=\${cmd##* }
     [ "$FAULT" = success ] || hash=wrong
     printf '{"ok":true,"ready":true,"release":"%s","url":"https://game.example.test/enter#${"d".repeat(64)}"}\\n' "$hash"
     exit 0
   fi;;
 *"exec simwren-host stage"*)
   case "$FAULT" in
     address) exit 14;;
     missing) cat >/dev/null; exit 0;;
     changed) cat >/dev/null; echo '{"ok":true,"protocol":1,"image":"sha256:${"a".repeat(64)}","hash":"wrong"}'; exit 0;;
   esac;;
esac
PATH="$REMOTE:$PATH" SSH_CONNECTION="192.0.2.1 1234 127.0.0.1 22" /bin/sh -c "$cmd"`,
  );
  script(join(remote, "caddy"), "echo test");
  script(
    join(remote, "docker"),
    `case "$1" in
 ps) exit 0;;
 info) exit 0;;
 context) echo unix:///test.sock;;
 build)
   [ "$DOCKER_HOST" = unix:///test.sock ]
   [ "$FAULT" != build ] || exit 1
   for dir do :; done
   echo "$dir" > "$REMOTE/context"
   cd "$dir"
   find app -type f > "$REMOTE/files"; echo sha256:${"a".repeat(64)};;
 run)
   printf '%s\\n' "$@" > "$REMOTE/args"
   echo ${"b".repeat(64)} > "$6"
   [ "$FAULT" != startup ] || exit 1
   cd "$(cat "$REMOTE/context")/app"; for arg do :; done; exec node --input-type=module -e "$arg";;
 rm) echo "$@" > "$REMOTE/removed";;
 *) exit 1;;
esac`,
  );
  script(join(root, "docker"), "exit 90");
  writeFileSync(
    join(root, "dns.mjs"),
    `import dns from 'node:dns/promises';import {syncBuiltinESMExports} from 'node:module';dns.lookup=async()=>[{address:'127.0.0.1',family:4}];syncBuiltinESMExports();`,
  );
  for (const file of [".env", "personal.log"]) writeFileSync(join(cwd, file), "private");
  // One write delivers the whole reply, so its valid last line always arrives too.
  const reply = '{"ok":false,"code":"startup","reason":"failed","nextStep":"retry"}';
  writeFileSync(join(root, "flood"), "é".repeat(9000) + "\n" + reply + "\n");
  function start(args: string[], fault: string) {
    return spawnSync(
      process.execPath,
      [
        "--import",
        join(root, "dns.mjs"),
        resolve("dist/src/cli/bin.js"),
        ...(["publish", "status", "unpublish", "releases", "rollback", "logs"].includes(args[0] ?? "")
          ? []
          : ["target"]),
        ...args,
        "--json",
      ],
      {
        cwd,
        encoding: "utf8",
        env: {
          ...process.env,
          HOME: root,
          REMOTE: remote,
          TMPDIR: temporary,
          FAULT: fault,
          DOCKER_HOST: fault === "host" ? "tcp://example.invalid:2375" : "",
          DOCKER_CONTEXT: "",
          BUILDX_BUILDER: "",
          PATH: root + ":" + process.env.PATH,
        },
      },
    );
  }
  function run(args: string[], status = 0, fault = "") {
    const result = start(args, fault);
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
  const logs = ["logs", "--target", "test"];
  for (const limit of ["0", "101", "-1", "01"])
    assert.equal(run([...logs, "--limit", limit], 2).code, "usage");
  assert.equal(run([...logs, "--release", "current"], 2).code, "usage");
  assert.deepEqual(run(["logs"]), {
    ok: true,
    release: "a".repeat(64),
    events: [{ type: "resumed", stage: "room" }],
  });
  assert.equal(run([...logs, "--release", "b".repeat(64)], 1).code, "transfer");
  for (const [fault, code] of [
    ["offline", "ssh"],
    ["missing", "logs"],
    ["unsafe", "transfer"],
  ] as const) {
    const error = run(logs, 1, fault);
    assert.equal(error.code, code);
    assert.ok(!JSON.stringify(error).includes("synthetic-secret"));
  }
  const args = ["stage", "--name", "test"];
  const entry = join(cwd, "simwren.ts");
  writeFileSync(entry, 'console.log("startup log");\n' + readFileSync(entry, "utf8"));
  const publish = ["publish", "--target", "test"];
  assert.equal(run(["publish", "--target", "bad/name"], 2).code, "usage");
  assert.equal(run(["publish", "--target", "absent"], 1).code, "unknown-target");
  const live = run(publish, 0, "success");
  assert.equal(live.ready, true);
  assert.equal(live.url, "https://game.example.test/enter#" + "d".repeat(64));
  assert.match(live.release, /^[a-f0-9]{64}$/);
  const receipt = join(root, "receipt.json");
  const update = [...publish, "--update", receipt];
  assert.equal(run([...publish, "--wait", "1"], 2).code, "usage");
  assert.equal(run([...update, "--wait", "301"], 2).code, "usage");
  assert.equal(run(update, 1).code, "receipt");
  writeFileSync(receipt, JSON.stringify(live));
  assert.deepEqual(run(["releases"]), {
    ok: true,
    release: "a".repeat(64),
    releases: [{ release: "b".repeat(64), available: false }],
  });
  const rollback = ["rollback", "--target", "test", "--confirm", receipt, "--to"];
  assert.equal(run([...rollback, "latest"], 2).code, "usage");
  assert.match(run([...rollback, "b".repeat(64)], 1, "owner").nextStep, /published this hostname/);
  const missing = run([...rollback, "b".repeat(64)], 1);
  assert.equal(missing.code, "unavailable_image");
  assert.ok(!JSON.stringify(missing).includes("private"));
  const remove = ["unpublish", "--target", "test"];
  assert.equal(run(remove, 2).code, "usage");
  assert.equal(run([...remove, "--confirm", "missing"], 1).code, "receipt");
  const confirmed = [...remove, "--confirm", receipt];
  assert.deepEqual(run(confirmed), { ok: true, removed: true, release: live.release });
  assert.equal(run(confirmed, 1, "stale").code, "transfer");
  assert.equal(run(confirmed, 1, "recovery").committed, true);
  const active = run(confirmed, 1, "active");
  assert.equal(active.recovery, true);
  assert.equal(active.playing, 1);
  assert.match(active.nextStep, /open/);
  const busy = run([...update, "--wait", "300"], 1);
  assert.equal(busy.code, "active");
  assert.deepEqual([busy.waiting, busy.playing, busy.paused, busy.total], [1, 1, 1, 3]);
  assert.equal(busy.secret, undefined);
  const probe = run(update, 1, "probe");
  assert.equal(probe.code, "asset");
  assert.equal(probe.cleanup, false);
  assert.match(probe.nextStep, /two minutes/);
  const { projectId } = JSON.parse(readFileSync(join(cwd, "simwren.publish.json"), "utf8"));
  assert.ok(
    run(update, 1, "draining").nextStep.includes(
      `operator to run simwren-host open 1 ${projectId} game.example.test.`,
    ),
  );
  for (const command of [publish, update, args]) {
    // Remote stderr has no limit, but a long reply does. The limit counts bytes, and each é has two.
    assert.equal(run(command, 1, "noisy").code, "startup");
    assert.equal(run(command, 1, "flood").code, "transfer");
    // Ctrl+C during the SSH call ends the client before it can clean up.
    assert.equal(start(command, "interrupt").signal, "SIGINT");
    assert.deepEqual(
      readdirSync(temporary).filter(name => name.startsWith("simwren-client-")),
      [],
    );
  }
  assert.deepEqual(run(["status"]), {
    ok: true,
    release: "c".repeat(64),
    routed: true,
    draining: false,
    total: 3,
    waiting: 1,
    playing: 2,
    paused: 0,
  });
  assert.equal(run(publish, 1, "invalid").code, "transfer");
  assert.equal(run(publish, 1, "startup").code, "startup");
  for (const code of ["health", "protocol", "cleanup"]) assert.equal(run(publish, 1, code).code, code);
  const page = join(cwd, "index.html");
  const html = readFileSync(page, "utf8");
  writeFileSync(page, html + " ".repeat(3 * 1024 * 1024));
  assert.equal(run(publish, 1, "exists").code, "exists");
  writeFileSync(page, html);
  const original = readFileSync(entry, "utf8");
  writeFileSync(entry, "const bad: number = 'bad';\n" + original);
  assert.equal(run(publish, 1, "success").ok, false);
  writeFileSync(entry, original);
  const result = run(args);
  assert.equal(result.image, "sha256:" + "a".repeat(64));
  assert.match(result.hash, /^[a-f0-9]{64}$/);
  const files = readFileSync(join(remote, "files"), "utf8");
  assert.match(files, /dist\/live\/game.js/);
  assert.doesNotMatch(files, /\.env|personal.log|\.ts$|simwren.publish.json|\.simwren\//m);
  const flags = readFileSync(join(remote, "args"), "utf8").split("\n");
  assert.ok(flags.includes("--label=org.simwren.stage-check=" + result.hash));
  for (const flag of [
    "--init",
    "--cpus=1",
    "--memory=256m",
    "--memory-swap=256m",
    "--read-only",
    "--network=none",
    "/app/data:uid=1000,gid=1000,mode=0700",
  ])
    assert.ok(flags.includes(flag), flag);
  for (const fault of ["host", "build", "startup", "address", "changed", "missing"]) {
    const error = run(args, 1, fault);
    assert.equal(error.code, ["changed", "missing"].includes(fault) ? "transfer" : fault);
    if (fault === "startup") {
      assert.equal(error.image, result.image);
      assert.equal(readFileSync(join(remote, "removed"), "utf8").trim(), "rm --force " + "b".repeat(64));
    }
  }
  writeFileSync(
    entry,
    readFileSync(entry, "utf8").replace(
      "...options,",
      "...options, saves: {gameId: 'test', store: {read: async () => undefined, write: async () => {}}, progress: () => 1, accepts: (v): v is number => typeof v === 'number', restore: s => s},",
    ),
  );
  assert.equal(run(args, 1).code, "saves");
  assert.equal(run(publish, 1).code, "saves");
  writeFileSync(
    entry,
    'import {createLocalSaveStore} from "simwren/server";\n' +
      readFileSync(entry, "utf8").replace(
        "{read: async () => undefined, write: async () => {}}",
        "createLocalSaveStore('data')",
      ),
  );
  assert.equal(run(args).ok, true);
});
