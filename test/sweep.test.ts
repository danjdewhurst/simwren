import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { WebSocket } from "ws";
import type { Game } from "../src/game.ts";
import { defineProject } from "../src/project.ts";
import { listenHost } from "../src/server/listen.ts";
import { sweepSeeds } from "../src/testing/sweep.ts";
import { peer } from "./room-peer.ts";

interface Climb {
  seed: number;
  height: number;
}

const game: Game<Climb, number> = {
  slots: 1,
  tickMs: 20,
  initial: () => ({ seed: 0, height: 0 }),
  accepts: (input): input is number => input === 1,
  step: (state, [input]) => ({ ...state, height: state.height + (input ?? 0) }),
};
const settings = {
  gameId: "climb",
  rulesRevision: "1",
  bots: [() => 1],
  maxTicks: 10,
  done: (state: Climb) => state.height > state.seed % 4,
  start: (seed: number): Climb => ({ seed, height: 0 }),
};

function seededProject(more: object = {}, rules: Partial<Game<Climb, number>> = {}) {
  const project = defineProject({ ...game, ...rules }, { ...settings, ...more });
  const { seeded, sweep } = project;
  assert(seeded && sweep);
  return { project, seeded, sweep };
}

test("only a project with start has seeded and sweep, and its other calls keep the fixed state", () => {
  const { start: _start, ...fixed } = settings;
  const plain = defineProject(game, fixed);
  assert.equal("seeded" in plain, false);
  assert.equal("sweep" in plain, false);

  const { project } = seededProject();
  assert.deepEqual(project.playtest(), plain.playtest());
  assert.deepEqual(project.fuzz({ runs: 5 }), plain.fuzz({ runs: 5 }));
});

test("a seeded project plays, replays, retests and fuzzes its own start", () => {
  const { project, seeded } = seededProject({ check: () => undefined });
  const match = seeded(3).playtest();
  assert(match.summary.ok);
  assert.deepEqual(match.trace.initialState, { seed: 3, height: 0 });
  assert.equal(match.trace.version, 1);
  assert(seeded(3).replay(match.trace).ok);
  const wrong = project.replay(match.trace);
  assert(!wrong.ok && wrong.code === "initial");
  assert.equal(wrong.path, "$.seed");
  assert.deepEqual(seeded(3).retestCompletion?.(match.trace), { ok: true, ticks: 4 });

  const broken = seededProject({ invariant: (state: Climb) => (state.seed === 3 ? "three" : undefined) });
  assert(broken.project.fuzz({ runs: 2 }).ok);
  const found = broken.seeded(3).fuzz?.({ runs: 2 });
  assert(found && !found.ok);
  assert.deepEqual(found.trace?.initialState, { seed: 3, height: 0 });
});

test("seeds are unsigned 32-bit integers", () => {
  const { seeded } = seededProject();
  for (const seed of [-1, 0.5, 2 ** 32, Number.NaN]) assert.throws(() => seeded(seed), RangeError);
  assert.equal(Object.is(seeded(-0).playtest().result.state.seed, 0), true);
  assert.equal(seeded(0xffffffff).playtest().result.state.seed, 0xffffffff);
});

test("a seeded project keeps the methods of class rules and the captured identity", () => {
  class Rules implements Game<Climb, number> {
    slots = 1;
    tickMs = 20;
    #size = 1;
    initial() {
      return { seed: 0, height: 0 };
    }
    accepts(input: unknown): input is number {
      return input === this.#size;
    }
    step(state: Climb, inputs: readonly (number | null)[]) {
      return { ...state, height: state.height + (inputs[0] ?? 0) * this.#size };
    }
  }
  class Settings {
    gameId = "climb";
    rulesRevision = "1";
    bots = [() => 1];
    maxTicks = 10;
    offset = 100;
    done(state: Climb) {
      return state.height === 2;
    }
    start(seed: number) {
      return { seed: seed + this.offset, height: 0 };
    }
  }
  const config = new Settings();
  const { seeded } = defineProject(new Rules(), config);
  config.gameId = "other";
  const match = seeded?.(5).playtest();
  assert(match?.summary.ok);
  assert.equal(match.trace.gameId, "climb");
  assert.equal(match.result.state.seed, 105);
  assert(seeded?.(5).replay(match.trace).ok);
  const frozen = defineProject(Object.freeze(new Rules()), config).seeded?.(5).playtest();
  assert(frozen?.summary.ok);
});

test("a seeded project keeps its seed when a plain game restarts through this.initial()", () => {
  // A step at height 1 starts the next round.
  const restarting: Game<Climb & { round: number }, number> = {
    slots: 1,
    tickMs: 20,
    initial: () => ({ seed: 0, height: 0, round: 1 }),
    accepts: (input): input is number => input === 1,
    step(state, [input]) {
      if (state.height) return { ...this.initial(), round: state.round + 1 };
      return { ...state, height: input ?? 0 };
    },
  };
  // An accessor can return a rule that captures its receiver.
  const accessor: typeof restarting = {
    ...restarting,
    get step() {
      return (state: Climb & { round: number }, inputs: readonly (number | null)[]) =>
        restarting.step.call(this, state, inputs);
    },
  };
  const bare: typeof restarting = Object.assign(Object.create(null), restarting);
  for (const rules of [restarting, Object.freeze({ ...restarting }), accessor, bare]) {
    const project = defineProject(rules, {
      gameId: "climb",
      rulesRevision: "1",
      bots: [() => 1],
      maxTicks: 10,
      done: ({ round }) => round === 3,
      start: seed => ({ seed, height: 0, round: 1 }),
      report: ({ seed }) => ({ seed }),
    });
    const seeded = project.seeded?.(7);
    const match = seeded?.playtest();
    assert(match?.result.ok && match.summary.ok);
    assert.deepEqual(match.result.state, { seed: 7, height: 0, round: 3 });
    assert(seeded?.replay(match.trace).ok);
    // A second seed replaces the first in every round.
    const again = seeded?.seeded?.(9).playtest().result;
    assert(again?.ok);
    assert.equal(again.state.seed, 9);
    const swept = seeded?.sweep?.({ seed: 20, runs: 2 });
    assert.deepEqual(swept?.report.seed, { min: 20, mean: 20.5, max: 21 });
    // The project itself keeps the start of the game.
    const fixed = project.playtest().result;
    assert(fixed.ok);
    assert.equal(fixed.state.seed, 0);
  }
});

test("a seeded game with inherited rules still plays from the seed", () => {
  // Another prototype can hold private fields, so its rules keep the original receiver.
  const inherited: typeof game = Object.create({
    ...game,
    step(state: Climb, inputs: readonly (number | null)[]) {
      return game.step(state, inputs);
    },
  });
  const result = defineProject(inherited, settings).seeded?.(5).playtest().result;
  assert(result?.ok);
  assert.equal(result.state.seed, 5);
});

test("a sweep keeps going when a report holds awkward but valid JSON", () => {
  const { sweep } = seededProject({
    report: ({ seed }: Climb) => ({
      detail: { toString: 1 },
      huge: 1e308,
      swing: seed % 2 ? 1e308 : -1e308,
    }),
  });
  const result = sweep?.({ runs: 4 });
  assert.equal(result?.passed, 4);
  assert.deepEqual(Object.keys(result.report), ["huge", "swing"]);
  const { huge, swing } = result.report as Record<string, { min: number; mean: number; max: number }>;
  assert(huge && Math.abs(huge.mean / 1e308 - 1) < 1e-12);
  assert(swing && Number.isFinite(swing.mean) && Math.abs(swing.mean) <= 1e308);
});

test("a sweep summarizes ticks and report fields", () => {
  const { sweep } = seededProject({
    report: ({ seed }: Climb) => ({
      seed,
      even: seed % 2 === 0,
      winner: seed % 3 ? seed % 3 : null,
      name: seed % 2 ? "odd" : "__proto__",
      many: `value ${seed}`,
      long: "x".repeat(65),
      list: [seed],
    }),
  });
  const result = sweep({ seed: 10, runs: 24 });
  assert.deepEqual(result, {
    ok: true,
    gameId: "climb",
    seed: 10,
    runs: 24,
    passed: 24,
    ticks: { min: 1, mean: 2.5, max: 4 },
    report: {
      seed: { min: 10, mean: 21.5, max: 33 },
      even: { true: 12, false: 12 },
      winner: { 1: 8, 2: 8, null: 8 },
      name: { odd: 12, ["__proto__"]: 12 },
    },
    failures: [],
  });
  assert.deepEqual(sweep({ seed: 10, runs: 24 }), result);
  // A text field can have 20 values, but not 21.
  assert.equal(Object.keys(sweep({ runs: 20 }).report.many ?? {}).length, 20);
  assert.equal("many" in sweep({ runs: 21 }).report, false);
  // Defaults.
  assert.deepEqual([sweep().seed, sweep().runs], [1, 100]);
});

test("a sweep continues after each kind of failure and keeps the first 20", () => {
  let calls = 0;
  const { sweep } = seededProject(
    {
      check: ({ seed, height }: Climb) => (seed === 2 && height === 1 ? "too high" : undefined),
      start(seed: number) {
        if (seed === 4) throw new Error("no deal");
        return { seed: seed === 5 ? seed + calls++ : seed, height: 0 };
      },
      report: ({ seed }: Climb) => ({ seed }),
    },
    { step: (state, [input]) => ({ ...state, height: state.seed === 7 ? 0 : state.height + (input ?? 0) }) },
  );
  const result = sweep({ runs: 8 });
  assert.equal(result.ok, false);
  assert.equal(result.passed, 4);
  assert.deepEqual(result.failures, [
    { seed: 2, code: "assertion", tick: 1, reason: "too high" },
    { seed: 4, code: "exception", tick: null, reason: "no deal" },
    { seed: 5, code: "repeatability", tick: 0, reason: "initial() gave another state on replay, at $.seed" },
    { seed: 7, code: "budget", tick: 10, reason: "Match did not finish within the tick budget" },
  ]);
  assert.deepEqual(result.report, { seed: { min: 1, mean: 4.5, max: 8 } });

  const none = seededProject({ check: () => "stop" }).sweep({ runs: 30 });
  assert.equal(none.passed, 0);
  assert.equal(none.ticks, null);
  assert.deepEqual(none.report, {});
  assert.deepEqual(
    none.failures.map(({ seed }) => seed),
    Array.from({ length: 20 }, (_, index) => index + 1),
  );
});

test("a sweep rejects invalid seeds and runs before the first match", () => {
  const play = () => assert.fail("No match should start.");
  for (const options of [
    { runs: 0 },
    { runs: 1.5 },
    { runs: 10_001 },
    { seed: -1 },
    { seed: 0.5 },
    { seed: 2 ** 32 },
    { seed: 0xffffffff, runs: 2 },
  ])
    assert.throws(() => sweepSeeds("climb", play, options), RangeError, JSON.stringify(options));
  assert(seededProject().sweep({ seed: 0xffffffff, runs: 1 }).ok);
});

test("memory does not grow with the number of passed matches", () => {
  setFlagsFromString("--expose-gc");
  const collect = runInNewContext("gc") as () => void;
  const heap: number[] = [];
  const { sweep } = seededProject({
    // Each start holds about 160 KB, and its trace holds further copies. One tick keeps a recorded state.
    done: ({ height }: Climb) => height > 0,
    start: (seed: number) => ({ seed, height: 0, data: Array.from({ length: 20_000 }, (_, i) => i + 0.5) }),
    report({ seed }: Climb) {
      if (seed === 4 || seed === 32) {
        collect();
        heap.push(process.memoryUsage().heapUsed);
      }
      return {};
    },
  });
  assert(sweep({ runs: 32 }).ok);
  const [early = 0, late = 0] = heap;
  assert.equal(heap.length, 2);
  assert(late - early < 3e6, `The heap grew by ${late - early} bytes.`);
});

test("hosts of a seeded project start each round and room from its seed", { timeout: 10_000 }, async t => {
  const { project, seeded } = seededProject({}, { slots: 2, step: state => state });
  async function first(host: ReturnType<typeof project.createHost>) {
    const { port, close } = await listenHost(host, 0, "127.0.0.1");
    t.after(close);
    const seeds: number[] = [];
    // The second player resets the match, so this reads two rounds.
    for (let player = 0; player < 2; player++) {
      const socket = new WebSocket(`ws://127.0.0.1:${port}/play`);
      t.after(() => socket.terminate());
      const [data] = await once(socket, "message", { signal: t.signal });
      seeds.push(JSON.parse(data.toString()).state.seed);
    }
    return seeds;
  }
  assert.deepEqual(await first(project.createHost({})), [0, 0]);
  assert.deepEqual(await first(seeded(9).createHost({})), [9, 9]);

  const host = seeded(9).createRoomHost?.({});
  assert(host);
  const { port, close } = await listenHost(host, 0, "127.0.0.1");
  t.after(close);
  const url = `ws://127.0.0.1:${port}/play`;
  const rooms = new Set<string>();
  for (let room = 0; room < 2; room++) {
    const owner = peer<Climb>(url, { type: "create" });
    t.after(() => owner.socket.terminate());
    await owner.until(frame => frame.phase === "waiting");
    const guest = peer<Climb>(url, { type: "join", invite: owner.seat.invite ?? "" });
    t.after(() => guest.socket.terminate());
    const frame = await guest.until(({ phase }) => phase === "playing");
    assert.equal(frame.state.seed, 9);
    rooms.add(frame.roomId);
  }
  assert.equal(rooms.size, 2);
});

test("a seeded project keeps values that plain rules store on themselves", () => {
  type Cached = Game<Climb, number> & { table?: Map<number, number>; count?: number };
  const lazy: Cached = {
    ...game,
    step(this: Cached, state, [input]) {
      if (!this.table) this.table = new Map([[1, 1]]);
      return { ...state, height: state.height + (this.table.get(input ?? 0) ?? 0) };
    },
  };
  const cached = defineProject(lazy, settings);
  assert(cached.sweep?.({ runs: 3 }).ok);
  assert(cached.seeded?.(2).playtest().summary.ok);

  // A counter on the rules is hidden state, with a seed or without one.
  const counter = (): Cached => ({
    ...game,
    step(this: Cached, state, [input]) {
      this.count = (this.count ?? 0) + 1;
      return { ...state, height: state.height + (input ?? 0) + (this.count > 1 ? 1 : 0) };
    },
  });
  assert.equal(defineProject(counter(), settings).playtest().summary.repeatable, false);
  const report = defineProject(counter(), settings).sweep?.({ runs: 3 });
  assert(report && !report.ok);
  assert.equal(report.failures[0]?.code, "repeatability");
});

test("a value that rules keep from their start stays with its seed", () => {
  type Dealt = Game<Climb, number> & { deck?: number };
  const dealt: Dealt = {
    ...game,
    step(this: Dealt, state, [input]) {
      this.deck ??= this.initial().seed;
      return { seed: this.deck, height: state.height + (input ?? 0) };
    },
  };
  const project = defineProject(dealt, { ...settings, report: ({ seed }) => ({ seed }) });
  const { seeded, sweep } = project;
  assert(seeded && sweep);
  // Neither a match without a seed nor one with another seed can leave its value behind.
  assert.deepEqual(project.playtest().summary.report, { seed: 0 });
  assert.deepEqual(seeded(7).playtest().summary.report, { seed: 7 });
  assert.deepEqual(seeded(8).seeded?.(9).playtest().summary.report, { seed: 9 });
  assert.deepEqual(sweep({ runs: 3 }).report, { seed: { min: 1, mean: 2, max: 3 } });
  assert.deepEqual(project.playtest().summary.report, { seed: 0 });
});
