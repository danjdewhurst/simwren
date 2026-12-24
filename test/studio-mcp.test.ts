import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  realpathSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  renameSync,
  linkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { createInterface } from "node:readline";
import test, { type TestContext } from "node:test";
import { sample } from "../examples/studio/sample.ts";
import { parseProject } from "../src/project3d.ts";

const bin = "dist/examples/studio/mcp.js";
const project = parseProject(sample);
const original =
  JSON.stringify(
    {
      ...project,
      metadata: { custom: true },
      levels: project.levels.map(level => ({
        ...level,
        objects: level.objects.map(obj => ({ ...obj, extra: "keep" })),
      })),
    },
    null,
    2,
  ) + "\n";
function fixture(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "studio-mcp-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, "project.json");
  writeFileSync(file, original);
  return file;
}

async function client(t: TestContext, file: string, ...flags: string[]) {
  const child = spawn(process.execPath, [bin, file, ...flags]);
  t.after(() => {
    child.kill();
  });
  const deadline = setTimeout(() => child.kill(), 15000);
  t.after(() => clearTimeout(deadline));
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let id = 0;
  async function request(method: string, params: unknown = {}) {
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) + "\n");
    const response = JSON.parse((await lines.next()).value ?? "");
    assert.equal(response.id, id);
    return response;
  }
  const init = await request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test", version: "1" },
  });
  assert.deepEqual(init.result.capabilities, { tools: {} });
  child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  const list = await request("tools/list");
  const call = async (name: string, args: unknown = {}) =>
    (await request("tools/call", { name, arguments: args })).result;
  return { call, request, names: list.result.tools.map((tool: { name: string }) => tool.name) };
}

const entity = { scene: "level-1", index: 0 };
const move = { ...entity, x: 4, z: 3 };

test("Studio MCP previews, commits, verifies and undoes a move", async t => {
  const file = fixture(t);
  const { call } = await client(t, file, "--write");
  const { revision, scenes } = (await call("list_scenes")).structuredContent;
  assert.equal(scenes[0].name, sample.name);
  assert.equal((await call("list_assets")).structuredContent.assets[0].id, "pine");
  assert.equal((await call("validate_project")).structuredContent.valid, true);
  assert.equal(
    (await call("playtest", { scene: entity.scene, x: 1, z: 0, ticks: 10 })).structuredContent.ticks,
    10,
  );
  const inspect = async () => (await call("inspect_entity", entity)).structuredContent.entity;
  const before = await inspect();
  const { structuredContent: plan } = await call("preview_move", { ...move, revision });
  assert.deepEqual(plan.before, before);
  assert.equal(plan.after.x, 4);
  assert.equal(readFileSync(file, "utf8"), original);
  const args = { revision, preview: plan.preview };
  assert.equal((await call("commit", { ...args, preview: "0".repeat(36) })).isError, true);
  const next = (await call("commit", args)).structuredContent.revision;
  assert.notEqual(next, revision);
  assert.deepEqual(await inspect(), plan.after);
  const expected = JSON.parse(original);
  expected.levels[0].objects[0].x = 4;
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), expected);
  assert.equal((await call("commit", args)).isError, true);
  assert.equal((await call("undo", { revision })).isError, true);
  assert.equal((await call("undo", { revision: next })).structuredContent.revision, revision);
  assert.equal(readFileSync(file, "utf8"), original);
  assert.equal((await call("commit", args)).isError, true);
});

test("Studio MCP rejects malformed arguments and defaults to read-only", async t => {
  const file = fixture(t);
  const { call, request, names } = await client(t, file);
  assert.deepEqual(names, ["list_scenes", "list_assets", "inspect_entity", "validate_project", "playtest"]);
  for (const name of ["preview_request", "reject", "preview_move", "commit", "undo", "unknown"])
    assert.equal((await request("tools/call", { name, arguments: {} })).error.code, -32602);
  assert.equal((await request("tools/call", { name: "list_assets", arguments: [] })).error.code, -32602);
  for (const args of [
    { ...entity, index: "0" },
    { ...entity, scene: "../other.json" },
    { ...entity, path: "/tmp/other.json" },
  ])
    assert.equal((await call("inspect_entity", args)).isError, true);
  for (const ticks of [0, 101, 1.5, "10"])
    assert.equal((await call("playtest", { scene: entity.scene, x: 0, z: 1, ticks })).isError, true);
  assert.equal(readFileSync(file, "utf8"), original);
});

test("Studio MCP rejects collisions, stale previews, ambiguous data and file substitutions", async t => {
  const file = fixture(t);
  const { call } = await client(t, file, "--write");
  const { revision } = (await call("list_scenes")).structuredContent;
  assert.equal((await call("preview_move", { ...move, x: 3, z: 2, revision })).isError, true);
  const { preview } = (await call("preview_move", { ...move, revision })).structuredContent;
  writeFileSync(file, original + " ");
  assert.equal((await call("commit", { preview, revision })).isError, true);
  assert.equal(readFileSync(file, "utf8"), original + " ");
  writeFileSync(file, original.replace("true", "9007199254740993"));
  const current = (await call("list_scenes")).structuredContent.revision;
  assert.equal((await call("preview_move", { ...move, revision: current })).isError, true);
  const outside = file + ".other";
  renameSync(file, outside);
  writeFileSync(outside, original);
  for (const link of [symlinkSync, linkSync]) {
    link(outside, file);
    assert.equal((await call("list_scenes")).isError, true);
    assert.equal((await call("commit", { preview, revision })).isError, true);
    assert.equal(spawnSync(process.execPath, [bin, file], { timeout: 5000 }).status, 1);
    rmSync(file);
  }
  assert.equal(readFileSync(outside, "utf8"), original);
});

test("Studio MCP rejects malformed transport and invalid exports without edits", t => {
  const file = fixture(t);
  const run = (input: string, ...flags: string[]) =>
    spawnSync(process.execPath, [bin, file, ...flags], { encoding: "utf8", input, timeout: 5000 });
  const result = run('bad JSON\n{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n');
  assert.equal(result.status, 0);
  assert.deepEqual(
    result.stdout
      .trim()
      .split("\n")
      .map(line => JSON.parse(line).error.code),
    [-32700, -32600],
  );
  assert.equal(run("a".repeat(65537)).status, 1);
  assert.equal(run("", "--write", "other.json").status, 1);
  for (const data of ["{", "{}", Buffer.from([255]), " ".repeat(4 * 1024 * 1024 + 1)]) {
    writeFileSync(file, data);
    assert.equal(run("", "--write").status, 1);
    assert.deepEqual(readFileSync(file), Buffer.from(data));
  }
});

test("Studio MCP binds previews to their session and undo to the committed bytes", async t => {
  const file = fixture(t);
  const { call } = await client(t, file, "--write");
  const other = await client(t, file, "--write");
  const { revision } = (await call("validate_project")).structuredContent;
  const plan = async () => (await call("preview_move", { revision, ...move })).structuredContent.preview;
  const first = await plan();
  const preview = await plan();
  assert.equal((await call("commit", { revision, preview: first })).isError, true);
  assert.equal((await other.call("commit", { revision, preview })).isError, true);
  const commit = (await call("commit", { revision, preview })).structuredContent;
  const external = readFileSync(file, "utf8") + " ";
  writeFileSync(file, external);
  const current = (await call("validate_project")).structuredContent;
  assert.equal((await call("undo", commit)).isError, true);
  assert.equal((await call("undo", current)).isError, true);
  assert.equal(readFileSync(file, "utf8"), external);
});

test("MCP follows contact gates and previews the whole group without losing exit metadata", async t => {
  const file = fixture(t);
  const first = structuredClone(project.levels[0]);
  assert(first);
  first.exits = [{ x: 9, z: 11, condition: "touch", destination: "next", spawn: 1 }];
  const [a, b] = first.objects;
  assert(a && b);
  a.group = b.group = "pair";
  Object.assign(a, { role: "dynamic", joint: "hinge", anchorX: 1, anchorZ: -1, limit: 35 });
  const next = { ...first, id: "next", exits: undefined };
  const text = JSON.stringify({ ...project, levels: [first, next] });
  writeFileSync(file, text);
  const { call } = await client(t, file, "--write");
  const { revision, scene } = (await call("playtest", { scene: first.id, x: 0, z: -1, ticks: 4 }))
    .structuredContent;
  assert.equal(scene, "next");
  const plan = (await call("preview_move", { ...entity, revision, x: 7, z: 4 })).structuredContent;
  assert.deepEqual(
    plan.changes.map((c: { index: number }) => c.index),
    [0, 1],
  );
  const committed = await call("commit", { revision, preview: plan.preview });
  assert(!committed.isError);
  const actual = JSON.parse(readFileSync(file, "utf8"));
  assert.deepEqual(actual.levels[0].exits, first.exits);
  assert.deepEqual(actual.levels[0].objects[0], { ...a, x: 7, z: 4 });
  assert.equal(actual.levels[0].objects[1].x, 8);
  assert(!(await call("playtest", { scene: first.id, x: 0, z: -1, ticks: 4 })).isError);
  assert.equal(actual.levels[0].objects[1].z, 3);
  assert.equal(actual.levels[1].objects[1].z, 2);
});

test("a parent component after a symlink cannot redirect project selection", t => {
  const file = fixture(t);
  const root = dirname(file);
  const other = join(root, "other");
  mkdirSync(join(other, "sub"), { recursive: true });
  writeFileSync(join(other, "project.json"), JSON.stringify(sample));
  symlinkSync(join(other, "sub"), join(root, "link"));
  const child = spawnSync(process.execPath, [bin, root + "/link/../project.json", "--write"], {
    input: "",
    timeout: 5000,
  });
  assert.equal(child.status, 1);
});

test("a directory lock prevents commits without consuming a preview", async t => {
  const file = fixture(t);
  const { call } = await client(t, file, "--write");
  const { revision } = (await call("list_scenes")).structuredContent;
  const { preview } = (await call("preview_move", { ...move, revision })).structuredContent;
  const lock = join(dirname(file), ".simwren-studio.lock");
  writeFileSync(lock, "owned");
  assert((await call("commit", { revision, preview })).isError);
  assert.equal(readFileSync(lock, "utf8"), "owned");
  assert.equal(readFileSync(file, "utf8"), original);
  rmSync(lock);
  assert((await call("commit", { revision, preview })).structuredContent.revision !== revision);
});

test("a protocol revision that requires batch support negotiates a supported alternative", t => {
  const file = fixture(t);
  const message = {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-03-26", clientInfo: { name: "test", version: "1" }, capabilities: {} },
  };
  const result = spawnSync(process.execPath, [bin, file], {
    input: JSON.stringify(message) + "\n",
    encoding: "utf8",
    timeout: 5000,
  });
  assert.equal(JSON.parse(result.stdout).result.protocolVersion, "2025-11-25");
});

test("a failed flush leaves the project intact and releases the lock", t => {
  const file = fixture(t);
  const script = `
 import fs from 'node:fs';
 import {syncBuiltinESMExports} from 'node:module';
 import {session} from './dist/examples/studio/mcp-project.js';
 import assert from 'node:assert/strict';
 process.chdir(process.argv[1]);
 fs.fsyncSync=()=>{throw new Error("simulated flush failure")};
 syncBuiltinESMExports();
 const api=session("project.json",true);
 const {revision}=api.call("list_scenes",{});
 const {preview}=api.call("preview_move",{scene:"level-1",index:0,x:4,z:3,revision});
 assert.throws(()=>api.call("commit",{revision,preview}),/simulated flush failure/);
 assert(!fs.existsSync(".simwren-studio.lock"));
 `;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", script, dirname(file)], {
    timeout: 5000,
    encoding: "utf8",
  });
  assert.equal(child.status, 0, child.stderr);
  assert.equal(readFileSync(file, "utf8"), original);
});

test("local requests preview, reject, accept and undo through the same MCP session", async t => {
  const file = fixture(t);
  const { call } = await client(t, file, "--write");
  const { revision } = (await call("list_scenes")).structuredContent;
  const preview = async (request: string) =>
    (await call("preview_request", { revision, request })).structuredContent;
  const placement = await preview("Place a pine at 4, 3 in Sunrise Grove");
  assert.equal(placement.valid, true);
  assert.deepEqual(placement.affectedAssets, ["pine"]);
  assert.deepEqual(placement.changes, [
    { index: sample.objects.length, before: null, after: { asset: "pine", x: 4, z: 3 } },
  ]);
  assert.equal(readFileSync(file, "utf8"), original);
  const token = { revision, preview: placement.preview };
  assert.equal((await call("reject", token)).structuredContent.rejected, true);
  assert.equal((await call("commit", token)).isError, true);
  assert.equal(readFileSync(file, "utf8"), original);

  const accepted = await preview("Add a pine at 4,3");
  const added = (await call("commit", { revision, preview: accepted.preview })).structuredContent;
  const withPine = JSON.parse(original);
  withPine.levels[0].objects.push({ asset: "pine", x: 4, z: 3 });
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), withPine);
  await call("undo", { revision: added.revision });
  assert.equal(readFileSync(file, "utf8"), original);

  const move = await preview("Move the pine at 2,3 to 4,3 in #level-1");
  assert.deepEqual(move.changes, [
    { index: 0, before: sample.objects[0], after: { asset: "pine", x: 4, z: 3 } },
  ]);
  const plan = await preview("Make the pine at 2,3 a switch on channel 2");
  assert.equal((await call("commit", { revision, preview: move.preview })).isError, true);
  assert.deepEqual(plan.after, { ...sample.objects[0], role: "switch", channel: 2 });
  const next = (await call("commit", { revision, preview: plan.preview })).structuredContent.revision;
  const expected = JSON.parse(original);
  Object.assign(expected.levels[0].objects[0], plan.after);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), expected);
  assert.equal((await call("undo", { revision: next })).structuredContent.revision, revision);
  assert.equal(readFileSync(file, "utf8"), original);
});

test("local requests require unambiguous scenes and objects and validate the entire draft", async t => {
  const file = fixture(t);
  const source = JSON.parse(original);
  source.levels.push({ ...source.levels[0], id: "other" });
  const text = JSON.stringify(source);
  writeFileSync(file, text);
  const { call } = await client(t, file, "--write");
  const { revision } = (await call("list_scenes")).structuredContent;
  const preview = (request: string) => call("preview_request", { revision, request });
  for (const request of ["place pine at 4,3", "place pine at 4,3 in Sunrise Grove"]) {
    const result = await preview(request);
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /#level-1, #other/);
  }
  assert.match((await preview("move pine to 4,3 in #other")).content[0].text, /pine at 2,3/);
  for (const command of [
    "place pine at 2,3",
    "place oak at 999,3",
    "add ghost at 4,3",
    "move pine at 2,3 to 3,2",
    "make pine a door on channel 2",
    "make pine at 2,3 a switch on channel 9",
    "make pine at 2,3 an objective on channel 2",
    "place oak at 4,3 and delete pine",
  ]) {
    assert.equal((await preview(command + " in #other")).isError, true, command);
  }
  assert.equal(readFileSync(file, "utf8"), text);
  const plan = (await preview("add an oak at 4,3 in #other")).structuredContent;
  assert.equal(plan.scene, "other");
  writeFileSync(file, text + " ");
  assert.equal((await call("commit", { revision, preview: plan.preview })).isError, true);
  assert.equal((await preview("place pine at 4,3 in #other")).isError, true);
  assert.equal(readFileSync(file, "utf8"), text + " ");
});

test("local moves report every affected group asset and preserve standalone levels", async t => {
  const file = fixture(t);
  const source = structuredClone(sample);
  for (const obj of source.objects)
    if (obj.x === 2 && [3, 4].includes(obj.z)) {
      obj.group = "pair";
      obj.objectId = "treePair_" + obj.z;
    }
  writeFileSync(file, JSON.stringify(source));
  const { call } = await client(t, file, "--write");
  const { revision } = (await call("list_scenes")).structuredContent;
  const plan = (await call("preview_request", { revision, request: "move pine at 2,3 to 1,3" }))
    .structuredContent;
  assert.deepEqual(plan.affectedAssets, ["pine", "rock"]);
  assert.equal(plan.changes.length, 2);
  await call("commit", { revision, preview: plan.preview });
  for (const obj of source.objects) if (obj.group) obj.x = 1;
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), source);
});

test("local edits preserve lift travel only on channel changes and isolate prefab overrides", async t => {
  const file = fixture(t);
  const source = JSON.parse(original);
  const scene = source.levels[0];
  Object.assign(scene.objects.at(-3), { elevation: 0, joint: "hinge", anchorX: -1, anchorZ: -4, limit: 45 });
  scene.objects.at(-1).elevation = 3;
  source.prefabs = [{ name: "Tree", objects: [{ asset: "pine", x: 2, z: 3 }] }];
  scene.instances = ["first", "second"].map((group, i) => {
    scene.objects[i].group = group;
    return { group, name: "Tree", overrides: [[]] };
  });
  writeFileSync(file, JSON.stringify(source));
  const { call } = await client(t, file, "--write");
  const { revision } = (await call("list_scenes")).structuredContent;
  const preview = async (request: string) =>
    (await call("preview_request", { request, revision })).structuredContent;
  const lift = await preview("make crate at 12,10 a lift on channel 2");
  assert.equal(lift.after.elevation, 2);
  assert.equal(lift.before.joint, "hinge");
  assert.equal(lift.after.joint, undefined);
  assert.equal(lift.after.anchorX, undefined);
  assert.equal((await preview("make crate at 16,6 a lift on channel 2")).after.elevation, 3);
  assert.equal((await preview("make pine at 2,3 a trigger on channel 2")).after.role, "trigger");
  const plan = await preview("make pine at 2,3 a door on channel 2");
  assert.deepEqual(plan.prefabOverride, { group: "first", member: 0, added: ["role", "channel"] });
  assert.equal((await call("preview_request", { request: "move pine to 4,3", revision })).isError, true);
  await call("commit", { revision, preview: plan.preview });
  Object.assign(scene.objects[0], { role: "door", channel: 2 });
  scene.instances[0].overrides[0] = ["role", "channel"];
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), source);
});

test("trimmed scene names require exact IDs and rejection survives a stale file", async t => {
  const file = fixture(t);
  const source = JSON.parse(original);
  source.levels.push({ ...source.levels[0], name: " Sunrise Grove ", id: "other" });
  const text = JSON.stringify(source);
  writeFileSync(file, text);
  const { call } = await client(t, file, "--write");
  const { revision } = (await call("list_scenes")).structuredContent;
  const preview = (name: string) =>
    call("preview_request", { revision, request: "place pine at 4,3 in " + name });
  assert.equal((await preview("Sunrise Grove ")).isError, true);
  for (const id of ["other", "level-1"]) {
    const plan = (await preview("#" + id)).structuredContent;
    assert.equal(plan.scene, id);
    const args = { revision, preview: plan.preview };
    writeFileSync(file, text + " ");
    assert.equal((await call("reject", args)).structuredContent.rejected, true);
    writeFileSync(file, text);
    assert.equal((await call("commit", args)).isError, true);
  }
});

test("Studio MCP rejects a group move that would hand a rule to another switch", async t => {
  const file = fixture(t);
  const [level] = project.levels;
  const toggle = { asset: "crate", role: "switch", group: "gate" };
  const on = { role: "switch", x: 9, z: 10, active: true };
  writeFileSync(
    file,
    JSON.stringify(
      parseProject({
        ...project,
        levels: [
          {
            ...level,
            objects: [
              { ...toggle, x: 9, z: 10, channel: 1 },
              { ...toggle, x: 7, z: 10, channel: 2 },
            ],
            rules: { variables: [], handlers: [{ on, conditions: [], actions: [{ outcome: "win" }] }] },
          },
        ],
      }),
    ),
  );
  const { call } = await client(t, file, "--write");
  const { revision } = (await call("list_scenes")).structuredContent;
  const result = await call("preview_move", { ...entity, revision, x: 11, z: 10 });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /Rule 1 needs the switch at 9, 10/);
});
