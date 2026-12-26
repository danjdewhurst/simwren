// Levels are immutable data. Game state refers to a level by ID and holds only entities.
// Nothing here reads files, clocks or browser APIs, so rules, bots and replay can call it.

export const levelFormat = "simwren-level";
export const levelVersion = 1;

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

/** A legend entry. Solid tiles block movement in games that ask `solid()`. */
export interface Tile {
  readonly name: string;
  readonly solid?: boolean;
}

/** A spawn point in level coordinates: zero-based column `x` and row `y`. */
export interface Spawn {
  readonly id: string;
  readonly kind: string;
  readonly x: number;
  readonly y: number;
  readonly data?: JsonValue;
}

export interface Level {
  readonly format: typeof levelFormat;
  readonly version: typeof levelVersion;
  readonly id: string;
  /** Rows from top to bottom. Each character is a legend key. All rows have the same length. */
  readonly tiles: readonly string[];
  readonly legend: Readonly<Record<string, Tile>>;
  readonly spawns: readonly Spawn[];
}

/** An entity in game state. Its ID never changes while it exists. */
export interface Entity {
  readonly id: string;
  readonly kind: string;
  readonly x: number;
  readonly y: number;
  readonly data?: JsonValue;
}

/** The part of game state that the level helpers own. Games add their own fields beside it. */
export interface World<E extends Entity = Entity> {
  readonly level: string;
  readonly entities: readonly E[];
  /** The next number for `addEntity`. It only increases, so IDs never repeat within a match. */
  readonly serial: number;
}

export type LevelErrorCode = "format" | "version" | "tile" | "bounds" | "duplicate" | "level";

/** A typed failure with a JSON path into the rejected data. */
export class LevelError extends Error {
  readonly code: LevelErrorCode;
  readonly path: string;
  /** The message without the path. */
  readonly detail: string;
  constructor(code: LevelErrorCode, path: string, detail: string) {
    super(`${detail} at ${path}`);
    this.name = "LevelError";
    this.code = code;
    this.path = path;
    this.detail = detail;
  }
}

const idPattern = /^[A-Za-z0-9_-]{1,64}$/;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isJson(value: unknown, depth = 0): value is JsonValue {
  if (depth > 32) return false;
  if (value === null || typeof value === "boolean" || typeof value === "string") return true;
  // JSON loses the sign of -0, so a trace could not reproduce it.
  if (typeof value === "number") return Number.isFinite(value) && !Object.is(value, -0);
  if (Array.isArray(value)) {
    // JSON writes a hole as null, so a sparse array would not survive a trace.
    for (let i = 0; i < value.length; i++) if (!(i in value) || !isJson(value[i], depth + 1)) return false;
    return true;
  }
  if (!record(value) || Object.getPrototypeOf(value) !== Object.prototype) return false;
  return Object.values(value).every(item => isJson(item, depth + 1));
}

function freeze<T>(value: T): T {
  if (typeof value === "object" && value !== null) {
    for (const item of Object.values(value)) freeze(item);
    Object.freeze(value);
  }
  return value;
}

function checkId(value: unknown, path: string): string {
  if (typeof value !== "string" || !idPattern.test(value)) {
    throw new LevelError("format", path, "Expected 1–64 ASCII letters, digits, underscores or hyphens");
  }
  return value;
}

function inBounds(level: Level, x: unknown, y: unknown): boolean {
  const width = level.tiles[0]?.length ?? 0;
  return (
    Number.isSafeInteger(x) &&
    Number.isSafeInteger(y) &&
    (x as number) >= 0 &&
    (y as number) >= 0 &&
    (x as number) < width &&
    (y as number) < level.tiles.length
  );
}

/**
 * Validate level data, usually parsed JSON, and return a frozen copy.
 * Throws `LevelError` with the path of the first problem. The input stays unchanged.
 */
export function parseLevel(value: unknown): Level {
  if (!record(value)) throw new LevelError("format", "$", "Expected a level object");
  if (value.format !== levelFormat) {
    throw new LevelError("format", "$.format", `Expected "${levelFormat}"`);
  }
  if (value.version !== levelVersion) {
    throw new LevelError("version", "$.version", `Unsupported level version; expected ${levelVersion}`);
  }
  const id = checkId(value.id, "$.id");

  const legend: Record<string, Tile> = {};
  if (!record(value.legend)) throw new LevelError("format", "$.legend", "Expected an object");
  for (const [key, tile] of Object.entries(value.legend)) {
    const path = `$.legend[${JSON.stringify(key)}]`;
    if (!/^[ -~]$/.test(key)) throw new LevelError("format", path, "Expected one printable ASCII character");
    if (!record(tile) || typeof tile.name !== "string" || tile.name === "") {
      throw new LevelError("format", path, "Expected a tile with a name");
    }
    if (tile.solid !== undefined && typeof tile.solid !== "boolean") {
      throw new LevelError("format", `${path}.solid`, "Expected a boolean");
    }
    legend[key] = tile.solid === undefined ? { name: tile.name } : { name: tile.name, solid: tile.solid };
  }

  const rows = value.tiles;
  if (!Array.isArray(rows) || rows.length === 0 || rows.length > 1024) {
    throw new LevelError("format", "$.tiles", "Expected 1–1024 rows");
  }
  const tiles: string[] = [];
  let width = -1;
  // Index loops also visit holes in sparse arrays.
  for (let y = 0; y < rows.length; y++) {
    const row: unknown = rows[y];
    if (typeof row !== "string") throw new LevelError("format", `$.tiles[${y}]`, "Expected a string");
    if (width < 0) {
      if (row.length === 0 || row.length > 1024) {
        throw new LevelError("format", `$.tiles[${y}]`, "Expected 1–1024 tiles");
      }
      width = row.length;
    }
    if (row.length !== width) throw new LevelError("format", `$.tiles[${y}]`, `Expected ${width} tiles`);
    // Legend keys are single ASCII characters, so any other code unit is an unknown tile.
    for (let x = 0; x < row.length; x++) {
      if (!Object.hasOwn(legend, row[x] as string)) {
        throw new LevelError("tile", `$.tiles[${y}][${x}]`, `Unknown tile ${JSON.stringify(row[x])}`);
      }
    }
    tiles.push(row);
  }

  if (!Array.isArray(value.spawns)) throw new LevelError("format", "$.spawns", "Expected an array");
  const seen = new Set<string>();
  const level: Level = { format: levelFormat, version: levelVersion, id, tiles, legend, spawns: [] };
  const spawns: Spawn[] = [];
  for (let index = 0; index < value.spawns.length; index++) {
    const spawn: unknown = value.spawns[index];
    const path = `$.spawns[${index}]`;
    if (!record(spawn)) throw new LevelError("format", path, "Expected a spawn object");
    const spawnId = checkId(spawn.id, `${path}.id`);
    if (seen.has(spawnId)) throw new LevelError("duplicate", `${path}.id`, `Duplicate spawn ID ${spawnId}`);
    seen.add(spawnId);
    if (typeof spawn.kind !== "string" || spawn.kind === "") {
      throw new LevelError("format", `${path}.kind`, "Expected a nonempty string");
    }
    if (!inBounds(level, spawn.x, spawn.y)) {
      throw new LevelError("bounds", path, `Spawn ${spawnId} lies outside the tilemap`);
    }
    if (spawn.data !== undefined && !isJson(spawn.data)) {
      throw new LevelError("format", `${path}.data`, "Expected JSON data");
    }
    // Adding 0 turns -0 into 0.
    const { kind } = spawn;
    const x = (spawn.x as number) + 0,
      y = (spawn.y as number) + 0;
    spawns.push(
      spawn.data === undefined
        ? { id: spawnId, kind, x, y }
        : { id: spawnId, kind, x, y, data: structuredClone(spawn.data) },
    );
  }
  return freeze({ ...level, spawns });
}

/** Validate several levels and index them by ID. Duplicate level IDs fail. */
export function parseLevels(values: readonly unknown[]): ReadonlyMap<string, Level> {
  if (!Array.isArray(values)) throw new LevelError("format", "$", "Expected an array of levels");
  const levels = new Map<string, Level>();
  for (let index = 0; index < values.length; index++) {
    const value: unknown = values[index];
    let level: Level;
    try {
      level = parseLevel(value);
    } catch (error) {
      if (error instanceof LevelError) {
        throw new LevelError(error.code, `$[${index}]${error.path.slice(1)}`, error.detail);
      }
      throw error;
    }
    if (levels.has(level.id)) {
      throw new LevelError("duplicate", `$[${index}].id`, `Duplicate level ID ${level.id}`);
    }
    levels.set(level.id, level);
  }
  return levels;
}

/** The tile at a column and row, or null outside the map. */
export function tileAt(level: Level, x: number, y: number): Tile | null {
  if (!inBounds(level, x, y)) return null;
  return level.legend[(level.tiles[y] as string)[x] as string] ?? null;
}

/** True for solid tiles and for every position outside the map. */
export function solid(level: Level, x: number, y: number): boolean {
  const tile = tileAt(level, x, y);
  return tile === null || tile.solid === true;
}

/** The stable ID of an entity created from a spawn: `levelId/spawnId`. */
export function spawnedId(level: Level, spawn: Spawn): string {
  return `${level.id}/${spawn.id}`;
}

function sameIds(entities: readonly Entity[], path: string) {
  const ids = new Set<string>();
  entities.forEach((entity, index) => {
    if (ids.has(entity.id)) {
      throw new LevelError("duplicate", `${path}[${index}].id`, `Duplicate entity ID ${entity.id}`);
    }
    ids.add(entity.id);
  });
}

export interface EnterOptions<E extends Entity> {
  /** Entities that survive the transition with their IDs and data. The caller sets their positions. */
  readonly carry?: readonly E[];
  /** Spawn kinds to leave out, for example players that `carry` already supplies. */
  readonly skipKinds?: readonly string[];
  /** Entity IDs that must not reappear, for example collected items. */
  readonly removed?: readonly string[];
}

function checkSerial(serial: unknown, path: string): asserts serial is number {
  if (!Number.isSafeInteger(serial) || (serial as number) < 0) {
    throw new LevelError("format", path, "Expected a nonnegative safe integer");
  }
}

// Return a JSON-compatible copy, or throw. Adding 0 turns -0 into 0.
function checkEntity(entity: unknown, path: string, needId: boolean): Entity {
  if (!record(entity)) throw new LevelError("format", path, "Expected an entity object");
  if (needId && (typeof entity.id !== "string" || entity.id === "")) {
    throw new LevelError("format", `${path}.id`, "Expected a nonempty string");
  }
  if (typeof entity.kind !== "string" || entity.kind === "") {
    throw new LevelError("format", `${path}.kind`, "Expected a nonempty string");
  }
  if (!Number.isSafeInteger(entity.x) || !Number.isSafeInteger(entity.y)) {
    throw new LevelError("format", path, "Expected integer x and y");
  }
  // Keep every field. Games often add their own, such as hit points or a facing direction.
  for (const [key, field] of Object.entries(entity)) {
    if (key !== "x" && key !== "y" && field !== undefined && !isJson(field)) {
      throw new LevelError("format", `${path}.${key}`, "Expected JSON data without -0 or holes");
    }
  }
  // JSON has no undefined, so leave out those fields as JSON.stringify does. A trace rejects them.
  const copy = structuredClone(entity);
  for (const key of Object.keys(copy)) if (copy[key] === undefined) Reflect.deleteProperty(copy, key);
  return { ...copy, x: (entity.x as number) + 0, y: (entity.y as number) + 0 } as Entity;
}

/**
 * Build the world for `target`: carried entities first, then the level's spawns in file order.
 * Returns a fresh world. Throws `LevelError` without a partial result for an unknown level,
 * an invalid serial, a carried entity that is not JSON-compatible, a duplicate entity ID,
 * or a carried entity outside the map or on a solid tile. Spawns are not checked against tiles.
 */
export function enterLevel<E extends Entity>(
  levels: ReadonlyMap<string, Level>,
  target: string,
  serial: number,
  options: EnterOptions<E> = {},
): World<E | Entity> {
  const level = levels.get(target);
  if (!level) throw new LevelError("level", "$.level", `Unknown level ${JSON.stringify(target)}`);
  checkSerial(serial, "$.serial");
  const given: readonly unknown[] = options.carry ?? [];
  const carry: E[] = [];
  // An index loop also reports holes in a sparse array.
  for (let index = 0; index < given.length; index++) {
    const copy = checkEntity(given[index], `$.carry[${index}]`, true);
    if (solid(level, copy.x, copy.y)) {
      throw new LevelError(
        "bounds",
        `$.carry[${index}]`,
        `Entity ${copy.id} cannot stand there in ${level.id}`,
      );
    }
    carry.push(copy as E);
  }
  const skip = new Set(options.skipKinds ?? []);
  const removed = new Set(options.removed ?? []);
  const spawned: Entity[] = [];
  for (const spawn of level.spawns) {
    const id = spawnedId(level, spawn);
    if (skip.has(spawn.kind) || removed.has(id)) continue;
    const entity = { id, kind: spawn.kind, x: spawn.x, y: spawn.y };
    spawned.push(spawn.data === undefined ? entity : { ...entity, data: structuredClone(spawn.data) });
  }
  const entities = [...carry, ...spawned];
  sameIds(entities, "$.entities");
  return { level: level.id, entities, serial };
}

/**
 * Add an entity at runtime with the ID `kind#serial`. Returns a fresh world with a higher serial.
 * Identical inputs always produce identical IDs, so replay reproduces them.
 * Checks the serial, the entity shape and its JSON data, and duplicate IDs. It cannot check tiles,
 * because a world holds only the level ID. Use `solid()` first when position matters.
 */
export function addEntity<W extends World>(world: W, entity: Omit<Entity, "id">): W {
  checkSerial(world.serial, "$.serial");
  const created = { ...checkEntity(entity, "$.entity", false), id: `${entity.kind}#${world.serial}` };
  const entities = [...world.entities, created];
  sameIds(entities, "$.entities");
  return { ...world, entities, serial: world.serial + 1 };
}

/**
 * Track the displayed scene outside game state. Call `show(levelId)` with each snapshot.
 * `leave` runs for the previous scene before `enter` runs for the next one. `end()` leaves the current scene.
 * Repeated snapshots of the same level call nothing.
 */
export function sceneTracker(handlers: { enter(level: string): void; leave?(level: string): void }) {
  let current: string | null = null;
  return {
    get current() {
      return current;
    },
    // Update the current scene only after each handler returns, so a failed handler runs again next time.
    show(level: string) {
      if (level === current) return;
      if (current !== null) {
        handlers.leave?.(current);
        current = null;
      }
      handlers.enter(level);
      current = level;
    },
    end() {
      if (current === null) return;
      handlers.leave?.(current);
      current = null;
    },
  };
}

// Zero-based row-major cells. The caller owns movement and map edits.
export function distanceFields(width: number, height: number) {
  const size = width * height;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || size > 1_048_576)
    throw new RangeError("Use positive grid dimensions with at most 1048576 cells");
  function build(cells: Uint8Array) {
    const distance = new Int32Array(size).fill(-1);
    const next = new Int32Array(size).fill(-1);
    const queue = new Int32Array(size);
    let tail = 0;
    cells.forEach((kind, i) => {
      if (kind === 2) {
        distance[i] = 0;
        queue[tail++] = i;
      }
    });
    function visit(from: number, to: number) {
      if (cells[to] === 0 && distance[to] === -1) {
        distance[to] = (distance[from] ?? 0) + 1;
        next[to] = from;
        queue[tail++] = to;
      }
    }
    for (let head = 0; head < tail; head++) {
      const i = queue[head] as number;
      visit(i, i - width);
      if (i % width) visit(i, i - 1);
      if (i % width < width - 1) visit(i, i + 1);
      visit(i, i + width);
    }
    return (i: number) => ({ distance: distance[i] ?? -1, next: next[i] ?? -1 });
  }
  let last: { cells: Uint8Array; read: ReturnType<typeof build> } | undefined;
  return (goals: readonly number[], blocked: (index: number) => boolean) => {
    const cells = new Uint8Array(size);
    for (const goal of goals) {
      if (!Number.isInteger(goal) || goal < 0 || goal >= size)
        throw new RangeError("Goal outside distance field");
      cells[goal] = 2;
    }
    for (let i = 0; i < size; i++) if (blocked(i)) cells[i] = 1;
    if (!last || cells.some((kind, i) => kind !== last?.cells[i])) last = { cells, read: build(cells) };
    return last.read;
  };
}

/**
 * Find a route with the fewest steps from `start` to a node that meets `goal`.
 * The result excludes `start` and ends at the goal. It is empty when `start` meets the goal and null when no route exists.
 * Routes of equal length follow the order of `steps`, from the first step onwards.
 * Nodes with the same `key` are the same place. `limit` counts the start and each new node.
 * A search that needs more nodes throws `RangeError`, because a route could still exist.
 * The callbacks must be pure, and `steps` must return a finite list.
 */
export function findRoute<Node>(
  start: Node,
  options: {
    goal(node: Node): boolean;
    steps(node: Node): Iterable<Node>;
    key(node: Node): string | number;
    limit?: number;
  },
): Node[] | null {
  const { limit = 65_536 } = options;
  if (!Number.isInteger(limit) || limit < 1 || limit > 1_048_576)
    throw new RangeError("Use a route limit from 1 to 1048576 nodes");
  function identify(node: Node) {
    const key = options.key(node);
    // A shared NaN or undefined key would merge separate nodes and hide a route.
    if (typeof key !== "string" && !Number.isFinite(key))
      throw new TypeError("Return a string or finite number from key");
    return key;
  }
  const nodes = [start];
  const parents = [0];
  const seen = new Set([identify(start)]);
  if (options.goal(start)) return [];
  // The first goal discovered is also the first in queue order, so the search can stop there.
  for (let head = 0; head < nodes.length; head++) {
    for (const next of options.steps(nodes[head] as Node)) {
      const key = identify(next);
      if (seen.has(key)) continue;
      if (nodes.length >= limit) throw new RangeError(`Route search needs more than ${limit} nodes`);
      seen.add(key);
      parents.push(head);
      nodes.push(next);
      if (!options.goal(next)) continue;
      const route: Node[] = [];
      for (let i = nodes.length - 1; i > 0; i = parents[i] as number) route.push(nodes[i] as Node);
      return route.reverse();
    }
  }
  return null;
}
