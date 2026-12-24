import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { game as seedDash } from "../examples/seed-dash/game.ts";
import { type Move as ThornwallMove, game as thornwall } from "../examples/thornwall/game.ts";
import { type Command as TideCommand, createTideCall } from "../examples/tide-call/game.ts";
import { type Move as WildwoodMove, game as wildwood } from "../examples/wildwood/game.ts";
import { anyOf, type CommandOf, command, flag, integer, oneOf, text } from "../src/input.ts";

const move = command({ x: integer(-3, 12), run: flag(), tool: oneOf("axe", 2, false) });
type Move = CommandOf<typeof move>;

type Same<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

test("a command shape supplies the type", () => {
  const exact: Same<Move, { x: number; run: boolean; tool: "axe" | 2 | false }> = true;
  const value: unknown = { x: 1, run: true, tool: "axe" };
  assert(exact && move.accepts(value));
  const narrowed: Move = value;
  assert.equal(narrowed.x, 1);
  // @ts-expect-error A shape needs fields from integer, flag, oneOf or text.
  assert.throws(() => command({ x: 3 }), { name: "TypeError", message: /"x"/ });
});

test("each field checks its bounds and type", () => {
  const accepts = (change: object) => move.accepts({ x: 0, run: true, tool: "axe", ...change });
  for (const x of [-3, -0, 0, 12]) assert(accepts({ x }), String(x));
  for (const x of [-4, 13, 0.5, NaN, Infinity, "1", 1n, null, undefined, [1], new Number(1)])
    assert(!accepts({ x }), typeof x);
  for (const run of [0, "true", null, new Boolean(true)]) assert(!accepts({ run }));
  for (const tool of ["axe", 2, false]) assert(accepts({ tool }));
  for (const tool of ["", "AXE", "2", true, 0, null, ["axe"]]) assert(!accepts({ tool }));
  const widest = command({ id: integer(Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER) });
  assert(widest.accepts({ id: Number.MAX_SAFE_INTEGER }));
  assert(!widest.accepts({ id: Number.MAX_SAFE_INTEGER + 1 }));
});

test("invalid declarations fail at once", () => {
  for (const [min, max] of [
    [1, 0],
    [0.5, 2],
    [0, Infinity],
    [NaN, 1],
    [0, 2 ** 53],
  ] as const)
    assert.throws(() => integer(min, max), RangeError);
  assert.throws(() => oneOf(), RangeError);
  assert.throws(() => oneOf(NaN), RangeError);
  // @ts-expect-error JSON objects are compared by identity, so they cannot be literals.
  assert.throws(() => oneOf({}), RangeError);
  const fields = (count: number) =>
    Object.fromEntries(Array.from({ length: count }, (_, i) => ["f" + i, flag()]));
  assert.throws(() => command({}), RangeError);
  assert.throws(() => command(fields(33)), RangeError);
  const full = Object.fromEntries(Array.from({ length: 32 }, (_, i) => ["f" + i, true]));
  assert(command(fields(32)).accepts(full));
});

test("normalizeInput returns a fresh command in declared order without -0", () => {
  const input: Move = { tool: 2, run: false, x: -0 };
  const result = move.normalizeInput(input);
  assert.deepEqual(result, { x: 0, run: false, tool: 2 });
  assert.equal(JSON.stringify(result), '{"x":0,"run":false,"tool":2}');
  assert(Object.is(input.x, -0));
  const zero = command({ side: oneOf(0, 1) });
  assert(zero.accepts({ side: -0 }));
  assert(Object.is(zero.normalizeInput({ side: 0 }).side, 0));
});

test("text checks its length, then its pattern", () => {
  const id = command({ id: text({ min: 2, max: 4, pattern: /^[a-z]+$/i }) });
  for (const value of ["ab", "ABCD"]) assert(id.accepts({ id: value }));
  for (const value of ["", "a", "abcde", "a1", "ab\n", 12, null, undefined, ["ab"], new String("ab")])
    assert(!id.accepts({ id: value }), String(value));
  const guess = command({ guess: text({ max: 3 }) });
  // An emoji has two code units.
  for (const value of ["a", "abc", "🌊a"]) assert(guess.accepts({ guess: value }));
  for (const value of ["", "abcd", "🌊🌊"]) assert(!guess.accepts({ guess: value }));
  assert(command({ note: text({ min: 0, max: 0 }) }).accepts({ note: "" }));
  // The same answer each time, also if the author changes the pattern later.
  const pattern = /^a+$/;
  const fixed = command({ word: text({ max: 9, pattern }) });
  pattern.compile("^b+$");
  for (let i = 0; i < 3; i++) assert(fixed.accepts({ word: "aa" }) && !fixed.accepts({ word: "bb" }));

  // A long text never reaches a slow pattern. This one would run for much longer than the test.
  const slow = command({ word: text({ max: 8, pattern: /^(a+)+$/ }) });
  assert(!slow.accepts({ word: "a".repeat(60) + "!" }));

  for (const size of [
    { max: 0 },
    { max: 1025 },
    { max: 1.5 },
    { max: NaN },
    { min: -1, max: 1 },
    { min: 3, max: 2 },
  ])
    assert.throws(() => text(size), RangeError);
  // @ts-expect-error A text needs a limit.
  assert.throws(() => text({}), RangeError);
  for (const flags of ["g", "y"])
    assert.throws(() => text({ max: 1, pattern: new RegExp("a", flags) }), /g or y flag/);
});

test("anyOf accepts each form, supplies the union type and normalizes with the matching form", () => {
  const build = command({ build: integer(0, 9) });
  const order = anyOf("ready", "restart", build, command({ sell: integer(0, 9), all: flag() }));
  type Order = CommandOf<typeof order>;
  const exact: Same<Order, "ready" | "restart" | { build: number } | { sell: number; all: boolean }> = true;
  const value: unknown = { build: 1 };
  assert(exact && order.accepts(value));
  const narrowed: Order = value;
  assert.deepEqual(narrowed, value);
  for (const good of ["ready", "restart", { build: 0 }, { all: true, sell: 9 }]) assert(order.accepts(good));
  for (const bad of ["", "Ready", null, undefined, 1, [], {}, ["ready"], new String("ready"), { build: 10 }])
    assert(!order.accepts(bad), String(bad));
  for (const bad of [{ build: 1, sell: 1 }, { sell: 1 }, { build: 1, all: true }])
    assert(!order.accepts(bad));

  assert.equal(order.normalizeInput("ready"), "ready");
  const input = { all: true, sell: -0 };
  const normal = order.normalizeInput(input);
  assert.equal(JSON.stringify(normal), '{"sell":0,"all":true}');
  assert.notEqual(normal, input);
  assert.deepEqual(order.normalizeInput({ build: -0 }), { build: 0 });

  // The first matching form wins, so its field order applies. Both forms accept 1.
  const twice = anyOf(command({ a: integer(0, 1), b: flag() }), command({ b: flag(), a: integer(1, 2) }));
  assert.equal(JSON.stringify(twice.normalizeInput({ b: true, a: 1 })), '{"a":1,"b":true}');
  assert.equal(JSON.stringify(twice.normalizeInput({ a: 2, b: true })), '{"b":true,"a":2}');

  // A list from another module keeps its types.
  const forms = ["ready" as const, build];
  const spread = anyOf(...forms);
  const listed: Same<CommandOf<typeof spread>, "ready" | { build: number }> = true;
  assert(listed && spread.accepts("ready") && spread.accepts({ build: 2 }));

  const { proxy, revoke } = Proxy.revocable({}, {});
  revoke();
  assert.equal(order.accepts(proxy), false);

  // A form can be a group of forms. A later edit to a shape does not change the group.
  const group = anyOf(anyOf("a", build), "b");
  build.accepts = (value): value is { build: number } => value === 7;
  for (const good of ["a", "b", { build: 3 }]) assert(group.accepts(good));
  assert(!group.accepts(7) && !order.accepts(7));

  assert.throws(() => anyOf(), RangeError);
  assert.throws(() => anyOf("a", "a"), /"a" is in the list twice/);
  assert.throws(() => anyOf(...Array.from({ length: 33 }, (_, i) => "w" + i)), RangeError);
  // @ts-expect-error A number is no command form.
  assert.throws(() => anyOf(3), TypeError);
  // @ts-expect-error A field is no command form.
  assert.throws(() => anyOf(flag()), TypeError);
  // @ts-expect-error A check without a type predicate has no command type.
  anyOf({ accepts: () => true, normalizeInput: (value: unknown) => value });
});

test("a later edit to the fields does not change the shape", () => {
  const fields = { x: integer(0, 1) };
  const shape = command(fields);
  fields.x.matches = (value): value is number => value === 9;
  fields.x = integer(5, 6);
  assert(shape.accepts({ x: 1 }));
  assert(!shape.accepts({ x: 9 }));
});

test("a __proto__ field is ordinary data", () => {
  const shape = command({ ["__proto__"]: integer(0, 5) });
  const input: unknown = JSON.parse('{"__proto__":1}');
  assert(shape.accepts(input));
  const result = shape.normalizeInput(input);
  assert.equal(Object.getPrototypeOf(result), Object.prototype);
  assert.equal(JSON.stringify(result), '{"__proto__":1}');
  assert(!shape.accepts({ __proto__: 1 }));
  assert(!move.accepts(JSON.parse('{"x":1,"run":true,"tool":"axe","__proto__":{}}')));
});

test("a symbol field is absent from the check and the type", () => {
  const token = Symbol("token");
  const shape = command({ x: flag(), [token]: flag() });
  const value: CommandOf<typeof shape> = { x: true };
  assert(shape.accepts(value));
  assert.deepEqual(shape.normalizeInput(value), { x: true });
  // @ts-expect-error The command has no symbol field.
  assert.equal(value[token], undefined);
});

test("the module has no imports", () => {
  assert.doesNotMatch(readFileSync("src/input.ts", "utf8"), /\bimport\b|\bprocess\b|\bwindow\b|\bdocument\b/);
});

// The guards that Seed Dash and Wildwood wrote by hand before they used command shapes.
const before = {
  seedDash: {
    accepts(value: unknown) {
      if (!value || typeof value !== "object") return false;
      const { x, y } = value as { x: number; y: number };
      return (
        Number.isInteger(x) &&
        x >= 0 &&
        x < 13 &&
        Number.isInteger(y) &&
        y >= 0 &&
        y < 9 &&
        Object.keys(value).length === 2
      );
    },
    normalizeInput: ({ x, y }: { x: number; y: number }) => ({ x: x === 0 ? 0 : x, y: y === 0 ? 0 : y }),
  },
  wildwood: {
    accepts(value: unknown) {
      if (!value || typeof value !== "object" || Array.isArray(value)) return false;
      const { x, z, jump, sprint } = value as WildwoodMove;
      return (
        Number.isInteger(x) &&
        Math.abs(x) <= 100 &&
        Number.isInteger(z) &&
        Math.abs(z) <= 100 &&
        Number.isSafeInteger(jump) &&
        jump >= 0 &&
        typeof sprint === "boolean" &&
        Object.keys(value).length === 4
      );
    },
    normalizeInput: ({ x, z, jump, sprint }: WildwoodMove) => ({
      x: x + 0,
      z: z + 0,
      jump: jump + 0,
      sprint,
    }),
  },
};
const games = [
  { name: "Seed Dash", now: seedDash, old: before.seedDash, base: { x: 6, y: 4 } },
  { name: "Wildwood", now: wildwood, old: before.wildwood, base: { x: 5, z: -5, jump: 1, sprint: true } },
] as const;

const samples: unknown[] = [
  ...[0, -0, 1, -1, 8, 9, 12, 13, 99, 100, 101, -99, -100, -101, 0.5, 8.5, 1e-320],
  ...[2 ** 31, 2 ** 53 - 1, 2 ** 53, -(2 ** 53), 1e308, NaN, Infinity, -Infinity],
  ...[true, false, null, undefined, "", "0", "1", "true", "__proto__", 1n, Symbol("x"), () => 1],
  ...[[], [1], {}, { valueOf: () => 1 }, new Number(1), new Boolean(true), new Date(1)],
];

/** Every pair of field values, then each change of object shape. All have plain data properties. */
function* commands(base: Record<string, unknown>) {
  yield* samples;
  const keys = Object.keys(base);
  for (const a of keys)
    for (const b of keys)
      if (a < b) for (const x of samples) for (const y of samples) yield { ...base, [a]: x, [b]: y };
  for (const value of samples) {
    yield { ...base, extra: value };
    yield { ...base, [Symbol.iterator]: value };
    yield { ...base, ["__proto__"]: value };
    yield { ...base, constructor: value };
    yield Object.defineProperty({ ...base }, "hidden", { value });
  }
  for (const key of keys) {
    const { [key]: value, ...rest } = base;
    yield rest;
    yield { ...rest, [key.toUpperCase()]: value };
    yield { ...rest, ["__proto__"]: value };
    yield { [key]: value };
  }
  yield Object.fromEntries(Object.entries(base).reverse());
  yield Object.assign(Object.create(null), base);
  yield Object.assign(Object.create({ inherited: 1 }), base);
  yield Object.assign(Object.create(null), base, { extra: 1 });
  yield Object.assign(new (class Input {})(), base);
  yield Object.assign(new Map(), base);
  yield Object.assign(() => 1, base);
  yield Object.freeze({ ...base });
  yield new Proxy({ ...base }, {});
  yield Object.values(base);
  yield Object.assign([1], base);
  yield new Array(keys.length);
  yield Object.assign(new Array(keys.length), { 0: 1 });
  yield new Uint8Array(keys.length);
}

test("Seed Dash and Wildwood accept and normalize the same commands as before", () => {
  for (const { name, now, old, base } of games) {
    let accepted = 0;
    let refused = 0;
    for (const value of commands(base)) {
      const expected = old.accepts(value);
      assert.equal(now.accepts(value), expected, name);
      if (!expected) {
        refused++;
        continue;
      }
      accepted++;
      const normal = now.normalizeInput?.(value as never);
      assert.deepEqual(normal, old.normalizeInput(value as never));
      assert.equal(JSON.stringify(normal), JSON.stringify(old.normalizeInput(value as never)));
    }
    assert(accepted > 50 && refused > 1000, `${name}: ${accepted} accepted, ${refused} refused`);
  }
});

// JSON cannot make any of these values, so no network command or saved trace can hold one.
test("Seed Dash and Wildwood now refuse accessors, inherited fields and an array with field names", () => {
  let reads = 0;
  for (const { now, old, base } of games) {
    const [first = "", ...others] = Object.keys(base);
    const value = Object.entries(base)[0]?.[1];
    const accessor = Object.defineProperty({ ...base }, first, {
      enumerable: true,
      get() {
        reads++;
        return value;
      },
    });
    const inherited = Object.assign(
      Object.create(base),
      Object.fromEntries(["a", ...others].map(k => [k, 1])),
    );
    const hidden = Object.defineProperty({ ...base, extra: 1 }, first, { enumerable: false });
    for (const changed of [accessor, hidden]) assert.equal(old.accepts(changed), true);
    reads = 0;
    for (const changed of [accessor, inherited, hidden]) assert.equal(now.accepts(changed), false);
    assert.equal(reads, 0);

    // The previous guards passed these exceptions to the caller.
    const { proxy: revoked, revoke } = Proxy.revocable({ ...base }, {});
    revoke();
    const fail = () => {
      throw new Error("trap");
    };
    for (const hostile of [
      revoked,
      new Proxy({ ...base }, { ownKeys: fail }),
      new Proxy({ ...base }, { getOwnPropertyDescriptor: fail }),
      Object.defineProperty({ ...base }, first, { enumerable: true, get: fail }),
    ])
      assert.equal(now.accepts(hostile), false);
  }
  const named = Object.assign([], { x: 6, y: 4 });
  assert.equal(before.seedDash.accepts(named), true);
  assert.equal(seedDash.accepts(named), false);
  const parent = Object.assign(Object.create({ x: 6, y: 4 }), { a: 1, b: 2 });
  assert.equal(before.seedDash.accepts(parent), true);
  assert.equal(seedDash.accepts(parent), false);
});

// The guards that Thornwall and Tide Call wrote by hand before they used anyOf.
function thornwallBefore(value: unknown) {
  if (value === "ready" || value === "restart") return true;
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  if (Object.keys(value).length !== 1) return false;
  const cell = "build" in value ? value.build : "sell" in value ? value.sell : undefined;
  return Number.isInteger(cell) && Number(cell) >= 0 && Number(cell) < 135;
}
function tideCallBefore(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { dealId, round, card, rematch } = value as Record<string, unknown>;
  if (!Object.hasOwn(value, "dealId") || typeof dealId !== "string" || !/^[a-f0-9]{64}$/.test(dealId))
    return false;
  const fields = Object.keys(value).length;
  if (Object.hasOwn(value, "rematch")) return fields === 2 && rematch === true;
  const whole = (value: unknown, max: number) =>
    Number.isInteger(value) && Number(value) >= 1 && Number(value) <= max;
  return fields === 3 && whole(round, 5) && whole(card, 15);
}

test("Thornwall and Tide Call accept the same commands as before", () => {
  const dealId = "0123456789abcdef".repeat(4);
  const choice: TideCommand = { dealId, round: 2, card: 7 };
  const again: TideCommand = { dealId, rematch: true };
  const build: ThornwallMove = { build: 5 };
  const texts = [
    dealId.toUpperCase(),
    dealId.slice(1),
    dealId + "0",
    dealId + "\n",
    dealId.replace("0", "g"),
  ];
  const words = ["ready", "restart", "Ready", "start", ...texts, dealId, 134, 135, 5, 6, 15, 16];
  for (const { name, now, old, bases } of [
    { name: "Thornwall", now: thornwall, old: thornwallBefore, bases: [build, { sell: 5 }] },
    { name: "Tide Call", now: createTideCall("a"), old: tideCallBefore, bases: [choice, again] },
  ]) {
    let accepted = 0;
    let refused = 0;
    const check = (value: unknown) => {
      const expected = old(value);
      assert.equal(now.accepts(value), expected, name);
      if (expected) {
        accepted++;
        // Only -0 and the field order can change, and JSON has no -0.
        const normal = now.normalizeInput?.(value as never);
        assert.deepEqual(JSON.parse(JSON.stringify(normal)), JSON.parse(JSON.stringify(value)));
      } else refused++;
    };
    for (const word of words) check(word);
    for (const base of bases) {
      for (const value of commands({ ...base })) check(value);
      for (const key of ["build", "sell", "dealId", "round", "card", "rematch"])
        for (const value of [...samples, ...words]) check({ ...base, [key]: value });
    }
    assert(accepted > 20 && refused > 400, `${name}: ${accepted} accepted, ${refused} refused`);
  }
});
