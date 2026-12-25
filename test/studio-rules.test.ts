import assert from "node:assert/strict";
import test from "node:test";
import { score } from "../examples/studio/controls.ts";
import { createGame, projectGame, type State } from "../examples/studio/game.ts";
import { hostedPlayerGame } from "../examples/studio/player-game.ts";
import { editPrefab } from "../examples/studio/prefabs.ts";
import { analyseRoutes } from "../examples/studio/routes.ts";
import { transform } from "../examples/studio/transform.ts";
import { puzzle } from "../examples/studio/two-switch.ts";
import { editProject, exportStandalone, openWorkspace } from "../examples/studio/workspace.ts";
import { simulate } from "../src/game.ts";
import { type Level, parseLevel, type Rules } from "../src/level3d.ts";
import { parseProject, projectLevel, readProject } from "../src/project3d.ts";
import { replayTrace } from "../src/testing/replay.ts";
import { createTraceRecorder } from "../src/testing/trace.ts";

const right = { x: 1, z: 0 };
const frames = Array.from({ length: 8 }, () => [right, right]);
test("Playtest observes only matched rules in order without changing snapshots", () => {
  const log: number[] = [];
  const observed = createGame(puzzle, false, index => log.push(index));
  const plain = createGame(puzzle);
  let a = observed.initial(),
    b = plain.initial();
  for (const frame of frames) {
    a = observed.step(a, frame);
    b = plain.step(b, frame);
    assert.deepEqual(a, b);
  }
  assert.deepEqual(log, [0, 2, 4]);
});

test("two simultaneous switches replay after project copy and standalone export", () => {
  const project = readProject(JSON.stringify(parseProject(puzzle)));
  const copy = exportStandalone(editProject(openWorkspace(project), "copyLevel"));
  assert.deepEqual(copy.rules, puzzle.rules);
  const game = createGame(copy);
  copy.rules?.handlers.splice(0);
  assert(!game.accepts({ ...right, won: true }));
  assert(!game.accepts({ ...right, custom: { lost: true } }));
  const start = game.initial();
  const one = simulate(
    game,
    frames.map(() => [right, null]),
  );
  assert.equal(one.custom?.variables.count, 1);
  assert(!one.won);
  const end = simulate(game, frames);
  assert(end.won && end.objects[2]?.active);
  assert.equal(end.custom?.variables.count, 2);
  assert.deepEqual(simulate(createGame(puzzle), JSON.parse(JSON.stringify(frames))), end);
  assert.deepEqual(game.step(end, [right, null]), end);
  assert.deepEqual(game.initial(), start);
});

test("trigger writes persist, objective reads them and first outcome freezes loss", () => {
  const game = createGame({
    ...puzzle,
    objects: [
      { asset: "crate", role: "trigger", x: 4, z: 4 },
      { asset: "crate", role: "objective", x: 7, z: 4 },
      { asset: "crate", role: "door", x: 10, z: 4 },
    ],
    rules: {
      variables: [
        { name: "armed", initial: false },
        { name: "n", initial: Number.MAX_SAFE_INTEGER },
      ],
      handlers: [
        {
          on: { role: "trigger", x: 4, z: 4, active: true },
          conditions: [{ channel: 1, active: true }],
          actions: [
            { set: "armed", value: true },
            { channel: 1, active: false },
            { add: "n", amount: 1 },
          ],
        },
        {
          on: { role: "objective", x: 7, z: 4, active: true },
          conditions: [
            { variable: "armed", equals: true },
            { channel: 1, active: false },
          ],
          actions: [{ outcome: "loss" }, { outcome: "win" }],
        },
      ],
    },
  });
  const mid = simulate(game, frames);
  assert(mid.objects[0]?.active && !mid.objects[2]?.active);
  assert.equal(mid.custom?.variables.n, Number.MAX_SAFE_INTEGER);
  const end = simulate(game, [...frames, ...frames, ...frames]);
  assert(end.custom?.lost && !end.won);
  assert.deepEqual(game.step(end, [right, null]), end);
  assert.equal(game.initial().custom?.variables.armed, false);
});

test("reject broken references, executable fields, invalid types and excessive work before play", () => {
  const on = { role: "switch", x: 4, z: 4, active: true };
  const handler = { on, conditions: [], actions: [{ outcome: "win" }] };
  const variables = [{ name: "ready", initial: false }];
  const invalid = [
    { ...handler, on: { ...on, x: 5 } },
    { ...handler, on: { ...on, role: "trigger" } },
    { ...handler, conditions: [{ variable: "ready", equals: 0 }] },
    { ...handler, actions: Array(9).fill({ outcome: "win" }) },
    { ...handler, conditions: Array(9).fill({ channel: 1, active: false }) },
    ...[
      { set: "unknown", value: true },
      { add: "ready", amount: 1 },
      { channel: 9, active: true },
      { outcome: "win", script: "run()" },
      { emit: on },
    ].map(action => ({ ...handler, actions: [action] })),
  ];
  for (const rules of [
    ...invalid.map(entry => ({ variables, handlers: [entry] })),
    { variables, handlers: Array(65).fill(handler) },
    { variables: [...variables, ...variables], handlers: [handler] },
    { variables: [{ name: "__proto__", initial: 0 }], handlers: [handler] },
    { variables: [{ name: "n", initial: 1.5 }], handlers: [handler] },
  ]) {
    const reason = /rules|Rule 1 needs the (switch at 5|trigger at 4), 4\./;
    assert.throws(() => parseProject({ ...puzzle, rules }), reason);
    assert.throws(() => parseLevel({ ...puzzle, rules }), reason);
  }
});

test("switches that trade power on one tick cannot win", () => {
  const game = createGame(puzzle);
  // Both players approach the pads, with the second switch already on.
  const approach = game.initial();
  assert(approach.custom && approach.objects[1]);
  approach.custom.variables.count = 1;
  approach.objects[1].active = true;
  const end = frames.reduce((s, frame) => game.step(s, frame), approach);
  assert.equal(end.custom?.variables.count, 1);
  assert(!end.won);
});

test("reject negative zero before it can invalidate a trace", () => {
  for (const initial of [true, false]) {
    const level = structuredClone(puzzle);
    const variable = level.rules?.variables[0];
    const handler = level.rules?.handlers[0];
    assert(variable && handler);
    if (initial) variable.initial = -0;
    else handler.actions = [{ set: "count", value: -0 }];
    assert.throws(() => createGame(level), /safe integer/);
    assert.throws(() => parseProject(level), /safe integer/);
  }
});

type Event = Rules["handlers"][number]["on"];
const still = { x: 0, z: 0 };
const rule = (
  on: Event,
  outcome: "win" | "loss",
  conditions: Rules["handlers"][number]["conditions"] = [],
) => ({
  on,
  conditions,
  actions: [{ outcome }],
});
const count = (on: Event) => ({ on, conditions: [], actions: [{ add: "n", amount: 1 }] });
/** Flat ground with player 1 at (2, 4), three gems on the way east and an NPC. */
function meadow(handlers: Rules["handlers"], more: Partial<Level> = {}): Level {
  return {
    ...puzzle,
    objects: [],
    gems: [4, 6, 8].map(x => ({ x, z: 4 })),
    npc: { x: 12, z: 4, behaviour: "idle", waypoints: [] },
    rules: { variables: [{ name: "n", initial: 0 }], handlers },
    ...more,
  };
}
const steps = (n: number, move = right) => Array.from({ length: n }, () => [move, null]);

test("a missing switch, trigger or objective names the rule and the object", () => {
  const missing =
    /^RangeError: levels\[0\]: Rule 3 needs the switch at 4, 8\. Change its source in Rules first\.$/;
  const objects = puzzle.objects.filter(p => p.z !== 8);
  assert.throws(() => parseProject({ ...puzzle, objects }), missing);
  // Another role in the same cell is not the source.
  assert.throws(
    () => parseProject({ ...puzzle, objects: [...objects, { asset: "crate", role: "trigger", x: 4, z: 8 }] }),
    missing,
  );
  // Studio erases a linked prefab without its own check of the rules.
  const cell = { x: 4, z: 8 };
  const linked = editPrefab(openWorkspace(parseProject(puzzle)), cell, { action: "save", name: "Gate" });
  assert.throws(() => editPrefab(linked, cell, { action: "erase" }), missing);
  // An event with a wrong shape has no source to change.
  for (const on of [
    { ...cell, role: "door", active: true },
    { ...cell, role: "switch", active: 1 },
    { ...cell, role: "objective", active: false },
  ])
    assert.throws(
      () =>
        parseLevel({
          ...puzzle,
          rules: { variables: [], handlers: [{ on, conditions: [], actions: [{ outcome: "win" }] }] },
        }),
      /^TypeError: Invalid rules event$/,
    );
});

test("gem, NPC and timer events survive files, and errors name the rule", () => {
  const level = meadow([
    rule({ gems: 3 }, "win"),
    rule({ caught: true }, "loss"),
    rule({ seconds: 3600 }, "loss"),
  ]);
  assert.deepEqual(parseLevel(JSON.parse(JSON.stringify(level))), level);
  assert.deepEqual(projectLevel(readProject(JSON.stringify(parseProject(level)))), level);
  assert.throws(
    () => parseLevel({ ...level, gems: level.gems.slice(1) }),
    /Rule 1 needs 3 gems, but the level has 2\. Change its source in Rules first\./,
  );
  const { npc: _, ...quiet } = level;
  assert.throws(() => parseProject(quiet), /Rule 2 needs an NPC\. Change its source in Rules first\./);
  assert.throws(
    () => parseLevel(meadow([rule({ gems: 1 }, "win")], { gems: [] })),
    /Rule 1 needs 1 gem, but the level has 0/,
  );
  for (const on of [
    { gems: 0 },
    { gems: 1.5 },
    { gems: "1" },
    { gems: 33 },
    { gems: 1, seconds: 1 },
    { gems: 1, active: true },
    { caught: false },
    { caught: true, x: 4, z: 4 },
    { seconds: 0 },
    { seconds: 0.5 },
    { seconds: 3601 },
    {},
    null,
  ])
    assert.throws(
      () =>
        parseLevel({ ...level, rules: { variables: [], handlers: [{ ...rule({ gems: 1 }, "win"), on }] } }),
      /rules/,
      JSON.stringify(on),
    );
});

test("gems, the NPC and the timer end solo and hosted matches, and replay", () => {
  const chase = { npc: { x: 6, z: 4, behaviour: "chase" as const, waypoints: [] } };
  for (const [level, move, ticks, won] of [
    // Each gem counts within 0.55 m. The third is at 8.
    [meadow([rule({ gems: 3 }, "win")]), right, 22, true],
    [meadow([rule({ gems: 2 }, "loss")]), right, 14, false],
    // The NPC walks 0.25 m per tick from 4 m away and catches at 0.75 m.
    [meadow([rule({ caught: true }, "loss")], chase), still, 13, false],
    // The first command joins the player. The timer starts then.
    [meadow([rule({ seconds: 2 }, "win")]), still, 41, true],
  ] as const) {
    const project = parseProject(level);
    for (const solo of [true, false]) {
      const game = projectGame(project, solo);
      const trace = createTraceRecorder("studio", "events-1", game.initial());
      let state = game.initial();
      for (let i = 1; i <= ticks; i++) {
        assert(!state.won && !state.custom?.lost, "Ended before tick " + i);
        state = game.step(state, [move, null]);
        trace.record([move, null], state);
      }
      assert.deepEqual([state.won, state.custom?.lost], [won, !won]);
      assert(replayTrace(projectGame(project), JSON.parse(JSON.stringify(trace.snapshot())), "events-1").ok);
      assert.deepEqual(game.step(state, ["again", null]), game.initial());
    }
    const host = hostedPlayerGame(project);
    const before = simulate(host, steps(ticks - 1, move));
    assert(!before.world.won && !before.world.custom?.lost);
    const { world } = host.step(before, [move, null]);
    assert.deepEqual([world.won, world.custom?.lost], [won, !won]);
  }
});

test("a gem rule fires once, even if one tick passes its number", () => {
  const pair = {
    spawns: [
      { x: 2, z: 4 },
      { x: 2, z: 8 },
    ],
    gems: [
      { x: 4, z: 4 },
      { x: 4, z: 8 },
    ],
  };
  const game = createGame(meadow([count({ gems: 1 }), count({ gems: 2 })], pair));
  const both = Array.from({ length: 6 }, () => [right, right]);
  const state = simulate(game, both);
  assert.deepEqual([state.collected, state.custom?.variables.n], [[true, true], 2]);
  assert.equal(simulate(game, [...both, ...both]).custom?.variables.n, 2);
  // A condition that fails at that moment does not delay the event.
  const late = createGame(
    meadow([rule({ gems: 1 }, "win", [{ variable: "n", equals: 1 }]), count({ gems: 2 })]),
  );
  assert.equal(simulate(late, steps(30)).won, false);
});

test("the NPC catches again only after every player got away, wherever a player stands", () => {
  const game = createGame(
    meadow([count({ caught: true })], { npc: { x: 4, z: 4, behaviour: "idle", waypoints: [] } }),
  );
  const caught = (state: State) => [state.custom?.caught, state.custom?.variables.n];
  let state = simulate(game, steps(4));
  assert.deepEqual(caught(state), [false, 0]);
  state = game.step(state, [right, null]);
  assert.deepEqual(caught(state), [true, 1]);
  for (const _ of steps(3)) state = game.step(state, [right, null]);
  assert.deepEqual(caught(state), [true, 1]);
  // Player 2 arrives before player 1 leaves.
  Object.assign(state.players[1] ?? {}, { x: 4, z: 4 });
  state = game.step(state, [right, still]);
  for (const _ of steps(10)) state = game.step(state, [right, null]);
  assert.deepEqual(caught(state), [true, 1]);
  for (const _ of steps(4)) state = game.step(state, [null, right]);
  assert.deepEqual(caught(state), [false, 1]);
  state = game.step(state, [null, { x: -1, z: 0 }]);
  assert.deepEqual(caught(state), [true, 2]);

  // An idle body of a player who never joined does not count.
  const seat = createGame(
    meadow([count({ caught: true })], { npc: { x: 2, z: 8, behaviour: "idle", waypoints: [] } }),
  );
  assert.deepEqual(caught(simulate(seat, steps(3))), [false, 0]);

  // Between four grid points, or at the edge of the map, a chaser cannot come closer than 0.68 to 0.71 m.
  const chase = createGame(
    meadow([count({ caught: true })], { npc: { x: 12, z: 10, behaviour: "chase", waypoints: [] } }),
  );
  for (const place of [
    { x: 9.5, z: 9.5 },
    { x: 0.32, z: 8 },
  ]) {
    const start = chase.initial();
    Object.assign(start.players[0] ?? {}, place);
    const end = steps(120, still).reduce((s, frame) => chase.step(s, frame), start);
    assert.deepEqual(caught(end), [true, 1]);
  }
});

test("the timer waits for a player and starts again on retry and on each level", () => {
  const {
    assets,
    version: _,
    ...scene
  } = meadow([rule({ seconds: 1 }, "win"), rule({ seconds: 3 }, "loss")]);
  const exit = { x: 2, z: 5, condition: "touch", destination: "b", spawn: 0 };
  const project = parseProject({
    projectVersion: 1,
    assets,
    start: "a",
    levels: [
      { ...scene, id: "a", exits: [exit] },
      { ...scene, id: "b", exits: [{ ...exit, condition: "complete", destination: "a", x: 18, z: 14 }] },
    ],
  });
  const game = projectGame(project);
  const idle = Array.from({ length: 50 }, () => [null, null]);
  let state = simulate(game, idle);
  assert.equal(state.custom?.ticks, 0);
  for (const _ of steps(10)) state = game.step(state, [still, null]);
  assert.equal(state.custom?.ticks, 9);
  state = game.step(state, ["retry", null]);
  assert.deepEqual([state.custom?.ticks, state.joined], [0, [true, false]]);
  // The player has already joined, so the first tick counts.
  state = game.step(state, [null, null]);
  assert.equal(state.custom?.ticks, 1);
  while (state.checkpoint?.level === "a") state = game.step(state, [{ x: 0, z: 1 }, null]);
  assert.equal(state.custom?.ticks, 0);
  for (const _ of steps(19)) state = game.step(state, [null, null]);
  assert.equal(state.checkpoint?.unlocked, false);
  state = game.step(state, [null, null]);
  assert.equal(state.checkpoint?.unlocked, true);
  // The exit is open. The later loss must not close it.
  for (const _ of steps(80)) state = game.step(state, [null, null]);
  assert.deepEqual([state.custom?.ticks, state.custom?.lost], [20, false]);
});

test("a retry keeps the players of a linked level without exits, and a restart waits for them", () => {
  const { assets, version: _, ...scene } = meadow([rule({ seconds: 1 }, "loss")]);
  const project = parseProject({
    projectVersion: 1,
    assets,
    start: "a",
    levels: [
      { ...scene, id: "a", exits: [{ x: 2, z: 5, condition: "touch", destination: "b", spawn: 0 }] },
      { ...scene, id: "b" },
    ],
  });
  const game = projectGame(project);
  let state = game.initial();
  while (state.checkpoint?.level === "a") state = game.step(state, [{ x: 0, z: 1 }, null]);
  const clock = (from: State, input: "retry" | "restart" | "again") => {
    const reset = game.step(from, [input, null]);
    const next = game.step(reset, [null, null]);
    return [next.checkpoint?.level, reset.joined[0], reset.custom?.ticks, next.custom?.ticks];
  };
  assert.deepEqual(clock(state, "retry"), ["b", true, 0, 1]);
  assert.deepEqual(clock(state, "restart"), ["a", false, 0, 0]);
  while (!state.custom?.lost) state = game.step(state, [null, null]);
  assert.deepEqual(clock(state, "again"), ["b", true, 0, 1]);
  // A project without exits resets the seats too.
  const plain = projectGame(parseProject(meadow([rule({ seconds: 1 }, "loss")])));
  const reset = plain.step(simulate(plain, steps(5, still)), ["retry", null]);
  assert.equal(plain.step(reset, [null, null]).custom?.ticks, 0);
});

test("a switch, trigger or objective wins a tie, then the list order decides", () => {
  // The player reaches the objective in the tick that ends the timer.
  const objects = [{ asset: "crate", role: "objective" as const, x: 6, z: 4 }];
  const touch = { x: 6, z: 4, role: "objective" as const, active: true };
  const probe = createGame(meadow([count(touch)], { objects, gems: [] }));
  let state = probe.initial();
  let arrival = 0;
  while (!state.custom?.variables.n) {
    state = probe.step(state, [right, null]);
    arrival++;
  }
  // The timer ends at step 21, so wait first.
  const frames = [...steps(21 - arrival, still), ...steps(arrival)];
  for (const [handlers, won, fired] of [
    [[rule({ seconds: 1 }, "loss"), rule(touch, "win")], true, [1]],
    [[rule({ seconds: 1 }, "win"), rule(touch, "loss")], false, [1]],
    // A cell rule without an outcome runs first, and the later pass sees what it wrote.
    [[rule({ seconds: 1 }, "win", [{ variable: "n", equals: 1 }]), count(touch)], true, [1, 0]],
    [[rule({ seconds: 1 }, "loss"), rule({ seconds: 1 }, "win"), count(touch)], false, [2, 0]],
  ] as const) {
    const log: number[] = [];
    const level = meadow([...handlers], { objects, gems: [] });
    const end = simulate(
      createGame(level, false, i => log.push(i)),
      frames,
    );
    assert.deepEqual([end.won, end.custom?.lost, log], [won, !won, fired]);
  }
});

test("a gem rule tests and sets channels like any other rule", () => {
  const objects = [
    { asset: "crate", role: "switch" as const, x: 3, z: 4, channel: 1 },
    { asset: "crate", role: "door" as const, x: 14, z: 8, channel: 2 },
  ];
  const on = (active: boolean): Rules["handlers"][number] => ({
    on: { gems: 1 },
    conditions: [{ channel: 1, active }],
    actions: [{ channel: 2, active: true }],
  });
  assert.equal(simulate(createGame(meadow([on(true)], { objects })), steps(12)).objects[1]?.active, true);
  assert.equal(simulate(createGame(meadow([on(false)], { objects })), steps(12)).objects[1]?.active, false);
});

test("levels without the new events keep the same state", () => {
  const state = simulate(createGame(puzzle), frames);
  assert.deepEqual(Object.keys(state.custom ?? {}), ["variables", "channels", "lost"]);
  assert.deepEqual(Object.keys(createGame(meadow([count({ gems: 1 })])).initial().custom ?? {}), [
    "variables",
    "channels",
    "lost",
  ]);
});

test("the score shows gems and the time to the next timer only when rules use them", () => {
  assert.equal(score(puzzle, createGame(puzzle).initial()), "Custom rules");
  const level = meadow([count({ gems: 1 }), count({ seconds: 2 }), rule({ seconds: 65 }, "loss")]);
  const game = createGame(level);
  const line = (n: number) => score(level, simulate(game, steps(n)));
  assert.equal(line(0), "Custom rules · 0 / 3 gems · 0:02 left");
  assert.equal(line(21), "Custom rules · 2 / 3 gems · 0:01 left");
  assert.equal(line(40), "Custom rules · 3 / 3 gems · 0:01 left");
  assert.equal(line(41), "Custom rules · 3 / 3 gems · 1:03 left");
  assert.equal(line(1300), "Custom rules · 3 / 3 gems · 0:01 left");
  assert.equal(line(1301), "Level failed");
  const open = simulate(game, steps(1));
  open.checkpoint = { level: "a", spawn: 0, unlocked: true };
  assert.doesNotMatch(score(level, open), /left/);
});

test("the route checker never calls a gem, NPC or timer win impossible", () => {
  const wall = Array.from({ length: 15 }, (_, i) => ({ asset: "crate", x: 10, z: i + 1 }));
  const far = {
    objects: wall,
    gems: [{ x: 14, z: 8 }],
    npc: { x: 14, z: 4, behaviour: "idle" as const, waypoints: [] },
  };
  for (const on of [{ gems: 1 }, { caught: true as const }, { seconds: 3600 }]) {
    const report = analyseRoutes(meadow([rule(on, "win")], far), 200);
    assert.equal(report.status, "unknown", JSON.stringify(on));
    assert.deepEqual([report.reason, report.blocked], [undefined, []]);
  }
  const level = meadow([rule({ gems: 3 }, "win"), rule({ seconds: 30 }, "loss")]);
  const route = analyseRoutes(level).routes[0];
  assert.equal(route?.status, "solved");
  assert(simulate(createGame(level), route?.frames ?? []).won);
  // Such a rule can also open a door for an objective win.
  const door = {
    objects: [
      ...wall.map((o, i) => (i === 7 ? { ...o, role: "door" as const, channel: 2 } : o)),
      { asset: "crate", role: "objective" as const, x: 14, z: 8 },
    ],
  };
  const touch = rule({ x: 14, z: 8, role: "objective", active: true }, "win");
  assert.equal(analyseRoutes(meadow([touch], door), 200).status, "impossible");
  const opens = { on: { seconds: 1 }, conditions: [], actions: [{ channel: 2, active: true }] };
  assert.equal(analyseRoutes(meadow([touch, opens], door), 200).status, "unknown");
});

test("objects move freely next to rules without a source cell", () => {
  const level = meadow(
    [rule({ gems: 3 }, "win"), rule({ caught: true }, "loss"), rule({ seconds: 5 }, "loss")],
    {
      objects: [{ asset: "crate", role: "switch", x: 9, z: 10 }],
    },
  );
  transform(level, { x: 9, z: 10 }, { x: 11, z: 10 }, "move");
  assert.equal(parseLevel(level).objects[0]?.x, 11);
});
