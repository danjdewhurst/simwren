import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import type { Game, PrivateGame } from "../src/game.ts";
import { WebSocket } from "ws";
import { maxCommandBytes } from "../src/limits.ts";
import { defineProject } from "../src/project.ts";
import { listenHost } from "../src/server/listen.ts";
import { createMatch } from "../src/server/match.ts";
import { runBots, watchPlaytest } from "../src/testing/runner.ts";
import { TraceValidationError } from "../src/testing/trace.ts";
import { peer } from "./room-peer.ts";

const game: Game<number, number> = {
  slots: 1,
  tickMs: 100,
  initial: () => 0,
  accepts: (input): input is number => input === 1,
  step: (state, inputs) => state + (inputs[0] ?? 0),
};
const settings = {
  gameId: "counter",
  rulesRevision: "1",
  bots: [() => 1],
  maxTicks: 2,
  done: (state: number) => state === 2,
};

test("a project checks every tick and keeps the initial state that the bots received", () => {
  let initializations = 0;
  const project = defineProject({ ...game, initial: () => initializations++ }, settings);
  const { trace, result, summary } = project.playtest();
  assert.equal(trace.initialState, 0);
  assert.equal(result.state, 2);
  assert(result.ok);
  assert.equal(summary.repeatable, false);
  assert.equal(summary.ok, false);
  assert.deepEqual(summary.divergence, { tick: 0, path: "$" });
  assert.equal(initializations, 2);
  assert.throws(() => project.replay({ ...trace, gameId: "other" }), RangeError);
  assert.throws(() => project.replay(null), TraceValidationError);
});

test("project bots see their own typed view, reports stay separate from private traces", () => {
  const privateGame: PrivateGame<number, number, string> = {
    ...game,
    view: state => (state ? "one" : "zero"),
  };
  const seen: string[] = [];
  const project = defineProject(privateGame, {
    ...settings,
    bots: [
      view => {
        seen.push(view);
        return 1;
      },
    ],
    report: state => ({ score: state }),
  });
  const { summary, trace } = project.playtest();
  assert.deepEqual(seen, ["zero", "one"]);
  assert.deepEqual(summary, {
    ok: true,
    gameId: "counter",
    ticks: 2,
    repeatable: true,
    report: { score: 2 },
  });
  assert(project.replay(trace).ok);
  assert.throws(
    () => defineProject(game, { ...settings, report: () => ({ bad: Infinity }) }).playtest(),
    TraceValidationError,
  );
});

test("project failures preserve the runner tick and do not call the success report", () => {
  assert.throws(() => defineProject(game, { ...settings, gameId: " " }), TypeError);
  assert.throws(() => defineProject(game, { ...settings, rulesRevision: "" }), TypeError);
  const project = defineProject(game, {
    ...settings,
    check: state => (state === 1 ? "unexpected score" : undefined),
    report: () => assert.fail(),
  });
  const { result, summary, trace } = project.playtest();
  assert(!result.ok);
  assert.equal(result.tick, 1);
  assert.equal(result.code, "assertion");
  assert.equal(trace.steps.length, 1);
  assert.equal(summary.ok, false);
  assert.equal(summary.repeatable, true);
});

test("the runner preserves methods and the captured project identity", () => {
  class Settings {
    gameId = "class";
    rulesRevision = "1";
    bots = [() => 1];
    maxTicks = 2;
    limit = 1;
    check(state: number) {
      return state === this.limit ? "reached limit" : undefined;
    }
    done(state: number) {
      return state === this.limit;
    }
  }
  const config = new Settings();
  const project = defineProject(game, config);
  const { result } = project.playtest();
  assert(!result.ok);
  assert.equal(result.code, "assertion");
  assert.equal(result.reason, "reached limit");
  assert.equal(Reflect.set(project, "gameId", "other"), false);
  assert.equal(Reflect.set(project, "rulesRevision", "2"), false);
  config.gameId = "other";
  assert.equal(project.gameId, "class");
  assert.equal(project.playtest().trace.gameId, "class");
});

test("retest stops at the first failed check even if later states recover", () => {
  const { trace } = defineProject(game, settings).playtest();
  const seen: number[] = [];
  const project = defineProject(game, {
    ...settings,
    check(state, tick) {
      seen.push(tick);
      return state === 1 ? "intermediate failure" : undefined;
    },
  });
  assert.throws(() => project.retest(null), TraceValidationError);
  assert.throws(() => project.retest({ ...trace, gameId: "other" }), RangeError);
  assert.deepEqual(project.retest(trace), {
    ok: false,
    code: "assertion",
    tick: 1,
    reason: "intermediate failure",
  });
  assert.deepEqual(seen, [0, 1]);
});

test("retest checks command legality against the new state before each step", () => {
  const { trace } = defineProject(game, settings).playtest();
  let steps = 0;
  const project = defineProject(
    {
      ...game,
      legal: state => state < 2,
      step(state, inputs) {
        steps++;
        return game.step(state, inputs) + 1;
      },
    },
    { ...settings, check: () => undefined },
  );
  const result = project.retest(trace);
  assert(!result.ok && result.code === "input");
  assert.equal(result.tick, 2);
  assert.equal(result.slot, 0);
  assert.equal(steps, 1);
});

test("project playtests name the callback and field that changed existing data", () => {
  interface Score {
    players: { score: number }[];
  }
  type Take = { take: number };
  const fresh: Game<Score, Take> = {
    slots: 1,
    tickMs: 100,
    initial: () => ({ players: [{ score: 0 }] }),
    accepts: (input): input is Take => typeof input === "object" && input !== null && "take" in input,
    step: ({ players }, [input]) => ({
      players: players.map(player => ({ score: player.score + (input?.take ?? 0) })),
    }),
  };
  const options = {
    ...settings,
    bots: [(): Take => ({ take: 1 })],
    done: (state: Score) => state.players[0]?.score === 2,
  };
  function edit(state: Score) {
    for (const player of state.players) player.score++;
  }
  const state = { target: "state", path: "$.players[0].score" };
  const cases: [string, number, object, Partial<Game<Score, Take>>, object][] = [
    [
      "step",
      1,
      state,
      {
        step(current) {
          edit(current);
          return current;
        },
      },
      {},
    ],
    [
      // A fresh return value does not excuse an edit to the previous state.
      "step",
      1,
      state,
      {
        step(current, inputs) {
          const next = fresh.step(current, inputs);
          edit(current);
          return next;
        },
      },
      {},
    ],
    [
      "step",
      1,
      { target: "inputs", path: "$[0].take" },
      {
        step(current, inputs) {
          const next = fresh.step(current, inputs);
          if (inputs[0]) inputs[0].take = 5;
          return next;
        },
      },
      {},
    ],
    [
      "accepts or legal for slot 0",
      1,
      state,
      {
        legal(current) {
          edit(current);
          return true;
        },
      },
      {},
    ],
    [
      "bot in slot 0",
      1,
      state,
      {},
      {
        bots: [
          (current: Score) => {
            edit(current);
            return { take: 1 };
          },
        ] as unknown as typeof options.bots,
      },
    ],
    [
      "check",
      0,
      state,
      {},
      {
        check(current: Score) {
          edit(current);
          return undefined;
        },
      } as object,
    ],
    [
      // The edit must not count as a completed match.
      "done",
      0,
      state,
      {},
      {
        done(current: Score) {
          edit(current);
          return true;
        },
      },
    ],
  ];
  assert(defineProject(fresh, options).playtest().summary.ok);
  for (const [source, tick, change, rules, overrides] of cases) {
    const { result, summary, trace } = defineProject(
      { ...fresh, ...rules },
      { ...options, ...overrides },
    ).playtest();
    assert(!result.ok && result.code === "mutation", source);
    assert(result.reason.startsWith(`${source} changed `), result.reason);
    assert.deepEqual({ target: result.target, path: result.path }, change);
    assert.equal(result.tick, tick);
    assert.equal(trace.steps.length, 0);
    assert.equal(summary.ok, false);
  }

  const projected: PrivateGame<Score, Take, number> = {
    ...fresh,
    view(current) {
      edit(current);
      return 0;
    },
  };
  const { result } = defineProject(projected, options).playtest();
  assert(!result.ok && result.code === "mutation");
  assert.match(result.reason, /^view for slot 0 changed the existing state at \$\.players\[0\]\.score$/);
});

test("a mutation at a later tick keeps the completed steps and invalid inputs keep their trace path", () => {
  const nested: Game<{ tick: number; log: number[] }, number> = {
    slots: 1,
    tickMs: 100,
    accepts: game.accepts,
    initial: () => ({ tick: 0, log: [] }),
    step(state) {
      // The new state shares the list with the old one.
      if (state.tick === 1) state.log.push(1);
      return { tick: state.tick + 1, log: state.log };
    },
  };
  const late = defineProject(nested, {
    ...settings,
    maxTicks: 3,
    done: state => state.tick === 3,
  }).playtest();
  assert(!late.result.ok && late.result.code === "mutation");
  assert.equal(late.result.tick, 2);
  assert.equal(late.result.ticks, 1);
  assert.equal(late.result.path, "$.log[0]");
  assert.equal(late.trace.steps.length, 1);

  const invalid = defineProject(
    { ...game, accepts: (input): input is number => typeof input === "number" },
    { ...settings, bots: [() => Number.NaN] },
  );
  assert.throws(
    () => invalid.playtest(),
    (error: unknown) => error instanceof TraceValidationError && error.path === "$.steps[0].inputs[0]",
  );
});

test("a mutation report survives values that JSON cannot store and a shared initial state", () => {
  type Loose = { score: unknown };
  const shared: Loose = { score: 0 };
  const cyclic: unknown[] = [];
  cyclic.push(cyclic);
  for (const value of [1n, cyclic, Number.NaN]) {
    shared.score = 0;
    const { result, summary } = defineProject<Loose, number>(
      {
        slots: 1,
        tickMs: 100,
        initial: () => shared,
        accepts: game.accepts,
        step(state) {
          state.score = value;
          return state;
        },
      },
      { ...settings, done: () => false },
    ).playtest();
    assert(!result.ok && result.code === "mutation");
    assert.equal(result.path, "$.score");
    assert.equal(summary.repeatable, false);
  }
});

test("each slot is compared, so later edits cannot hide earlier ones", () => {
  const pair: Game<{ n: number }, { x: number }> = {
    slots: 2,
    tickMs: 100,
    initial: () => ({ n: 0 }),
    accepts: (input): input is { x: number } => typeof input === "object" && input !== null,
    legal(state, slot) {
      state.n += slot ? -1 : 1;
      return true;
    },
    step: state => state,
  };
  const bots = [() => null, () => ({ x: 1.5 })];
  const options = { ...settings, bots, done: () => false };
  const both = defineProject(pair, { ...options, bots: [() => ({ x: 1 }), () => ({ x: 1 })] }).playtest();
  assert(!both.result.ok && both.result.code === "mutation");
  assert.match(both.result.reason, /^accepts or legal for slot 0 changed the existing state at \$\.n$/);

  const clamp = defineProject(
    {
      ...pair,
      legal(_, __, input) {
        input.x = 1;
        return true;
      },
    },
    options,
  ).playtest();
  assert(!clamp.result.ok && clamp.result.code === "mutation");
  assert.equal(clamp.result.target, "inputs");
  assert.equal(clamp.result.path, "$[1].x");
});

test("a bot can reuse its own command object while the rules keep the last command", () => {
  const move = { x: 0 };
  const project = defineProject<{ last: { x: number } | null }, { x: number }>(
    {
      slots: 1,
      tickMs: 100,
      initial: () => ({ last: null }),
      accepts: (input): input is { x: number } => typeof input === "object" && input !== null,
      step: (_, [input]) => ({ last: input ?? null }),
    },
    {
      ...settings,
      bots: [
        () => {
          move.x++;
          return move;
        },
      ],
      done: state => state.last?.x === 2,
    },
  );
  const { summary, trace } = project.playtest();
  assert(summary.ok);
  assert.deepEqual(
    trace.steps.map(step => step.inputs),
    [[{ x: 1 }], [{ x: 2 }]],
  );
});

test("a new key order counts as an edit", () => {
  const { result } = defineProject<Record<string, number>, number>(
    {
      slots: 1,
      tickMs: 100,
      initial: () => ({ a: 1, b: 2 }),
      accepts: game.accepts,
      step(state) {
        const { a = 0 } = state;
        delete state.a;
        state.a = a;
        return state;
      },
    },
    { ...settings, done: () => false },
  ).playtest();
  assert(!result.ok && result.code === "mutation");
  assert.equal(result.path, "$");
});

test("bots that share one command object keep separate commands", () => {
  const move = { x: 0 };
  const share = (x: number) => () => {
    move.x = x;
    return move;
  };
  const { trace } = defineProject<number, { x: number }>(
    {
      slots: 2,
      tickMs: 100,
      initial: () => 0,
      accepts: (input): input is { x: number } => typeof input === "object" && input !== null,
      step: state => state + 1,
    },
    { ...settings, bots: [share(1), share(2)], done: state => state === 1 },
  ).playtest();
  assert.deepEqual(trace.steps[0]?.inputs, [{ x: 1 }, { x: 2 }]);
});

test("rules cannot repair a command that a trace cannot store, and a rejected command comes first", () => {
  const pair: Game<number, { x: number }> = {
    slots: 2,
    tickMs: 100,
    initial: () => 0,
    accepts: (input): input is { x: number } => typeof input === "object" && input !== null,
    legal(_, slot, input) {
      input.x ||= 0;
      return slot === 0 || input.x < 9;
    },
    step: state => state + 1,
  };
  const options = { ...settings, done: (state: number) => state === 1 };
  assert.throws(
    () => defineProject(pair, { ...options, bots: [() => ({ x: NaN }), () => null] }).playtest(),
    (error: unknown) => error instanceof TraceValidationError && error.path === "$.steps[0].inputs[0].x",
  );
  const { result } = defineProject(pair, {
    ...options,
    bots: [() => ({ x: NaN }), () => ({ x: 9 })],
  }).playtest();
  assert(!result.ok && result.code === "input");
  assert.match(result.reason, /slot 1/);
});

test("a snapshot shows one recorded state as one connected player sees it", () => {
  let steps = 0;
  const cards: PrivateGame<{ hands: string[] }, number, { hand: string | undefined }> = {
    slots: 2,
    tickMs: 100,
    initial: () => ({ hands: ["moon", "tide"] }),
    accepts: (input): input is number => input === 1,
    step(state) {
      steps++;
      return state;
    },
    view: (state, slot) => ({ hand: state.hands[slot] }),
  };
  const project = defineProject(cards, { ...settings, bots: [() => null, () => null], done: () => true });
  const state = { hands: ["star", "wave"] };
  assert.deepEqual(project.snapshot(state, 1, 7), {
    slot: 1,
    connected: [true, true],
    state: { hand: "wave" },
    tick: 7,
    ack: 0,
  });
  assert.equal(project.snapshot(state, 0).tick, 0);
  for (const slot of [-1, 2, 0.5, Number.NaN]) {
    assert.throws(() => project.snapshot(state, slot), /Choose a slot from 0 to 1/);
  }
  assert.equal(steps, 0);
  // A public game sends its whole state.
  assert.equal(defineProject(game, settings).snapshot(5, 0).state, 5);
});

test("a playtest that throws still throws the same value and first reports its tick and completed steps", () => {
  const error = Object.freeze(new Error("private detail"));
  for (const thrown of [error, "text", undefined]) {
    const project = defineProject(
      {
        ...game,
        step(state, inputs) {
          if (state === 1) throw thrown;
          return game.step(state, inputs);
        },
      },
      settings,
    );
    const seen: unknown[] = [];
    const caught = (play: () => unknown) => {
      try {
        play();
      } catch (value) {
        return { value };
      }
      return assert.fail("The playtest must throw.");
    };
    assert.deepEqual(
      caught(() => project.playtest()),
      { value: thrown },
    );
    const { value } = caught(() =>
      watchPlaytest(project, ({ tick, trace }) => seen.push(tick, trace().steps.length)),
    );
    assert.equal(value, thrown);
    assert.deepEqual(seen, [2, 1]);
  }
});

test("a refused command that has no JSON text still gives a result", () => {
  const cycle: Record<string, unknown> = {};
  cycle.self = cycle;
  const unreadable = {
    get x() {
      throw new Error("private detail");
    },
  };
  for (const [command, text] of [
    [cycle, "a value without JSON text"],
    [unreadable, "a value without JSON text"],
    [1n, '"<1>"'],
    [undefined, '"<undefined>"'],
    [() => 1, '"<function>"'],
    [-0, '"<-0>"'],
    [{ a: [Infinity] }, '{"a":["<Infinity>"]}'],
  ] as const) {
    const { result } = defineProject(game, { ...settings, bots: [() => command as never] }).playtest();
    assert(!result.ok && result.code === "input");
    assert.deepEqual([result.slot, result.command], [0, text]);
    assert.equal(result.reason, `Check the invalid command from bot in slot 0: ${text}`);
  }
});

test("a playtest normalizes each command as the live match queue does", () => {
  type Go = { dx: number };
  const walk: Game<{ x: number }, Go> = {
    slots: 1,
    tickMs: 100,
    initial: () => ({ x: 0 }),
    accepts: (input): input is Go => typeof input === "object" && input !== null && "dx" in input,
    legal: (_, __, { dx }) => Math.abs(dx) <= 1,
    // An edit of the decoded command is safe here, because no other code holds it.
    normalizeInput: input => Object.assign(input, { dx: Math.max(-1, Math.min(1, input.dx)) }),
    step: ({ x }, [input]) => ({ x: x + (input?.dx ?? 0) }),
  };
  const bot = () => ({ dx: 5 });
  const project = defineProject(walk, {
    ...settings,
    bots: [bot],
    maxTicks: 5,
    done: ({ x }) => x >= 5,
    invariant: ({ x }, tick) => (x > tick ? "Too fast" : undefined),
  });
  const { result, summary, trace } = project.playtest();
  assert(summary.ok, JSON.stringify(result));
  assert.deepEqual(trace.steps[0]?.inputs, [{ dx: 1 }]);

  const live = createMatch(walk);
  for (const step of trace.steps) {
    live.queue(0, bot());
    live.advance();
    assert.deepEqual(live.state, step.expectedState);
  }

  // runBots gives the rules a copy too, so a bot can send the same object again.
  const sent = Object.freeze(bot());
  const played = runBots(walk, { ...walkSettings(() => sent), maxTicks: 5 });
  assert.deepEqual([played.ok, played.state], [true, { x: 2 }]);

  // accepts still judges the raw command, and a report shows it.
  const strict = defineProject(
    { ...walk, accepts: (input): input is Go => (input as Go).dx < 2 },
    walkSettings(bot),
  );
  const refused = strict.playtest().result;
  assert(!refused.ok && refused.code === "input");
  assert.equal(refused.command, '{"dx":5}');
  const illegal = defineProject({ ...walk, legal: () => false }, walkSettings(bot)).playtest().result;
  assert(!illegal.ok && illegal.code === "input");
  assert.equal(illegal.command, '{"dx":5}');
  const lossy = defineProject(
    { ...walk, legal: undefined, normalizeInput: () => ({ dx: NaN }) },
    walkSettings(bot),
  );
  assert.throws(() => lossy.playtest(), { path: "$.steps[0].inputs[0].dx" });
});

function walkSettings(bot: () => { dx: number }) {
  return { ...settings, bots: [bot], done: ({ x }: { x: number }) => x > 1 };
}

test("a playtest projects the final state and refuses a view that JSON changes", () => {
  const over: PrivateGame<number, number, unknown> = {
    ...game,
    view(state) {
      if (state === 2) throw new Error("No winner");
      return state;
    },
  };
  // The end of the match and the last tick of the budget both reach the players.
  for (const done of [settings.done, () => false]) {
    let tick: number | null = null;
    const project = defineProject(over, { ...settings, done });
    assert.throws(
      () =>
        watchPlaytest(project, match => {
          tick = match.tick;
        }),
      /No winner/,
    );
    assert.equal(tick, 2);
  }

  class Point {
    x = 1;
  }
  const loop: unknown[] = [];
  loop.push(loop);
  const cases: [unknown, RegExp?][] = [
    [{ m: new Map() }, /at \$\.m: JSON does not keep the data of a Map$/],
    [{ list: [1, 0 / 0] }, /at \$\.list\[1\]: JSON changes NaN to null$/],
    [{ "odd key": 1n }, /at \$\["odd key"\]: JSON cannot store the type bigint$/],
    [loop, /at \$\[0\]: remove the circular reference$/],
    [undefined, /at \$: JSON cannot store the type undefined$/],
    [[undefined], /at \$\[0\]/],
    [Array(1), /at \$\[0\]/],
    [new Uint8Array(2), /Uint8Array$/],
    [{ run() {} }, /type function$/],
    // JSON stores what toJSON returns.
    [{ toJSON: () => 1n }, /at \$: JSON cannot store the type bigint$/],
    [
      { a: [{ toJSON: () => ({ m: new Map() }) }] },
      /at \$\.a\[0\]\.m: JSON does not keep the data of a Map$/,
    ],
    [{ a: { toJSON: () => ({ b: { toJSON: () => 0 / 0 } }) } }, /at \$\.a\.b: JSON changes NaN to null$/],
    [[{ toJSON() {} }], /at \$\[0\]: JSON cannot store the type undefined$/],
    // A client receives useful data for each of these.
    [{ hand: undefined, x: -0, at: new Date(0), point: new Point(), twice: [cards, cards] }],
    [Object.assign(Object.create(null), { ok: true })],
    [{ card: { id: 1n, toJSON: (key: string) => ({ key }) }, none: { toJSON() {} } }],
    [null],
  ];
  for (const [view, reason] of cases) {
    // Only the final state has the fault.
    const rules: PrivateGame<number, number, unknown> = { ...game, view: state => (state === 2 ? view : 0) };
    const project = defineProject(rules, settings);
    const { result } = project.playtest();
    const fuzz = project.fuzz({ runs: 5 });
    if (!reason) {
      assert(result.ok && fuzz.ok, JSON.stringify([result, fuzz]));
      continue;
    }
    assert(!result.ok && result.code === "assertion" && !fuzz.ok);
    assert.equal(result.tick, 2);
    assert.match(result.reason, reason);
    assert.match(result.reason, /^The view for slot 0 is not JSON /);
    assert.deepEqual([fuzz.code, fuzz.source, fuzz.reason], ["state", "view for slot 0", result.reason]);
    assert.equal(fuzz.trace?.steps.length, fuzz.tick);
  }

  // An error from toJSON would stop a live room at the first snapshot. It is not a failure of the bot.
  const thrower = { list: [{ toJSON: () => assert.fail("No text") }] };
  const broken = defineProject<number, number, unknown>({ ...game, view: () => thrower }, settings);
  let tick: number | null = null;
  assert.throws(
    () =>
      watchPlaytest(broken, match => {
        tick = match.tick;
      }),
    /No text/,
  );
  assert.equal(tick, 0);
  const fuzz = broken.fuzz();
  assert(!fuzz.ok);
  assert.deepEqual(
    [fuzz.code, fuzz.source, fuzz.tick, fuzz.reason],
    ["exception", "view for slot 0", 0, "view for slot 0 threw: No text"],
  );

  // A live room sends the view in the field "state", and toJSON receives that name.
  const keyed = { toJSON: (key: string) => (key === "state" ? 1 : 1n) };
  const rules: PrivateGame<number, number, unknown> = { ...game, view: () => keyed };
  const seen = new Set<unknown>();
  const reader = {
    ...settings,
    commands(view: unknown) {
      seen.add(view);
      return [1];
    },
  };
  for (const project of [defineProject(rules, settings), defineProject(rules, reader)]) {
    const { result } = project.playtest();
    const fuzz = project.fuzz({ runs: 5 });
    assert(result.ok && fuzz.ok, JSON.stringify([result, fuzz]));
  }
  assert.deepEqual([...seen], [1]);
});
const cards = { suit: "moon" };

// Each letter takes two bytes, so the limit counts bytes and not characters.
const plan = (bytes: number) => "é".repeat((bytes - 2) / 2);
const largest = plan(maxCommandBytes);
const over = plan(maxCommandBytes + 2);
const plans: Game<number, string> = {
  slots: 1,
  tickMs: 10,
  initial: () => 0,
  accepts: (input): input is string => typeof input === "string" && !input.startsWith("no"),
  step: (state, [input]) => (input ? input.length : state),
};
function planner(command: string, more = {}) {
  return defineProject(plans, { ...settings, bots: [() => command], done: state => state > 0, ...more });
}

test("both live hosts accept the largest command and close the connection after a larger one", {
  timeout: 10_000,
}, async t => {
  const single = await listenHost(planner("a").createHost({}), 0, "127.0.0.1");
  t.after(single.close);
  const socket = new WebSocket(`ws://127.0.0.1:${single.port}/play`);
  t.after(() => socket.terminate());
  socket.on("error", () => {});
  await once(socket, "message", { signal: t.signal });
  socket.send(JSON.stringify(largest));
  for (;;) {
    const [data] = await once(socket, "message", { signal: t.signal });
    if (JSON.parse(data.toString()).state === largest.length) break;
  }
  socket.send(JSON.stringify(over));
  assert.equal((await once(socket, "close", { signal: t.signal }))[0], 1009);

  const rooms = planner("a").createRoomHost?.({});
  assert(rooms);
  const host = await listenHost(rooms, 0, "127.0.0.1");
  t.after(host.close);
  const player = peer<number>(`ws://127.0.0.1:${host.port}/play`, { type: "create" });
  t.after(() => player.socket.terminate());
  await player.until(({ phase }) => phase === "playing");
  // The longest sequence leaves the least space.
  player.send(largest, undefined, Number.MAX_SAFE_INTEGER);
  assert.equal((await player.until(({ state }) => state > 0)).state, largest.length);
  player.send(over, undefined, Number.MAX_SAFE_INTEGER);
  assert.equal(await player.closed, 1009);

  // The limit counts the command as JSON text, so escapes on the wire do not matter.
  const ascii = peer<number>(`ws://127.0.0.1:${host.port}/play`, { type: "create" });
  t.after(() => ascii.socket.terminate());
  const { epoch } = await ascii.until(({ phase }) => phase === "playing");
  ascii.socket.send(`{"type":"input","epoch":${epoch},"sequence":1,"input":"${"\\u0078".repeat(340)}"}`);
  assert.equal((await ascii.until(({ state }) => state > 0)).state, 340);
  ascii.send("x".repeat(maxCommandBytes - 2), epoch, 2);
  assert.equal((await ascii.until(({ state }) => state > 340)).state, maxCommandBytes - 2);
  ascii.send("x".repeat(maxCommandBytes), epoch, 3);
  assert.equal(await ascii.closed, 1009);
});

test("both live hosts count short numbers at the length that JSON.stringify gives them", {
  timeout: 10_000,
}, async t => {
  const lists: Game<number, number[]> = {
    slots: 1,
    tickMs: 10,
    initial: () => 0,
    accepts: (input): input is number[] => Array.isArray(input),
    step: (state, [input]) => (input ? input.length : state),
  };
  const project = defineProject(lists, { ...settings, bots: [() => [1]], done: state => state > 0 });
  // Each 1e20 takes 5 bytes on the wire and 22 bytes as JSON text.
  const list = (length: number) => `[${Array(length).fill("1e20").join()}]`;
  assert(list(100).length < 512 && JSON.stringify(JSON.parse(list(93))).length <= maxCommandBytes);

  const single = await listenHost(project.createHost({}), 0, "127.0.0.1");
  t.after(single.close);
  const socket = new WebSocket(`ws://127.0.0.1:${single.port}/play`);
  t.after(() => socket.terminate());
  await once(socket, "message", { signal: t.signal });
  socket.send(list(93));
  for (;;) {
    const [data] = await once(socket, "message", { signal: t.signal });
    if (JSON.parse(data.toString()).state === 93) break;
  }
  socket.send(list(100));
  assert.equal((await once(socket, "close", { signal: t.signal }))[0], 1009);

  const rooms = project.createRoomHost?.({});
  assert(rooms);
  const host = await listenHost(rooms, 0, "127.0.0.1");
  t.after(host.close);
  const player = peer<number>(`ws://127.0.0.1:${host.port}/play`, { type: "create" });
  t.after(() => player.socket.terminate());
  const { epoch } = await player.until(({ phase }) => phase === "playing");
  const send = (sequence: number, input: string) =>
    player.socket.send(`{"type":"input","epoch":${epoch},"sequence":${sequence},"input":${input}}`);
  send(1, list(93));
  await player.until(({ state }) => state === 93);
  send(2, list(100));
  assert.equal(await player.closed, 1009);
});

test("a playtest and fuzz refuse a command that the live hosts refuse", () => {
  assert(planner(largest).playtest().summary.ok);
  assert(planner(largest).fuzz().ok);
  // An altered command can grow past the limit. No room gives it to the rules, so it is not a defect.
  type Build = { plan: string; layer: number };
  const build = { plan: "x".repeat(maxCommandBytes - 21), layer: 1 };
  assert.equal(JSON.stringify(build).length, maxCommandBytes);
  const builder: Game<number, Build> = {
    slots: 1,
    tickMs: 10,
    initial: () => 0,
    accepts: (input): input is Build => typeof input === "object" && input !== null && "plan" in input,
    step: state => state + 1,
  };
  assert(
    defineProject(builder, { ...settings, bots: [() => build], done: () => false, maxTicks: 20 }).fuzz().ok,
  );
  const { result } = planner(over).playtest();
  assert(!result.ok && result.code === "input");
  assert.deepEqual([result.slot, result.tick], [0, 1]);
  assert.match(
    result.reason,
    /^The command from bot in slot 0 has 2050 bytes of JSON text\. .* at most 2048$/,
  );
  const bot = planner(over).fuzz();
  const listed = planner("a", { done: () => false, maxTicks: 20, commands: () => [over] }).fuzz();
  for (const fuzz of [bot, listed]) {
    assert(!fuzz.ok);
    assert.deepEqual([fuzz.code, fuzz.source], ["state", "command from slot 0"]);
    assert.match(fuzz.reason, /has 2050 bytes/);
  }
  // The rules never carry out a command that they refuse, so its size does not matter.
  assert(planner("a", { commands: () => [`no${over}`] }).fuzz().ok);
});

test("a playtest fails if done is true before the first step", () => {
  const broken: Game<number, number> = { ...game, step: () => assert.fail("The rules never run") };
  const project = defineProject(broken, { ...settings, done: () => true });
  const { result, summary } = project.playtest();
  assert(!result.ok && result.code === "config");
  assert.deepEqual([result.tick, summary.ok], [0, false]);
  assert.match(result.reason, /^done returned true before the first step/);
  const fuzz = project.fuzz();
  assert(!fuzz.ok);
  assert.deepEqual([fuzz.code, fuzz.source, fuzz.tick, fuzz.reason], ["assertion", "done", 0, result.reason]);
  // Zero ticks ask only for the initial state.
  const start = defineProject(broken, { ...settings, maxTicks: 0, done: () => true });
  assert(start.playtest().summary.ok);
  assert(start.fuzz().ok);
});

test("a playtest keeps stepping after the end but records only the match", () => {
  const checked: number[] = [];
  function play(step: typeof game.step) {
    const project = defineProject(
      { ...game, step },
      {
        ...settings,
        check: (_, tick) => void checked.push(tick),
        report: state => ({ state }),
      },
    );
    let tick: number | null = null;
    try {
      return {
        ...watchPlaytest(project, match => {
          tick = match.tick;
        }),
        tick,
      };
    } catch {
      return { result: undefined, summary: undefined, trace: undefined, tick };
    }
  }
  const sound = play((state, inputs) => state + (inputs[0] ?? 1));
  assert(sound.result?.ok);
  assert.deepEqual(sound.summary, {
    ok: true,
    gameId: "counter",
    ticks: 2,
    repeatable: true,
    report: { state: 2 },
  });
  assert.equal(sound.trace?.steps.length, 2);
  assert.deepEqual(checked, [0, 1, 2]);

  const words = ["one", "two"];
  const thrown = play((state, inputs) => {
    if (!words[state]) throw new Error("No word");
    return state + (inputs[0] ?? 0);
  });
  assert.deepEqual([thrown.result, thrown.tick], [undefined, 3]);
  const invalid = play((state, inputs) => (state === 2 ? NaN : state + (inputs[0] ?? 0)));
  assert.deepEqual([invalid.result, invalid.tick], [undefined, 3]);
});

test("a playtest replays with another clock and restores the clock", () => {
  const { Date: before } = globalThis;
  const now = performance.now;
  const clocks: [string, () => unknown][] = [
    ["Date.now", () => Math.floor(Date.now() / 1000)],
    // UTC, because summer time can move the first read by another hour.
    ["new Date", () => new Date().getUTCHours() >= 12],
    ["month", () => new Date().getMonth()],
    ["year", () => new Date().getFullYear()],
    ["Date()", () => Date().slice(0, 3)],
    ["performance.now", () => Math.floor(performance.now() / 60_000)],
  ];
  for (const [name, read] of clocks) {
    const start: Game<{ n: number; at: unknown }, number> = {
      slots: 1,
      tickMs: 100,
      initial: () => ({ n: 0, at: read() }),
      accepts: game.accepts,
      step: state => ({ ...state, n: state.n + 1 }),
    };
    const options = { ...settings, done: ({ n }: { n: number }) => n === 2 };
    assert.deepEqual(
      defineProject(start, options).playtest().summary.divergence,
      { tick: 0, path: "$.at" },
      name,
    );
    const step: typeof start = {
      ...start,
      initial: () => ({ n: 0, at: null }),
      step: state => ({ n: state.n + 1, at: read() }),
    };
    const { summary } = defineProject(step, options).playtest();
    assert.deepEqual(summary.divergence, { tick: 1, path: "$.at" }, name);
    const fuzz = defineProject(step, options).fuzz({ runs: 1 });
    assert(!fuzz.ok && fuzz.code === "repeatability", name);
    assert.equal(fuzz.tick, 1);
  }
  // Other uses of Date keep their results.
  const fixed: Game<number, number> = {
    ...game,
    step(state, inputs) {
      assert.equal(new Date(5).getTime() + Date.UTC(1970, 0), 5);
      assert(new Date(5) instanceof Date);
      return game.step(state, inputs);
    },
  };
  assert(defineProject(fixed, settings).playtest().summary.ok);
  const thrower = defineProject({ ...game, step: () => assert.fail() }, settings);
  assert.throws(() => thrower.playtest());
  assert.equal(globalThis.Date, before);
  assert.equal(performance.now, now);
  assert.equal(Object.hasOwn(performance, "now"), false);
});

test("the tools call cadence.urgent on the ticks that a live room does", () => {
  const seen = new Set<number>();
  function cadence(urgent: (state: number) => boolean) {
    const rules: Game<number, number> = { ...game, step: state => state + 1, cadence: { every: 4, urgent } };
    return defineProject(rules, { ...settings, maxTicks: 8, done: state => state === 8 });
  }
  // A second answer can differ, because a game can remember what it sent.
  const sound = cadence(state => !seen.has(state) && !!seen.add(state));
  assert(sound.playtest().summary.ok);
  // The last ones come from the idle ticks after the end.
  assert.deepEqual([...seen], [1, 2, 3, 5, 6, 7, 9, 10, 11, 13, 14, 15, 17, 18]);
  assert(sound.fuzz().ok);
  const broken = cadence(state => {
    if (state === 3) throw new Error("No winner yet");
    return false;
  });
  let tick: number | null = null;
  assert.throws(
    () =>
      watchPlaytest(broken, match => {
        tick = match.tick;
      }),
    /No winner yet/,
  );
  assert.equal(tick, 3);
  const result = broken.fuzz();
  assert(!result.ok);
  assert.deepEqual([result.code, result.reason], ["exception", "cadence.urgent threw: No winner yet"]);
});

test("a playtest notes settings that private rooms refuse and still passes", () => {
  const cases: [Partial<Game<number, number>>, RegExp][] = [
    [{ tickMs: 1000 / 30 }, /for tickMs\.$/],
    [{ tickMs: 0 }, /for tickMs\.$/],
    [{ slots: 65 }, /from 1 to 64 for slots\.$/],
    [{ cadence: { every: 0 } }, /cadence\.every/],
    [{ batch: { limit: 65, select: () => null } }, /batch\.limit from 1 to 64/],
    [{ batch: { limit: 8, select: () => null }, inputPolicy: "first" }, /without inputPolicy\.$/],
  ];
  for (const [change, reason] of cases) {
    const rules = { ...game, ...change };
    const project = defineProject(rules, { ...settings, bots: Array(rules.slots).fill(() => 1) });
    const { summary } = project.playtest();
    assert(summary.ok);
    assert.match(summary.note ?? "", /^Private rooms cannot host this game\. /);
    assert.match(summary.note ?? "", reason);
    assert.throws(() => project.createRoomHost?.({}), reason);
  }
  const fractional = { ...game, tickMs: 1000 / 30, cadence: { every: 2 } };
  assert.equal("note" in defineProject(fractional, settings).playtest().summary, false);
});
