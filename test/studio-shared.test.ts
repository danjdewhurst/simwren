import assert from "node:assert/strict";
import { once } from "node:events";
import { connect, createServer } from "node:net";
import { randomUUID } from "node:crypto";
import { test, type TestContext } from "node:test";
import { sample } from "../examples/studio/sample.ts";
import { createStudioHost, parseMembers } from "../examples/studio/serve.ts";
import { join } from "../examples/studio/shared.ts";
import { parseProject, type Project } from "../src/project3d.ts";

test("shared Studio authenticates edits, detects stale deletes and isolates author history", async t => {
  const members = ["A", "B", "V"].map(name => ({
    name,
    token: name.repeat(32),
    role: name === "V" ? "viewer" : "editor",
  }));
  const { server, sockets } = createStudioHost(undefined, members);
  t.after(() => {
    sockets.close();
    server.close();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const url = "http://127.0.0.1:" + address.port + "/sync";
  function send(name: string, data: unknown, origin = new URL(url).origin) {
    return fetch(url, {
      method: "POST",
      headers: { Authorization: "Bearer " + name.repeat(32), Origin: origin },
      body: JSON.stringify(data),
    });
  }
  async function sync(name: string, data: unknown = {}) {
    const response = await send(name, data);
    assert.equal(response.status, 200);
    return (await response.json()) as {
      project: Project;
      revision: string;
      owner: string;
      conflict: boolean;
      blocked: boolean;
      superseded: boolean;
      session: string;
      people: { name: string; selection: string }[];
    };
  }
  const start = await sync("A", { selection: { level: "level-1", x: 2, z: 3 } });
  assert.equal((await sync("B")).people[0]?.selection, "Sunrise Grove · X 2 Z 3");
  const edit = (base: string, project: Project) => ({ base, action: "edit", project, id: randomUUID() });
  const history = (base: string, action = "undo") => ({ base, action, id: randomUUID() });
  const a = parseProject(start.project);
  const scene = a.levels[0];
  assert(scene);
  const first = scene.objects[0];
  assert(first);
  first.scale = 1.5;
  const write = edit(start.revision, a);
  assert.equal((await fetch(url, { method: "POST", body: "{}" })).status, 403);
  assert.equal((await send("X", {})).status, 403);
  assert.equal((await send("A", write, "https://example.org")).status, 403);
  assert.equal((await send("V", { ...write, role: "editor" })).status, 403);
  assert.equal((await send("V", history(start.revision))).status, 403);
  assert.equal((await send("A", { ...write, project: {} })).status, 400);
  const one = await sync("A", write);
  const duplicate = await sync("A", write);
  assert.equal(duplicate.revision, one.revision);
  assert.equal(duplicate.conflict, false);
  assert.equal(duplicate.superseded, false);
  // The author of an accepted edit has the project. A large reply would only delay the confirmation.
  assert.equal(one.project, undefined);
  assert.equal(duplicate.project, undefined);
  assert.equal(one.session, start.session);
  const b = parseProject(start.project);
  b.levels[0]?.objects.shift();
  const stale = await sync("B", edit(start.revision, b));
  assert(stale.conflict);
  assert.deepEqual(stale.project, a);
  const other = parseProject(a);
  other.levels[0]?.objects.splice(1, 1);
  const two = await sync("B", edit(one.revision, other));
  assert.equal(two.owner, "B");
  // The reply to A was lost. The retry must bring B's work, or A's next edit would drop it.
  const late = await sync("A", write);
  assert.equal(late.superseded, true);
  assert.equal(late.conflict, false);
  assert.equal(late.revision, two.revision);
  assert.deepEqual(late.project, other);
  const view = await sync("V", { selection: { level: "level-1", x: 2, z: 3 } });
  assert.match(view.people.find(p => p.name === "V")?.selection ?? "", /edited by A/);
  const request = history(two.revision);
  const undo = await sync("A", request);
  assert.equal(undo.project.levels[0]?.objects[0]?.scale, undefined);
  assert.equal(undo.project.levels[0]?.objects.length, scene.objects.length - 1);
  const renamed = parseProject(undo.project);
  const level = renamed.levels[0];
  assert(level);
  level.name = "Renamed";
  const newer = await sync("B", edit(undo.revision, renamed));
  const retry = await sync("A", request);
  assert.equal(retry.conflict, false);
  assert.equal(retry.revision, newer.revision);
  assert.deepEqual(retry.project, renamed);
  const reset = await sync("B", history(newer.revision));
  const redo = await sync("A", history(reset.revision, "redo"));
  assert.deepEqual(redo.project, other);
  const changed = parseProject(redo.project);
  const obj = changed.levels[0]?.objects[0];
  assert(obj);
  obj.scale = 1.25;
  const scaled = await sync("A", edit(redo.revision, changed));
  const ordered = await sync("B", history(scaled.revision));
  assert.deepEqual(ordered.project.levels[0]?.objects, [obj, ...scene.objects.slice(1)]);
  const restored = await sync("A", history(ordered.revision));
  assert.deepEqual(restored.project, a);
  const deleted = await sync("B", edit(restored.revision, b));
  assert((await sync("A", history(deleted.revision))).blocked);
  for (const name of ["A", "B", "V"]) assert.deepEqual(parseProject((await sync(name)).project), b);
  const replaced = await sync("B", edit(deleted.revision, a));
  assert((await sync("A", history(replaced.revision))).blocked);
  const named = parseProject(a);
  const firstLevel = named.levels[0];
  assert(firstLevel);
  firstLevel.name = "Another";
  const rename = await sync("A", edit(replaced.revision, named));
  const revert = await sync("B", edit(rename.revision, a));
  const again = await sync("B", edit(revert.revision, named));
  assert((await sync("A", history(again.revision))).blocked);
  const left = parseProject(named);
  left.levels[0]?.objects.shift();
  const removeFirst = await sync("A", edit(again.revision, left));
  const right = parseProject(left);
  right.levels[0]?.objects.splice(1, 1);
  const removeThird = await sync("B", edit(removeFirst.revision, right));
  const undoFirst = await sync("A", history(removeThird.revision));
  assert.equal(undoFirst.blocked, false);
  assert.deepEqual(
    undoFirst.project.levels[0]?.objects,
    named.levels[0]?.objects.filter((_, i) => i !== 2),
  );
});

/**
 * Run the timers of this process ten times as fast as real time. Each turn first reads the sockets and then passes
 * 10 ms. A busy machine makes the turns slower but passes no extra time, so it cannot expire a limit.
 */
function fastClock(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  // The mocked timers do not reach this limit, so a total limit on a request would keep real time and never expire.
  t.mock.method(AbortSignal, "timeout", (delay: number) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException("Timed out", "TimeoutError")), delay);
    return controller.signal;
  });
  const clock = setInterval(() => t.mock.timers.tick(10), 1);
  // Without this, a test that fails early never ends.
  t.after(() => clearInterval(clock));
}

/** Forward each direction at a fixed rate, like a home connection. */
async function slowLink(port: number, bytesPerSecond: number) {
  const link = createServer(client => {
    const host = connect(port, "127.0.0.1");
    const name = "Host: 127.0.0.1:" + port;
    for (const [from, to] of [
      [client, host],
      [host, client],
    ] as const) {
      from.on("data", chunk => {
        // A real tunnel keeps the port of the host, and the host checks it.
        const text = from === client ? chunk.toString("latin1").replace(/^Host: .*/im, name) : "";
        to.write(text ? Buffer.from(text, "latin1") : chunk);
        from.pause();
        setTimeout(() => from.resume(), (chunk.length / bytesPerSecond) * 1000);
      });
      from.on("close", () => to.destroy());
      from.on("error", () => to.destroy());
    }
  });
  link.listen(0, "127.0.0.1");
  await once(link, "listening");
  return link;
}

/** Give a copy of the project another name in each level. */
const renamed = (project: Project, name: string) =>
  parseProject({ ...project, levels: project.levels.map(level => ({ ...level, name })) });

/** Join as member A with only the page parts that the client uses. */
async function openTab(t: TestContext, port: number, busy = () => false) {
  fastClock(t);
  const nodes = new Map<string, Record<string, unknown>>();
  const el = (id: string) => {
    if (!nodes.has(id)) nodes.set(id, {});
    return nodes.get(id) as unknown as HTMLElement;
  };
  const { fetch } = globalThis;
  Object.assign(globalThis, {
    document: { getElementById: el },
    window: { addEventListener() {} },
    fetch: (path: string, init: RequestInit) => fetch("http://127.0.0.1:" + port + path, init),
  });
  const shared = await join("A".repeat(32), el);
  let local = shared.project;
  shared.start(
    () => ({ level: local.start }),
    busy,
    next => {
      local = next;
    },
    () => local,
    () => {},
  );
  t.after(async () => {
    // A denied request ends the polls.
    globalThis.fetch = async () => new Response(null, { status: 403 });
    while (!el("sync").textContent?.startsWith("Access denied")) {
      // The clock has stopped.
      t.mock.timers.tick(50);
      await new Promise(resolve => setImmediate(resolve));
    }
    Object.assign(globalThis, { document: undefined, window: undefined, fetch });
  });
  function edit(name: string) {
    local = renamed(local, name);
    shared.edit(local);
  }
  return { shared, el, edit };
}

test("a shared session opens and confirms a large edit on a slow link", async t => {
  const third = 1 / 3;
  const vertices = Array.from({ length: 2000 }, () => [third, 0, 0, 0, third, 0, 0, 0, third]).flat();
  const [mesh] = sample.assets;
  const meshes = Array.from({ length: 4 }, (_, i) => ({ ...mesh, id: "mesh" + i, vertices }));
  const project = parseProject({ ...sample, assets: [...sample.assets, ...meshes] });
  const size = JSON.stringify(project).length;
  const { server, sockets } = createStudioHost(project, [
    { name: "A", role: "editor", token: "A".repeat(32) },
  ]);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  // Each copy of the project takes more than five seconds.
  const link = await slowLink(address.port, size / 5.5);
  const bound = link.address();
  assert(bound && typeof bound === "object");
  t.after(() => {
    link.close();
    sockets.close();
    server.close();
    server.closeAllConnections();
  });

  const { shared, el, edit } = await openTab(t, bound.port);
  assert.equal(JSON.stringify(shared.project).length, size);
  edit("Renamed");
  const seen = new Set<unknown>();
  for (const end = Date.now() + 15000; !el("sync").textContent?.includes("Last edit by A"); ) {
    assert(Date.now() < end, [...seen].join(" / "));
    seen.add(el("sync").textContent);
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.deepEqual([...seen], ["Local edits pending"]);
});

test("a refused Undo does not hide waiting changes or a restarted host", async t => {
  const members = ["A", "B"].map(name => ({ name, role: "editor", token: name.repeat(32) }));
  let port = 0;
  async function serve() {
    const { server, sockets } = createStudioHost(undefined, members);
    server.listen(port, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert(address && typeof address === "object");
    ({ port } = address);
    return () => {
      sockets.close();
      server.close();
      server.closeAllConnections();
      return once(server, "close");
    };
  }
  let stop = await serve();
  t.after(() => stop());
  const { fetch } = globalThis;
  async function other(data: unknown = {}) {
    const response = await fetch("http://127.0.0.1:" + port + "/sync", {
      method: "POST",
      headers: { Authorization: "Bearer " + "B".repeat(32) },
      body: JSON.stringify(data),
    });
    return (await response.json()) as { project: Project; revision: string };
  }
  async function rename(name: string) {
    const { project, revision } = await other();
    await other({ base: revision, action: "edit", project: renamed(project, name), id: randomUUID() });
  }
  let busy = false;
  const { shared, el, edit } = await openTab(t, port, () => busy);
  async function status(text: string) {
    for (const end = Date.now() + 10000; !el("sync").textContent?.includes(text); ) {
      assert(Date.now() < end, text + " / " + el("sync").textContent);
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }
  const refused = "History overlaps a later edit. No changes applied.";
  edit("First");
  await status("Last edit by A");
  await rename("Second");
  await status("Last edit by B");
  shared.history("undo");
  await status(refused);
  busy = true;
  await rename("Third");
  await status("Changes from B are waiting · Finish your open edit");
  busy = false;
  shared.catchUp();
  // The author can still read why nothing changed.
  await status(refused);
  await stop();
  stop = await serve();
  await status("The host restarted without your version · Save project to keep a local copy");
  assert.equal(el("latest").hidden, false);
  // Another tab brings the same work back. The new host never refused an Undo.
  await rename("Third");
  await status("Shared · Last edit by B");
  assert.equal(el("latest").hidden, true);
});

test("a shared session gives up when a reply stops halfway", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let started!: () => void;
  const reading = new Promise<void>(resolve => {
    started = resolve;
  });
  t.mock.method(globalThis, "fetch", async (_: string, { signal }: RequestInit) => {
    const parts = [Buffer.from('{"name"')];
    const body = new ReadableStream(
      {
        start: controller => signal?.addEventListener("abort", () => controller.error(signal.reason)),
        // The second read finds nothing and never ends.
        pull(controller) {
          const part = parts.shift();
          if (part) controller.enqueue(part);
          else started();
        },
      },
      { highWaterMark: 0 },
    );
    return new Response(body);
  });
  const joined = assert.rejects(
    join("A".repeat(32), () => assert.fail("No page yet")),
    /did not answer in time/,
  );
  await reading;
  t.mock.timers.tick(5000);
  await joined;
});

test("membership errors omit file contents", () => {
  assert.throws(() => parseMembers('{"token":"PRIVATE" bad}'), {
    message: "Invalid JSON in SIMWREN_STUDIO_MEMBERS file.",
  });
});
