import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs, {
  existsSync,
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
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { basename, join, dirname, resolve } from "node:path";
import { createInterface } from "node:readline";
import test, { type TestContext } from "node:test";
import { session } from "../examples/studio/mcp-project.ts";
import { sample } from "../examples/studio/sample.ts";
import { parseProject } from "../src/project3d.ts";
import { scan } from "./guides.ts";

const root = process.cwd();
const bin = resolve("dist/examples/studio/mcp.js");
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
  const deadline = setTimeout(() => child.kill(), 60_000);
  t.after(() => clearTimeout(deadline));
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let id = 0;
  const send = (text: string) => child.stdin.write(text);
  async function read(request = "this request") {
    const { value } = await lines.next();
    assert(value, `The MCP server ended or took more than 60 seconds before its response to ${request}.`);
    return JSON.parse(value);
  }
  async function request(method: string, params: unknown = {}) {
    send(JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) + "\n");
    const response = await read(method);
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
  return { call, request, send, read, names: list.result.tools.map((tool: { name: string }) => tool.name) };
}

/** The writable tools without a server process. Results have the shape that the server sends. */
function local(t: TestContext, file: string) {
  t.after(() => process.chdir(root));
  process.chdir(dirname(file));
  const project = session(basename(file), true);
  function result(name: string, args: Record<string, unknown>) {
    try {
      return { structuredContent: project.call(name, args) };
    } catch (error) {
      return { isError: true, content: [{ text: String(error) }] };
    }
  }
  return async (name: string, args: Record<string, unknown> = {}) =>
    JSON.parse(JSON.stringify(result(name, args)));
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

test("an oversized request gets an error and keeps the undo record", { timeout: 60_000 }, async t => {
  const file = fixture(t);
  const { call, send, read } = await client(t, file, "--write");
  const { revision } = (await call("list_scenes")).structuredContent;
  const { preview } = (await call("preview_move", { ...move, revision })).structuredContent;
  const next = (await call("commit", { revision, preview })).structuredContent.revision;
  // The largest valid line still gets an answer. One more byte is too many.
  const ping = (bytes: number) => {
    const text = '{"jsonrpc":"2.0","id":"big","method":"ping"}';
    return text + " ".repeat(bytes - text.length) + "\n";
  };
  send(ping(65536));
  assert.equal((await read()).id, "big");
  for (const bytes of [65537, 200_000]) {
    send(ping(bytes));
    const { id, error } = await read();
    assert.equal(id, null);
    assert.equal(error.code, -32600);
    assert.match(error.message, /64 KiB/);
  }
  assert.equal((await call("undo", { revision: next })).structuredContent.revision, revision);
  assert.equal(readFileSync(file, "utf8"), original);
});

test("Studio MCP rejects malformed arguments and defaults to read-only", async t => {
  const file = fixture(t);
  const { call, request, names } = await client(t, file);
  assert.deepEqual(names, [
    "list_scenes",
    "list_assets",
    "inspect_entity",
    "validate_project",
    "playtest",
    "inspect_scene",
    "playtest_moves",
  ]);
  for (const name of [
    "preview_scene",
    "preview_request",
    "reject",
    "preview_move",
    "commit",
    "undo",
    "unknown",
  ])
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
  const call = local(t, file);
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
    assert.throws(() => session(basename(file), false));
    rmSync(file);
  }
  assert.equal(readFileSync(outside, "utf8"), original);
});

test("Studio MCP rejects malformed transport and invalid exports without edits", t => {
  const file = fixture(t);
  const run = (input: string, ...flags: string[]) =>
    spawnSync(process.execPath, [bin, file, ...flags], { encoding: "utf8", input, timeout: 30_000 });
  const initialize = {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-03-26", clientInfo: { name: "test", version: "1" }, capabilities: {} },
  };
  const result = run(
    `bad JSON\n{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n${JSON.stringify(initialize)}\n`,
  );
  assert.equal(result.status, 0);
  const [parse, early, ready] = result.stdout
    .trim()
    .split("\n")
    .map(line => JSON.parse(line));
  assert.deepEqual([parse.error.code, early.error.code], [-32700, -32600]);
  // The requested protocol revision needs batches, so the server offers another one.
  assert.equal(ready.result.protocolVersion, "2025-11-25");
  assert.equal(run("", "--write", "other.json").status, 1);
  for (const data of ["{", "{}", Buffer.from([255]), " ".repeat(4 * 1024 * 1024 + 1)]) {
    writeFileSync(file, data);
    assert.throws(() => session(file, true));
    assert.deepEqual(readFileSync(file), Buffer.from(data));
  }
  assert.equal(run("", "--write").status, 1);
});

test("Studio MCP binds previews to their session and undo to the committed bytes", async t => {
  const file = fixture(t);
  const call = local(t, file);
  const other = local(t, file);
  const { revision } = (await call("validate_project")).structuredContent;
  const plan = async () => (await call("preview_move", { revision, ...move })).structuredContent.preview;
  const first = await plan();
  const preview = await plan();
  assert.equal((await call("commit", { revision, preview: first })).isError, true);
  assert.equal((await other("commit", { revision, preview })).isError, true);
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
  const call = local(t, file);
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

test("a linked directory or a parent component after it cannot redirect project selection", t => {
  const file = fixture(t);
  const root = dirname(file);
  const other = join(root, "other");
  mkdirSync(join(other, "sub"), { recursive: true });
  writeFileSync(join(other, "project.json"), JSON.stringify(sample));
  symlinkSync(join(other, "sub"), join(root, "link"));
  symlinkSync(other, join(root, "alias"));
  for (const path of ["/link/../project.json", "/alias/project.json"]) {
    const child = spawnSync(process.execPath, [bin, root + path, "--write"], { input: "", timeout: 30_000 });
    assert.equal(child.status, 1, path);
  }
});

test("a directory lock prevents commits without consuming a preview", async t => {
  const file = fixture(t);
  const call = local(t, file);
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

test("a failed flush leaves the project intact and releases the lock", async t => {
  const file = fixture(t);
  const call = local(t, file);
  const { revision } = (await call("list_scenes")).structuredContent;
  const { preview } = (await call("preview_move", { ...move, revision })).structuredContent;
  const flush = t.mock.method(fs, "fsyncSync", () => {
    throw new Error("simulated flush failure");
  });
  t.after(() => {
    flush.mock.restore();
    syncBuiltinESMExports();
  });
  syncBuiltinESMExports();
  const failed = await call("commit", { revision, preview });
  assert.match(failed.content[0].text, /simulated flush failure/);
  assert(!existsSync(join(dirname(file), ".simwren-studio.lock")));
  assert.equal(readFileSync(file, "utf8"), original);
});

test("local requests preview, reject, accept and undo through the same MCP session", async t => {
  const file = fixture(t);
  const call = local(t, file);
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
  const call = local(t, file);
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
  const call = local(t, file);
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
  const call = local(t, file);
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
  const call = local(t, file);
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
  const call = local(t, file);
  const { revision } = (await call("list_scenes")).structuredContent;
  const result = await call("preview_move", { ...entity, revision, x: 11, z: 10 });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /Rule 1 needs the switch at 9, 10/);
});

const flat = sample.heights.map(row => row.map(() => 0));
/** Two flat levels. The first has extension fields that an edit must keep. */
function flatProject() {
  const source = JSON.parse(original);
  const level = source.levels[0];
  Object.assign(level, { heights: flat, objects: [], notes: { author: "keep" } });
  source.levels.push({ ...structuredClone(level), id: "second" });
  return source;
}
async function sceneSession(t: TestContext, source: unknown) {
  const file = fixture(t);
  const text = JSON.stringify(source, null, 2);
  writeFileSync(file, text);
  const { call } = await client(t, file, "--write");
  const { revision } = (await call("list_scenes")).structuredContent;
  const saved = () => JSON.parse(readFileSync(file, "utf8"));
  const preview = (args: object) => call("preview_scene", { revision, scene: "level-1", ...args });
  const refused = async (args: object, message: RegExp) => {
    const result = await preview(args);
    assert.equal(result.isError, true, JSON.stringify(args));
    assert.match(result.content[0].text, message);
  };
  return { file, text, call, revision, saved, preview, refused };
}

test("the level format in the package describes each scene field and a complete NPC", async t => {
  const guide = readFileSync("docs/sdk-studio.md", "utf8");
  const file = fixture(t);
  writeFileSync(file, JSON.stringify(flatProject()));
  const { call, request } = await client(t, file, "--write");
  const { tools } = (await request("tools/list")).result;
  const scene = tools.find((tool: { name: string }) => tool.name === "preview_scene").inputSchema.properties;
  for (const name of Object.keys(scene.set.properties))
    assert(guide.includes("`" + name + "`"), `docs/sdk-studio.md lacks ${name}`);
  const npc = scan("docs/sdk-studio.md", guide)
    .snippets.filter(snippet => snippet.language === "json" && snippet.code.includes('"behaviour"'))
    .map(snippet => JSON.parse(snippet.code))[0];
  assert(npc);
  for (const name of [npc, npc.tree, npc.tree.branches[0]].flatMap(Object.keys))
    assert(guide.includes("`" + name + "`"), `docs/sdk-studio.md lacks ${name}`);
  const { revision } = (await call("list_scenes")).structuredContent;
  const { structuredContent: plan } = await call("preview_scene", {
    revision,
    scene: "level-1",
    set: { npc },
  });
  assert(!(await call("commit", { revision, preview: plan.preview })).isError);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).levels[0].npc, npc);
});

test("the documented example turns a flat map into a level with two plates", async t => {
  const { snippets } = scan("docs/studio-mcp.md", readFileSync("docs/studio-mcp.md", "utf8"));
  const [edit, play] = snippets.filter(s => s.language === "json").map(s => JSON.parse(s.code));
  const source = flatProject();
  const { file, text, call, revision, saved } = await sceneSession(t, source);

  const { structuredContent: before } = await call("inspect_scene", { scene: edit.scene });
  assert.equal(before.start, "level-1");
  assert.deepEqual(before.scene, parseProject(source).levels[0]);
  assert(!JSON.stringify(before).includes("vertices"));

  const { structuredContent: plan } = await call("preview_scene", { ...edit, revision });
  assert.deepEqual(plan.changed, ["name", "objects", "gems", "spawns", "rules"]);
  const none = { exits: 0, panels: 0, branches: 0 };
  assert.deepEqual(plan.before, { ...none, objects: 0, gems: 5, rules: 0 });
  assert.deepEqual(plan.after, { ...none, objects: 2, gems: 0, rules: 3 });
  assert.equal(readFileSync(file, "utf8"), text);
  const next = (await call("commit", { revision, preview: plan.preview })).structuredContent.revision;
  Object.assign(source.levels[0], edit.set);
  assert.deepEqual(saved(), source);

  const { structuredContent: result } = await call("playtest_moves", play);
  assert.equal(result.won, true);
  assert.equal(result.lost, false);
  assert(result.ticks > 12 && result.ticks <= 24);
  assert.equal(result.players.length, 2);
  assert.deepEqual(result.fired, [{ scene: "level-1", rule: 1, tick: result.ticks, count: 1 }]);
  // One player alone cannot win.
  const solo = { scene: "level-1", moves: play.moves.slice(0, 1) };
  assert.equal((await call("playtest_moves", solo)).structuredContent.won, false);

  assert.equal((await call("undo", { revision: next })).structuredContent.revision, revision);
  assert.equal(readFileSync(file, "utf8"), text);
});

test("preview_scene refuses bad fields and keeps the last good draft", async t => {
  const { file, text, call, revision, preview, refused } = await sceneSession(t, flatProject());
  const good = (await preview({ set: { name: "Draft" } })).structuredContent;
  const win = [{ outcome: "win" }];
  const rule = (on: object) => ({
    rules: { variables: [], handlers: [{ on, conditions: [], actions: win }] },
  });
  await refused({ set: { id: "other" } }, /Unknown field "id" in set/);
  await refused({ set: { assets: [] } }, /Unknown field "assets" in set/);
  await refused({ set: JSON.parse('{"__proto__":{}}') }, /Unknown field "__proto__" in set/);
  await refused({ set: { constructor: 1 } }, /Unknown field "constructor" in set/);
  await refused({ set: { gems: [{ x: 3, z: 3, y: 1 }] } }, /Unknown field "y" in set.gems\[0\]/);
  await refused({ set: { gems: [{ x: 3 }] } }, /Missing field z in set.gems\[0\]/);
  await refused(
    { set: { objects: [{ asset: "crate", x: 3, z: 3, chanel: 1 }] } },
    /Unknown field set.objects\[0\].chanel/,
  );
  // The parser refuses these keys too, but it does not give the path.
  const extra = JSON.parse('{"__proto__":1}');
  const on = { seconds: 5 };
  const handler = { on, conditions: [], actions: win };
  const rules = (...handlers: object[]) => ({ rules: { variables: [], handlers } });
  const exit = { x: 3, z: 3, condition: "touch", destination: "second", spawn: 0 };
  const card = { layout: "Menu", text: "Hi", page: "", when: "", buttons: [] };
  const button = { label: "Go", page: "start", item: "" };
  const branch = { id: "a", from: "start", choice: "Go", objective: "Go", when: "", reward: "" };
  const quest = { scope: "shared", objective: "Go", branches: [{ ...branch, prize: 1 }] };
  const action = { outcome: "win", delay: 1 };
  const protoAction = Object.defineProperty({ outcome: "win" }, "__proto__", { value: 1, enumerable: true });
  for (const [set, key, path] of [
    [rules(handler, { ...handler, actions: [action] }), "delay", "set.rules.handlers[1].actions[0]"],
    [rules({ ...handler, actions: [protoAction] }), "__proto__", "set.rules.handlers[0].actions[0]"],
    [rules({ ...handler, on: { ...on, repeat: true } }), "repeat", "set.rules.handlers[0].on"],
    [rules({ ...handler, conditions: [extra] }), "__proto__", "set.rules.handlers[0].conditions[0]"],
    [{ exits: [{ ...exit, locked: true }] }, "locked", "set.exits[0]"],
    [{ panels: [{ ...card, buttons: [{ ...button, icon: 1 }] }] }, "icon", "set.panels[0].buttons[0]"],
    [{ quest }, "prize", "set.quest.branches[0]"],
  ] as const) {
    const result = await preview({ set });
    assert.equal(result.isError, true);
    const { text } = result.content[0];
    assert(text.startsWith(`Unknown field "${key}" in ${path}. `), text);
  }
  await refused({ set: { heights: flat.slice(1) } }, /Invalid value at set.heights/);
  await refused({ set: { heights: flat.map(row => row.map(() => 4)) } }, /set.heights\[0\]\[0\]/);
  await refused({ set: { heights: flat.map(row => row.map(() => 0.1)) } }, /0.25 m steps/);
  await refused({ set: { npc: null } }, /Invalid value at set.npc/);
  await refused({ set: { objects: [{ asset: "ghost", x: 3, z: 3 }] } }, /Unknown asset/);
  await refused({ set: rule({ gems: 9 }) }, /Rule 1 needs 9 gems, but the level has 5/);
  await refused({ set: rule({ caught: true }) }, /Rule 1 needs an NPC/);
  await refused({ set: {}, remove: ["heights"] }, /Invalid value at remove\[0\]/);
  await refused({ set: {}, remove: ["npc"] }, /Scene unchanged/);
  await refused({ set: { panels: [] }, remove: ["panels"] }, /set and remove panels/);
  await refused({ set: [] }, /invalid arguments/);
  await refused({ set: {}, path: "/tmp/other.json" }, /invalid arguments/);
  await refused({ revision: "0".repeat(64), set: { name: "Late" } }, /Stale project revision/);
  assert.equal(readFileSync(file, "utf8"), text);
  assert(!(await call("commit", { revision, preview: good.preview })).isError);
  assert.equal((await preview({ set: { name: "Late" } })).isError, true);
});

test("preview_scene adds a level, links it and removes optional fields", async t => {
  const source = flatProject();
  const { call, saved, refused, ...first } = await sceneSession(t, source);
  let { revision } = first;
  const apply = async (args: object) => {
    const plan = (await call("preview_scene", { revision, ...args })).structuredContent;
    revision = (await call("commit", { revision, preview: plan.preview })).structuredContent.revision;
    return plan;
  };
  const { name, spawns, gems } = sample;
  const set = { name, spawns, gems, objects: [], heights: flat };
  await refused({ scene: "third", set: { name, spawns } }, /also set heights, objects, gems/);
  const added = await apply({ scene: "third", set });
  assert.equal(added.before, null);
  assert.equal(added.after.gems, gems.length);
  source.levels.push({ id: "third", ...set });
  assert.deepEqual(saved(), source);

  // An equal value is no change and keeps its source.
  const exits = [{ x: 9, z: 10, condition: "touch", destination: "third", spawn: 0 }];
  const npc = { x: 4, z: 14, behaviour: "idle", waypoints: [] };
  const plan = await apply({ scene: "level-1", set: { exits, npc, name } });
  assert.deepEqual(plan.changed, ["exits", "npc"]);
  Object.assign(source.levels[0], { exits, npc });
  assert.deepEqual(saved(), source);
  const north = { x: 0, z: -1 };
  const moves = [
    { first: null, second: null, ticks: 5 },
    { first: north, second: null, ticks: 20 },
  ];
  const { structuredContent: run } = await call("playtest_moves", { scene: "level-1", moves });
  assert.equal(run.scene, "third");
  assert.equal(run.ticks, 25);

  assert.deepEqual((await apply({ scene: "level-1", set: {}, remove: ["npc"] })).changed, ["npc"]);
  delete source.levels[0].npc;
  assert.deepEqual(saved(), source);
});

test("preview_scene edits a standalone level but cannot add one to it", async t => {
  const source = { ...sample, metadata: "keep" };
  const { call, revision, saved, preview, refused } = await sceneSession(t, source);
  const { name, spawns, gems, objects, heights } = sample;
  await refused(
    { scene: "second", set: { name, spawns, gems, objects, heights } },
    /single level, level-1, and cannot take another/,
  );
  const plan = (await preview({ set: { name: "Alone" } })).structuredContent;
  await call("commit", { revision, preview: plan.preview });
  assert.deepEqual(saved(), { ...source, name: "Alone" });
});

test("preview_scene keeps linked prefabs intact", async t => {
  const source = flatProject();
  const [level] = source.levels;
  const tree = { asset: "pine", x: 3, z: 3 };
  source.prefabs = [{ name: "Pair", objects: [tree, { ...tree, x: 5 }] }];
  level.objects = [
    { ...tree, group: "a" },
    { ...tree, x: 5, group: "a" },
  ];
  level.instances = [{ group: "a", name: "Pair", overrides: [[], []] }];
  const { call, revision, saved, preview, refused } = await sceneSession(t, source);
  const [one, two] = level.objects;
  await refused({ set: { objects: [one] } }, /Incomplete prefab instance/);
  await refused({ set: { objects: [one, { ...two, z: 4 }] } }, /Prefab mismatch in a/);
  await refused({ set: { instances: [] } }, /Unknown field "instances" in set/);
  // A move of the whole group with one more object is correct.
  const objects = [
    { ...one, z: 6 },
    { ...two, z: 6 },
    { asset: "crate", x: 9, z: 6 },
  ];
  const plan = (await preview({ set: { objects } })).structuredContent;
  assert(!(await call("commit", { revision, preview: plan.preview })).isError);
  level.objects = objects;
  assert.deepEqual(saved(), source);
});

test("playtest_moves checks its limits and reports the first tick of each rule", async t => {
  const source = flatProject();
  const [level] = source.levels;
  const on = (event: object, action: object) => ({ on: event, conditions: [], actions: [action] });
  level.npc = { x: 14, z: 12, behaviour: "idle", waypoints: [] };
  level.rules = {
    variables: [{ name: "hits", initial: 0 }],
    handlers: [
      on({ caught: true }, { add: "hits", amount: 1 }),
      on({ seconds: 5 }, { outcome: "loss" }),
      on({ gems: 5 }, { outcome: "win" }),
    ],
  };
  const file = fixture(t);
  writeFileSync(file, JSON.stringify(source));
  const { call } = await client(t, file);
  const play = (moves: unknown, scene = "level-1") => call("playtest_moves", { scene, moves });
  const east = { x: 1, z: 0 };
  const run = { first: null, second: null, ticks: 1 };
  for (const moves of [
    [],
    {},
    Array(65).fill(run),
    [{ ...run, ticks: 0 }],
    [{ ...run, ticks: 1.5 }],
    [{ ...run, first: { x: 2, z: 0 } }],
    [{ ...run, first: { x: 1 } }],
    [{ ...run, first: "retry" }],
    [{ first: null, ticks: 1 }],
    [{ ...run, third: null }],
    [run, { ...run, ticks: 2000 }],
  ])
    assert.equal((await play(moves)).isError, true, JSON.stringify(moves));
  assert.equal((await play([run], "missing")).isError, true);
  assert.equal((await play([{ ...run, ticks: 2000 }])).structuredContent.ticks, 2000);

  // The second player walks past the NPC three times. The timer then ends the match.
  const { structuredContent: result } = await play([
    { first: null, second: east, ticks: 20 },
    { first: null, second: { x: -1, z: 0 }, ticks: 20 },
    { first: null, second: east, ticks: 20 },
    { first: null, second: null, ticks: 1000 },
  ]);
  assert.equal(result.lost, true);
  assert.equal(result.won, false);
  const [caught, timer] = result.fired;
  assert.equal(result.fired.length, 2);
  assert.equal(caught.rule, 0);
  assert.equal(caught.count, 3);
  assert(caught.tick <= 20);
  assert.deepEqual(timer, { scene: "level-1", rule: 1, tick: result.ticks, count: 1 });
  assert.equal(readFileSync(file, "utf8"), JSON.stringify(source));
});

test("an empty list clears the exits and undo restores them", async t => {
  const source = flatProject();
  const [level] = source.levels;
  level.exits = [{ x: 9, z: 10, condition: "touch", destination: "second", spawn: 0 }];
  const { file, text, call, revision, saved, preview, refused } = await sceneSession(t, source);
  const plan = (await preview({ set: { exits: [] } })).structuredContent;
  assert.deepEqual(plan.changed, ["exits"]);
  assert.equal(plan.before.exits, 1);
  assert.equal(plan.after.exits, 0);
  const next = (await call("commit", { revision, preview: plan.preview })).structuredContent.revision;
  level.exits = [];
  assert.deepEqual(saved(), source);
  await refused({ revision: next, set: { exits: [] } }, /Scene unchanged/);
  assert.equal((await call("undo", { revision: next })).structuredContent.revision, revision);
  assert.equal(readFileSync(file, "utf8"), text);
  // Other empty lists are values that the parser keeps or refuses.
  await refused({ set: { panels: [] } }, /panels|entries/);
  await refused({ set: { rules: { variables: [], handlers: [] } } }, /rules entries/);
  const npc = { x: 4, z: 14, behaviour: "idle", waypoints: [] };
  const mixed = (await preview({ set: { npc, exits: [], objects: [] } })).structuredContent;
  assert.deepEqual(mixed.changed, ["exits", "npc"]);
});
