import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { linkSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { createCommand } from "../src/cli/create.ts";
import { environmentAt as fromSource } from "../src/environment.ts";
import { linkStarter, workspace } from "./starter-fixture.ts";

/** A new platformer whose type checks are off, because the template test already checks its types. */
async function platformer(t: TestContext) {
  const cwd = join(workspace(t), "platformer");
  const created = await createCommand.run({ argument: cwd, options: new Map([["template", "platformer"]]) });
  assert(created.ok);
  linkStarter(cwd);
  const config = JSON.parse(readFileSync(join(cwd, "tsconfig.json"), "utf8"));
  config.compilerOptions.noCheck = true;
  writeFileSync(join(cwd, "tsconfig.json"), JSON.stringify(config));
  // A preload that writes to stdout must not reach the list of imports.
  const preload = "--import=data:text/javascript,console.log(1)";
  const env = { ...process.env, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} ${preload}` };
  const run = () =>
    spawnSync(process.execPath, ["export.mjs"], { cwd, encoding: "utf8", env, timeout: 30000 });
  const target = join(cwd, "dist/play.html");
  const importMap = () => {
    const [, map = "{}"] =
      readFileSync(target, "utf8").match(/<script type="importmap">(.*?)<\/script>/) ?? [];
    return JSON.parse(map).imports;
  };
  const sources = Object.fromEntries(
    ["game.ts", "client.ts"].map(name => [name, readFileSync(join(cwd, name), "utf8")]),
  );
  const add = (name: string, code: string) => writeFileSync(join(cwd, name), code + "\n" + sources[name]);
  const restore = () => {
    for (const [name, source] of Object.entries(sources)) writeFileSync(join(cwd, name), source);
  };
  return { cwd, target, run, importMap, add, restore };
}

test("an export embeds every rule helper that needs no other module", async t => {
  const { run, importMap, add } = await platformer(t);
  const helpers = [
    "simwren",
    "simwren/character",
    "simwren/combat",
    "simwren/construction",
    "simwren/environment",
    "simwren/input",
    "simwren/inventory",
    "simwren/level",
    "simwren/physics",
    "simwren/plugins",
    "simwren/predict",
    "simwren/random",
    "simwren/rpg",
    "simwren/world3d",
  ];
  add("game.ts", helpers.map((name, i) => `export * as helper${i} from "${name}";`).join("\n"));
  const { status, stderr } = run();
  assert.equal(status, 0, stderr);
  const imports = importMap();
  assert.deepEqual(
    helpers.filter(name => !imports[name]),
    [],
  );
  // The module in the file works on its own.
  const { environmentAt } = await import(imports["simwren/environment"]);
  const calendar = { ticksPerDay: 8, daysPerSeason: 1, weatherTicks: 3, seed: 42, westWind: 3, eastWind: -3 };
  assert.deepEqual(environmentAt(calendar, 9), fromSource(calendar, 9));
});

test("an export embeds its imports and does not write through a link to the previous file", async t => {
  const { cwd, target, run, importMap, add } = await platformer(t);
  const previous = join(cwd, "previous.html");
  mkdirSync(join(cwd, "dist"));
  writeFileSync(previous, "previous");
  linkSync(previous, target);
  add(
    "game.ts",
    'import { createRandom } from "simwren/random";\nexport const lucky = createRandom(7).next();',
  );
  add(
    "client.ts",
    `import {
  // A comment, "quotes" and a second line do not hide an import.
  tone,
} from "simwren/audio";
/*
import { missing } from "./missing.ts";
*/
// A comment about import(name) is not an import.
/** @type {import("./game.ts").State} */
/* Import only types; import (lazily) is not supported */
export const text = "Press import (I)"; // import(x)
export const open = "import(/*";
export const sound = [tone, () => [import("simwren/input"), import(
  // Load it late. import("./missing.ts")
  /* It has
     a seed. */
  "simwren/random"
)]];`,
  );
  // This value must not end the import map element early.
  const html = join(cwd, "index.html");
  const page = readFileSync(html, "utf8");
  const odd = "data:text/javascript,/*<\\/script>*/";
  const marked = page.replace('"imports":{', `"imports":{"odd": "${odd}",`);
  assert.notEqual(marked, page);
  writeFileSync(html, marked);
  const good = run();
  writeFileSync(html, page);
  assert.equal(good.status, 0, good.stderr);
  assert.equal(readFileSync(previous, "utf8"), "previous");
  const imports = importMap();
  // The unused map entries and the root URLs are gone.
  assert.equal(imports.odd, "data:text/javascript,/*</script>*/");
  delete imports.odd;
  assert.deepEqual(Object.keys(imports).sort(), [
    "play:/game.js",
    "simwren/audio",
    "simwren/client",
    "simwren/input",
    "simwren/random",
  ]);
  for (const url of Object.values(imports)) assert.match(String(url), /^data:text\/javascript;base64,/);

  // The file holds the game's own modules under fixed names, with one copy of a shared or cyclic module.
  mkdirSync(join(cwd, "rules"));
  writeFileSync(join(cwd, "rules/art.ts"), 'export { extra } from "../extra.ts";\nexport const art = 1;\n');
  writeFileSync(
    join(cwd, "extra.ts"),
    'import { art } from "./rules/art.ts";\nexport { physicsUnit } from "simwren/physics";\nexport const extra = () => art;\n',
  );
  add("game.ts", 'export { art } from "./rules/art.ts";');
  add(
    "client.ts",
    'import { game } from "./game.ts";\nexport { art } from "./rules/art.ts";\nexport const text = [game, "from \'./game.js\'"];',
  );
  const split = run();
  assert.equal(split.status, 0, split.stderr);
  assert.deepEqual(Object.keys(importMap()).sort(), [
    "play:/extra.js",
    "play:/game.js",
    "play:/rules/art.js",
    "simwren/client",
    "simwren/physics",
  ]);
});

/** Import a module of the exported file in Node. `names` replaces its import map. */
async function load(url: string, names: Record<string, string>) {
  let code = Buffer.from(url.split(",")[1] ?? "", "base64").toString("utf8");
  for (const [name, target] of Object.entries(names)) code = code.replaceAll(`"${name}"`, `"${target}"`);
  return import("data:text/javascript," + encodeURIComponent(code));
}

test("an exported game shows its client only a copy of the player view", async t => {
  const { cwd, run, importMap } = await platformer(t);
  writeFileSync(
    join(cwd, "game.ts"),
    `export const game = {
  slots: 1,
  tickMs: 100,
  initial: () => ({ hidden: 7, path: [], skipped: undefined }),
  accepts: move => typeof move?.x === "number",
  step: (state, [move]) => ({ ...state, path: move ? [...state.path, move.x] : state.path }),
  view: (state, slot) => ({ slot, path: state.path, skipped: state.skipped }),
};
`,
  );
  const { status, stderr } = run();
  assert.equal(status, 0, stderr);
  const imports = importMap();
  const { connect } = await load(imports["simwren/client"], { "play:/game.js": imports["play:/game.js"] });
  t.mock.timers.enable({ apis: ["setInterval"] });
  const frames: unknown[] = [];
  const room = connect((frame: { state: { path: number[] } }) => {
    frames.push(structuredClone(frame.state));
    frame.state.path.push(9);
  });
  const move = { x: 1 };
  room.send(move);
  move.x = 2;
  t.mock.timers.tick(200);
  assert.deepEqual(frames, [
    { slot: 0, path: [] },
    { slot: 0, path: [1] },
    { slot: 0, path: [1] },
  ]);
});

test("the arcade page keeps the presses after a restart while old frames arrive", async t => {
  const { target, run } = await platformer(t);
  const { status, stderr } = run();
  assert.equal(status, 0, stderr);
  const [client = ""] =
    /data:text\/javascript;base64,[\w+/=]+(?="><\/script>)/.exec(readFileSync(target, "utf8")) ?? [];
  // The page needs only these parts of the DOM. The drawing calls do nothing.
  const pen = new Proxy({}, { get: () => () => pen, set: () => true });
  const element = () => ({ append() {}, focus() {}, click() {}, getContext: () => pen, disabled: false });
  const reset = { ...element(), onclick() {}, click: () => reset.onclick() };
  let press = (_: object) => {};
  const page = {
    sent: [] as string[],
    render: (_: object) => {},
    querySelector: (name: string) => (name === "#reset" ? reset : element()),
    createElement: element,
    addEventListener: (_: string, listener: typeof press) => (press = listener),
  };
  Object.assign(globalThis, { document: page });
  t.after(() => Reflect.deleteProperty(globalThis, "document"));
  const stub = `data:text/javascript,${encodeURIComponent(
    "export const connect = render => { document.render = render; return { send: move => document.sent.push(move) }; };",
  )}`;
  await load(client, { "simwren/client": stub });
  const show = (result: string, ack: number) =>
    page.render({ state: { result, gaps: [], x: 0, air: 0, direction: 1 }, ack });
  const type = (keys: string) => {
    for (const key of keys) press({ key });
  };
  show("lost", 0);
  type("rd");
  // The room sent this frame before it handled the restart.
  show("lost", 0);
  assert.deepEqual(page.sent, ["reset"]);
  show("play", 1);
  assert.deepEqual(page.sent, ["reset", "right"]);
  // A press that waits when the match ends stays out of the next match.
  type("d");
  show("lost", 2);
  show("play", 2);
  assert.deepEqual(page.sent, ["reset", "right"]);
});

test("an export refuses each unsupported import and keeps the previous file", async t => {
  const { cwd, target, run, add, restore } = await platformer(t);
  mkdirSync(join(cwd, "dist"));
  writeFileSync(target, "previous");
  writeFileSync(join(cwd, "art.ts"), "export const art = 1;\n");
  writeFileSync(join(cwd, "save.ts"), 'export { platform } from "node:os";\n');
  const refused = [
    ["client.ts", 'export { default as project } from "./simwren.ts";', "./simwren.js"],
    ["client.ts", 'export const both = () => [import("simwren/input"), import("./art.ts")];', "./art.js"],
    ["client.ts", 'import "simwren/missing";', "simwren/missing"],
    ["client.ts", 'import "simwren/package.json";', "simwren/package.json"],
    ["client.ts", "export const load = (name: string) => import(name);", "import("],
    ["client.ts", 'export * as assets from "simwren/assets";', "simwren/assets"],
    ["client.ts", 'export { platform } from "./save.ts";', "node:os", "save.ts"],
    ["game.ts", 'export * as layout from "simwren/layout";', "simwren/layout"],
    ["game.ts", 'export * as client from "simwren/client";', "simwren/client"],
  ] as const;
  for (const [name, code, specifier, source = name] of refused) {
    restore();
    add(name, code);
    const { status, stderr } = run();
    assert.equal(status, 1, code);
    const line = stderr.split("\n").find(line => line.startsWith("Error: Cannot export the import"));
    assert(line?.includes(`"${specifier}`) && line.includes(`in ${source}.`), `${code}\n${stderr}`);
    assert.doesNotMatch(stderr, /^\s+at /m, code);
    assert.equal(readFileSync(target, "utf8"), "previous", code);
  }
  // The compiler names the line, so a stack of the script would only hide it. This case needs the type checks.
  restore();
  const config = JSON.parse(readFileSync(join(cwd, "tsconfig.json"), "utf8"));
  Object.assign(config.compilerOptions, { noCheck: false, skipLibCheck: true });
  writeFileSync(join(cwd, "tsconfig.json"), JSON.stringify(config));
  add("client.ts", 'const wrong: number = "text";');
  const failed = run();
  assert.equal(failed.status, 1);
  assert.match(failed.stdout, /client\.ts.*TS2322/);
  assert.equal(
    failed.stderr,
    "Error: TypeScript compilation failed. Correct the errors above, then export again.\n",
  );
  assert.equal(readFileSync(target, "utf8"), "previous");
  assert.deepEqual(
    readdirSync(join(cwd, "dist")).filter(name => name.startsWith(".export-")),
    [],
  );
});
