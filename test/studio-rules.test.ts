import assert from "node:assert/strict";
import test from "node:test";
import { createGame } from "../examples/studio/game.ts";
import { puzzle } from "../examples/studio/two-switch.ts";
import { editProject, exportStandalone, openWorkspace } from "../examples/studio/workspace.ts";
import { simulate } from "../src/game.ts";
import { parseLevel } from "../src/level3d.ts";
import { parseProject, readProject } from "../src/project3d.ts";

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
    assert.throws(() => parseProject({ ...puzzle, rules }), /rules/);
    assert.throws(() => parseLevel({ ...puzzle, rules }), /rules/);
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
