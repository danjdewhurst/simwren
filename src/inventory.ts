/** @deprecated Since 0.4.3. See docs/release.md#deprecated-modules. */
export interface Stack {
  item: string;
  count: number;
}

/** @deprecated Since 0.4.3. See docs/release.md#deprecated-modules. */
export interface Catalogue {
  revision: string;
  slots: number;
  capacity: number;
  equipment: readonly string[];
  items: readonly { id: string; limit: number; slot: string | null }[];
  resources: readonly { id: string; yield: Stack }[];
  recipes: readonly { id: string; inputs: readonly Stack[]; output: Stack }[];
}

/** @deprecated Since 0.4.3. See docs/release.md#deprecated-modules. */
export type InventoryCommand =
  | { type: "collect"; resource: string }
  | { type: "transfer"; to: number; item: string; count: number }
  | { type: "craft"; recipe: string }
  | { type: "equip"; item: string }
  | { type: "unequip"; slot: string };

interface Pack {
  bag: Stack[];
  equipped: string[];
}

/** @deprecated Since 0.4.3. See docs/release.md#deprecated-modules. */
export interface InventoryState {
  version: 1;
  revision: string;
  players: Pack[];
  available: string[];
}

/** @deprecated Since 0.4.3. See docs/release.md#deprecated-modules. */
export interface InventoryView extends Pack {
  available: string[];
}

function fields<K extends string>(value: unknown, ...keys: K[]): value is Record<K, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype &&
    Object.keys(value).length === keys.length &&
    keys.every(key => Object.hasOwn(value, key))
  );
}

function list(value: unknown): value is unknown[] {
  return (
    Array.isArray(value) &&
    Object.keys(value).length === value.length &&
    Array.from(value.keys()).every(i => Object.hasOwn(value, i))
  );
}

function id(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(value);
}

function amount(value: unknown, max = 1_000_000): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= max;
}

function requireValid(ok: unknown, part: string): asserts ok {
  if (!ok) throw new TypeError(`Invalid inventory ${part}. Check the catalogue and save revision.`);
}

function required<T>(value: T | undefined): T {
  requireValid(value !== undefined, "reference");
  return value;
}

function index<T extends { id: string }>(entries: readonly T[], part: string) {
  requireValid(list(entries), part);
  const map = new Map<string, T>();
  for (const entry of entries) {
    requireValid(entry && id(entry.id) && !map.has(entry.id), part);
    map.set(entry.id, entry);
  }
  return map;
}

/**
 * Compile a private copy of a JSON catalogue. No mutable definitions escape.
 * @deprecated Since 0.4.3. Copy this module into your game. See docs/release.md#deprecated-modules.
 */
export function createInventory(definition: Catalogue) {
  const config = structuredClone(definition);
  requireValid(
    fields(config, "revision", "slots", "capacity", "equipment", "items", "resources", "recipes") &&
      id(config.revision) &&
      amount(config.slots, 256) &&
      amount(config.capacity, 1024) &&
      list(config.equipment) &&
      config.equipment.every(id) &&
      new Set(config.equipment).size === config.equipment.length,
    "catalogue",
  );
  const items = index(config.items, "items");
  const resources = index(config.resources, "resources");
  const recipes = index(config.recipes, "recipes");
  for (const item of items.values()) {
    requireValid(
      fields(item, "id", "limit", "slot") &&
        amount(item.limit) &&
        (item.slot === null || config.equipment.includes(item.slot)),
      "item",
    );
  }
  function stack(value: unknown): value is Stack {
    return fields(value, "item", "count") && id(value.item) && items.has(value.item) && amount(value.count);
  }
  for (const resource of resources.values()) {
    requireValid(fields(resource, "id", "yield") && stack(resource.yield), "resource");
  }
  for (const recipe of recipes.values()) {
    requireValid(
      fields(recipe, "id", "inputs", "output") &&
        stack(recipe.output) &&
        list(recipe.inputs) &&
        recipe.inputs.length &&
        recipe.inputs.every(stack) &&
        new Set(recipe.inputs.map(input => input.item)).size === recipe.inputs.length,
      "recipe",
    );
  }

  function player(value: unknown): value is number {
    return (
      typeof value === "number" &&
      Number.isInteger(value) &&
      value >= 0 &&
      !Object.is(value, -0) &&
      value < config.slots
    );
  }
  function accepts(value: unknown): value is InventoryCommand {
    if (!value || typeof value !== "object" || !("type" in value)) return false;
    switch (value.type) {
      case "collect":
        return fields(value, "type", "resource") && id(value.resource) && resources.has(value.resource);
      case "transfer":
        return (
          fields(value, "type", "to", "item", "count") &&
          player(value.to) &&
          id(value.item) &&
          items.has(value.item) &&
          amount(value.count)
        );
      case "craft":
        return fields(value, "type", "recipe") && id(value.recipe) && recipes.has(value.recipe);
      case "equip":
        return fields(value, "type", "item") && id(value.item) && !!items.get(value.item)?.slot;
      case "unequip":
        return fields(value, "type", "slot") && id(value.slot) && config.equipment.includes(value.slot);
      default:
        return false;
    }
  }

  function initial(): InventoryState {
    return {
      version: 1,
      revision: config.revision,
      players: Array.from({ length: config.slots }, () => ({ bag: [], equipped: [] })),
      available: [...resources.keys()],
    };
  }

  function restore(value: unknown): InventoryState {
    requireValid(
      fields(value, "version", "revision", "players", "available") &&
        value.version === 1 &&
        value.revision === config.revision &&
        list(value.players) &&
        value.players.length === config.slots &&
        list(value.available) &&
        value.available.every(key => id(key) && resources.has(key)) &&
        new Set(value.available).size === value.available.length,
      "save",
    );
    const players = value.players.map(pack => {
      requireValid(
        fields(pack, "bag", "equipped") &&
          list(pack.bag) &&
          pack.bag.length <= config.capacity &&
          pack.bag.every(stack) &&
          list(pack.equipped) &&
          pack.equipped.every(id),
        "pack",
      );
      const used = new Set<string>();
      for (const item of pack.equipped) {
        const slot = items.get(item)?.slot;
        requireValid(slot && !used.has(slot), "equipment");
        used.add(slot);
      }
      return {
        bag: pack.bag.map(({ item, count }) => {
          requireValid(count <= required(items.get(item)).limit, "stack");
          return { item, count };
        }),
        equipped: [...pack.equipped],
      };
    });
    return { version: 1, revision: config.revision, players, available: [...value.available] as string[] };
  }

  function add(pack: Pack, { item, count }: Stack) {
    const limit = required(items.get(item)).limit;
    for (const entry of pack.bag) {
      if (entry.item !== item) continue;
      const move = Math.min(count, limit - entry.count);
      entry.count += move;
      count -= move;
    }
    while (count && pack.bag.length < config.capacity) {
      const move = Math.min(limit, count);
      pack.bag.push({ item, count: move });
      count -= move;
    }
    return count === 0;
  }

  function remove(pack: Pack, { item, count }: Stack) {
    for (let i = pack.bag.length - 1; i >= 0 && count; i--) {
      const entry = required(pack.bag[i]);
      if (entry.item !== item) continue;
      const move = Math.min(count, entry.count);
      entry.count -= move;
      count -= move;
      if (!entry.count) pack.bag.splice(i, 1);
    }
    return count === 0;
  }

  // Only the draft can see partial debits, displaced equipment or incomplete stacks.
  function transact(draft: InventoryState, from: number, input: InventoryCommand) {
    const pack = required(draft.players[from]);
    switch (input.type) {
      case "collect": {
        const i = draft.available.indexOf(input.resource);
        if (i < 0) return false;
        draft.available.splice(i, 1);
        return add(pack, required(resources.get(input.resource)).yield);
      }
      case "transfer":
        return input.to !== from && remove(pack, input) && add(required(draft.players[input.to]), input);
      case "craft": {
        const recipe = required(recipes.get(input.recipe));
        return recipe.inputs.every(cost => remove(pack, cost)) && add(pack, recipe.output);
      }
      case "equip":
      case "unequip": {
        const slot = input.type === "equip" ? required(items.get(input.item)).slot : input.slot;
        const i = pack.equipped.findIndex(item => required(items.get(item)).slot === slot);
        if (input.type === "equip") {
          if (pack.equipped[i] === input.item || !remove(pack, { item: input.item, count: 1 })) return false;
          pack.equipped.push(input.item);
        } else if (i < 0) return false;
        return i < 0 || add(pack, { item: required(pack.equipped.splice(i, 1)[0]), count: 1 });
      }
    }
  }

  // JSON replay gives each stack its own identity, even when a game reused a seed object.
  function copyPack(pack: Pack): Pack {
    return { bag: pack.bag.map(({ item, count }) => ({ item, count })), equipped: [...pack.equipped] };
  }

  function transaction(state: InventoryState, slot: number, input: InventoryCommand) {
    const players = state.players.slice();
    players[slot] = copyPack(required(players[slot]));
    if (input.type === "transfer") players[input.to] = copyPack(required(players[input.to]));
    const draft = { ...state, players, available: state.available.slice() };
    return transact(draft, slot, input) ? draft : null;
  }

  function legal(state: InventoryState, slot: number, input: InventoryCommand) {
    return player(slot) && accepts(input) && transaction(state, slot, input) !== null;
  }

  function step(state: InventoryState, inputs: readonly (InventoryCommand | null)[]) {
    if (!list(inputs) || inputs.length !== config.slots)
      throw new TypeError("Supply one inventory command or null per player.");
    let next = state;
    for (const [slot, input] of inputs.entries()) {
      if (input === null) continue;
      if (!accepts(input)) throw new TypeError(`Invalid inventory command at slot ${slot}`);
      // No spending a gift from this tick. Recheck capacity and availability after earlier commits.
      if (next !== state && !legal(state, slot, input)) continue;
      next = transaction(next, slot, input) ?? next;
    }
    return structuredClone(next);
  }

  function view(state: InventoryState, slot: number): InventoryView {
    if (!player(slot)) throw new RangeError("Use an assigned inventory slot.");
    const { bag, equipped } = required(state.players[slot]);
    return structuredClone({ bag, equipped, available: state.available });
  }
  return { slots: config.slots, initial, restore, accepts, legal, step, view };
}
