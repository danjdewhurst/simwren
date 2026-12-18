import assert from "node:assert/strict";
import test from "node:test";
import { simulate } from "../src/game.ts";
import { createInventory, type InventoryCommand, type Stack } from "../src/inventory.ts";
import { frames, game, inventory, workshop } from "../examples/inventory/game.ts";

const tree = { type: "collect", resource: "tree" } as const;
const give = { type: "transfer", item: "wood", count: 2, to: 1 } as const;
const craft = { type: "craft", recipe: "axe" } as const;
const equip = { type: "equip", item: "axe" } as const;
const release = { type: "unequip", slot: "hand" } as const;
const wood = (count: number) => ({ item: "wood", count });
const stone = { item: "stone", count: 1 };
const axe = { item: "axe", count: 1 };
const pick = { item: "pick", count: 1 };
function packed(bag: Stack[], equipped: string[] = []) {
  return { bag, equipped };
}
function state(first: ReturnType<typeof packed>, second = packed([])) {
  return inventory.restore({ ...inventory.initial(), players: [first, second] });
}

test("slot order resolves a race once, including after JSON restore and replay", () => {
  const before = JSON.stringify(frames);
  const race = simulate(game, frames.slice(0, 1));
  assert.deepEqual(race.players, [packed([wood(2), wood(1)]), packed([])]);
  assert.deepEqual(race.available, ["rock"]);
  assert.equal(game.legal?.(race, 1, tree), false);
  assert.deepEqual(game.step(race, [null, tree]), race);
  let restored = inventory.initial();
  for (const [i, frame] of frames.entries()) {
    restored = inventory.restore(JSON.parse(JSON.stringify(game.step(restored, frame))));
    assert.deepEqual(restored, simulate(game, JSON.parse(before).slice(0, i + 1)));
  }
  assert.deepEqual(restored.players, [packed([wood(2)]), packed([], ["axe"])]);
  assert.deepEqual(game.view(restored, 1), { bag: [], equipped: ["axe"], available: [] });
  const view = game.view(restored, 0);
  assert.deepEqual(view, { bag: [wood(2)], equipped: [], available: [] });
  view.bag.pop();
  assert.deepEqual(restored.players[0], packed([wood(2)]));
  assert.throws(() => game.view(restored, 2), RangeError);
  assert.equal(JSON.stringify(frames), before);
});

test("a failed operation rolls back all debits and partial credits", () => {
  const cases: [ReturnType<typeof state>, InventoryCommand][] = [
    [state(packed([wood(1), stone])), tree],
    [state(packed([wood(2)]), packed([wood(1), stone])), give],
    [state(packed([wood(1)])), give],
    [state(packed([wood(2)])), { ...give, to: 0 }],
    [state(packed([wood(2)])), craft],
    [state(packed([wood(2), { item: "stone", count: 2 }])), craft],
    [state(packed([wood(2), stone], ["axe"])), release],
    [state(packed([wood(2)], ["pick"])), equip],
  ];
  for (const [start, input] of cases) {
    const before = structuredClone(start);
    assert.equal(inventory.legal(start, 0, input), false);
    const next = inventory.step(start, [input, null]);
    assert.deepEqual(next, before);
    assert.deepEqual(start, before);
    assert.notEqual(next.players, start.players);
  }
  const blocked = state(packed([stone, axe]));
  assert.deepEqual(inventory.step(blocked, [tree, tree]).players, [
    packed([stone, axe]),
    packed([wood(2), wood(1)]),
  ]);
});

test("equipment swaps use the space the new tool releases", () => {
  const start = state(packed([stone, axe], ["pick"]));
  const swapped = inventory.step(start, [equip, null]);
  assert.deepEqual(swapped.players[0], packed([stone, pick], ["axe"]));
  assert.deepEqual(start.players[0], packed([stone, axe], ["pick"]));
  const empty = state(packed([], ["axe"]));
  assert.deepEqual(inventory.step(empty, [release, null]).players[0], packed([axe]));
});

test("concurrent transfers recheck the recipient and cannot spend a new gift", () => {
  const rules = createInventory({ ...workshop, slots: 3 });
  const start = rules.restore({
    ...rules.initial(),
    players: [packed([wood(1), wood(1)]), packed([wood(2)]), packed([axe])],
  });
  const send = { ...give, to: 2 };
  assert.deepEqual(rules.step(start, [send, send, null]).players, [
    packed([]),
    packed([wood(2)]),
    packed([axe, wood(2)]),
  ]);
  assert.deepEqual(rules.step(start, [send, null, give]).players, [
    packed([]),
    packed([wood(2)]),
    packed([axe, wood(2)]),
  ]);
});

test("the host rejects forged commands, unknown IDs and invalid integers", () => {
  for (const value of [
    null,
    [],
    { ...tree, from: 1 },
    { ...tree, count: 1 },
    { ...tree, resource: "constructor" },
    { ...give, to: 2 },
    { ...give, to: -0 },
    { ...equip, item: "wood" },
    { ...release, slot: "head" },
    { ...craft, recipe: "bad" },
    ...[0, -1, 0.1, Infinity, NaN, 1_000_001, "1"].map(count => ({ ...give, count })),
  ]) {
    assert.equal(inventory.accepts(value), false);
  }
  assert.throws(() => inventory.step(inventory.initial(), [tree]), TypeError);
  assert.throws(() => inventory.step(inventory.initial(), [null, { ...give, count: -1 }]), TypeError);
});

test("catalogue and save boundaries enforce limits, identity and references", () => {
  for (const patch of [
    { capacity: 0 },
    { slots: 1.5 },
    { equipment: [] },
    { equipment: ["hand", "hand"] },
    { items: [...workshop.items, ...workshop.items] },
    { items: [{ id: "wood", limit: 0, slot: null }], recipes: [], resources: [] },
    { resources: [{ id: "mine", yield: { item: "gold", count: 1 } }] },
    { recipes: [{ id: "dup", inputs: [stone, stone], output: axe }] },
  ]) {
    assert.throws(() => createInventory({ ...workshop, ...patch }), TypeError);
  }
  const start = inventory.initial();
  for (const patch of [
    { version: 2 },
    { revision: "wrong" },
    { extra: 1 },
    { available: ["tree", "tree"] },
    { available: ["bad"] },
    { players: [] },
    ...[
      packed([wood(3)]),
      packed([wood(0)]),
      packed([stone, axe, pick]),
      packed([], ["wood"]),
      packed([], ["axe", "pick"]),
      packed([{ item: "bad", count: 1 }]),
    ].map(pack => ({ players: [pack, packed([])] })),
  ]) {
    assert.throws(() => inventory.restore({ ...start, ...patch }), TypeError);
  }
  const copy = structuredClone(workshop);
  const rules = createInventory(copy);
  const resource = copy.resources[0];
  assert(resource);
  resource.yield.count = 1;
  assert.deepEqual(rules.step(start, [tree, null]).players[0], packed([wood(2), wood(1)]));
});

test("a transfer updates one stack even if the game reused an object in both bags", () => {
  const shared = wood(1);
  const start = { ...inventory.initial(), players: [packed([shared, shared]), packed([shared, shared])] };
  const frame = [{ ...give, count: 1 }, null];
  const next = inventory.step(start, frame);
  assert.deepEqual(next.players, [packed([wood(1)]), packed([wood(2), wood(1)])]);
  assert.deepEqual(next, inventory.step(JSON.parse(JSON.stringify(start)), frame));
  assert.deepEqual(inventory.restore(next), next);
  assert.equal(shared.count, 1);
});

test("a partial stack cannot free space for displaced equipment", () => {
  const rules = createInventory({
    ...workshop,
    items: workshop.items.map(i => (i.id === "axe" ? { ...i, limit: 2 } : i)),
  });
  const start = rules.restore({
    ...rules.initial(),
    players: [packed([{ ...axe, count: 2 }, stone], ["pick"]), packed([])],
  });
  const before = structuredClone(start);
  assert.equal(rules.legal(start, 0, equip), false);
  assert.deepEqual(rules.step(start, [equip, null]), before);
  assert.deepEqual(start, before);
});
