import assert from "node:assert/strict";
import test from "node:test";
import { changedShape } from "../src/devtools/keep-match.ts";
import { type Parts, play, project, start } from "./keep-fixture.ts";

test("two initial states have one shape if their keys and JSON types agree", () => {
  const state = { a: 1, list: [{ x: 0 }], none: null };
  assert.equal(changedShape(state, { none: null, list: [{ x: 5 }], a: 2 }), undefined);
  for (const [next, path] of [
    [{ ...state, a: "1" }, "$.a"],
    [{ ...state, a: null }, "$.a"],
    [{ ...state, none: 0 }, "$.none"],
    [{ ...state, list: {} }, "$.list"],
    [{ ...state, list: [] }, "$.list[0]"],
    [{ ...state, list: [{ x: 0 }, { x: 1 }] }, "$.list[1]"],
    [{ ...state, list: [{ x: 0, "new key": 1 }] }, '$.list[0]["new key"]'],
    [{ a: 1, list: [{ x: 0 }] }, "$.none"],
    [[], "$"],
  ] as const)
    assert.equal(changedShape(state, next), path);
});

for (const cadence of ["", " cadence: { every: 3 },"])
  test(`a match that new rules cannot step without more players starts again,${cadence || " no cadence"}`, {
    timeout: 60000,
  }, async t => {
    const { save, tab, changed, notes } = await start(t);
    const a = tab("a");
    await a.frame();
    a.socket.send("5");
    await a.frame(({ tick, state }) => tick > 0 && state.count === 5);
    await save("simwren.ts", project({ extra: `requireFullRoom: true,${cadence}` }));
    const back = tab("a");
    await back.frame(({ tick, state }) => tick === 0 && state.count === 0);
    await changed(({ kept }) => !kept);
    assert.deepEqual(notes, ["Started a new match: the new rules wait for more players."]);
    // The next player starts the match as usual.
    await tab("b").frame();
    await tab("c").frame(({ tick }) => tick > 0);
  });

const failure = /^Started a new match: the new rules failed on the kept state during /;
const cases: [name: string, parts: Parts, note: RegExp][] = [
  [
    "a changed shape",
    { initial: "count: 0, extra: { lives: 3 }" },
    /^Started a new match: \$\.extra\.lives changed in the initial state\.$/,
  ],
  [
    "another number of seats",
    { slots: 4 },
    /^Started a new match: the number of seats changed from 3 to 4\.$/,
  ],
  [
    "a custom host",
    { createHost: "custom" },
    /^Started a new match: the host of this project cannot keep a match\.$/,
  ],
  [
    "a rule that throws on the kept state",
    { rule: 'if (count === 5) throw new Error("no five");' },
    new RegExp(`${failure.source}tick\\.\nError: no five\nat .*simwren\\.ts`),
  ],
  [
    "a view that throws on the kept state",
    { view: 'if (state.count === 5) throw new Error("no view");' },
    new RegExp(`${failure.source}roster reset\\.\nError: no view\nat .*simwren\\.ts`),
  ],
  [
    "an initial state that is not JSON",
    { initial: "count: 0, extra: { bad: Number.NaN }" },
    /^Started a new match: the initial states cannot be compared\.$/,
  ],
];
for (const [name, parts, note] of cases)
  test(`${name} starts a new match with a reason`, { timeout: 60000 }, async t => {
    const game = await start(t);
    const { watch, save, tab, notes, until, changed, post } = game;
    await play(game);
    await save("simwren.ts", project(parts));
    if (parts.createHost) {
      await changed(({ kept }) => !kept);
      assert.equal(watch.status().keepMatch, undefined);
      assert.equal((await post("restart")).ok, false);
    } else {
      const [a, b] = [tab("a"), tab("b")];
      await a.frame(({ tick, state }) => tick > 0 && state.count === 0);
      await b.frame(({ tick, state }) => tick > 0 && state.count === 0);
      if (!watch.status().match) await until(status => status.match !== undefined);
      // The new match works, so the room has not failed.
      assert.equal(watch.status().room.ok, true);
      a.socket.send("1");
      await b.frame(({ state }) => state.count === 1);
    }
    assert.equal(notes.length, 1);
    assert.match(notes[0] ?? "", note);
    assert.equal(watch.status().match?.kept, false);
  });

test("a failed match, a state that is not JSON and an idle room are not kept", {
  timeout: 90000,
}, async t => {
  const game = await start(t);
  const { save, tab, notes, watch } = game;
  await save("simwren.ts", project({ rule: 'if (count === 7) throw new Error("seven");' }));
  // Nobody played, so there is nothing to say.
  assert.deepEqual([notes, watch.status().match], [[], undefined]);
  const { a } = await play(game);
  a.socket.send("2");
  assert.equal((await a.closed)[0], 1011);
  const infinite = "if (count === 5) return { ...state, count, extra: { bad: Infinity } };";
  await save("simwren.ts", project({ rule: infinite }));
  assert.equal((await tab("a").frame()).tick, 0);
  const b = tab("b");
  await b.frame();
  b.socket.send("5");
  await b.frame(({ state }) => state.count === 5);
  await save("simwren.ts", project());
  assert.equal((await tab("a").frame()).tick, 0);
  assert.deepEqual(notes, [
    "Started a new match: the last match stopped with an error.",
    "Started a new match: the state is not plain JSON at $.extra.bad: expected a JSON value with finite numbers.",
  ]);
});

test("rules that also fail from the start stop the room as usual", { timeout: 60000 }, async t => {
  const game = await start(t);
  const { save, tab, watch, notes, until, post, reports } = game;
  await play(game);
  await save("simwren.ts", project({ rule: 'if (count >= 0) throw new Error("always");' }));
  const [a, b] = [tab("a"), tab("b")];
  assert.deepEqual([(await a.closed)[0], (await b.closed)[0]], [1011, 1011]);
  if (watch.status().room.ok) await until(status => !status.room.ok);
  assert.equal(notes.length, 1);
  assert.equal(reports.filter(report => !report.ok && report.code === "room").length, 1);
  const { nextStep, ...refused } = await post("restart");
  assert.deepEqual(refused, { ok: false, code: "room", reason: "The match cannot restart." });
  assert.match(nextStep, /save it/);
});
