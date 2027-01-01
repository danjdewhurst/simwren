# Game rules and worlds

[Reference](reference.md) · [Install the SDK](reference.md#use-the-sdk) · [Examples by task](examples.md) · [RPG progression](rpg.md) · [Physics](physics.md)

[Inventory](#inventory) · [Combat](#combat) · [Environment](#environment) · [Repeatable randomness](#repeatable-randomness) · [Angles and directions](#angles-and-directions) · [Command shapes](#command-shapes) · [Levels and scenes](#levels-and-scenes)

## Inventory

> **Deprecated from 0.4.3.** Version 0.6.0 can remove `simwren/inventory`. See the [replacement](release.md#deprecated-modules).

In a checkout, run `node examples/inventory/run.ts`. In the [workshop](https://github.com/danjdewhurst/simwren/blob/main/examples/inventory/game.ts), two players claim one tree. Slot 0 gets three wood in two stacks. Slot 1 collects stone, receives one wood, crafts an axe and equips it. The script prints slot 1's view.

<!-- guide: sdk -->
```ts
import { createInventory } from "simwren/inventory";

const stock = createInventory({
  revision: "quarry-1", slots: 2, capacity: 3, equipment: ["hand"],
  items: [
    { id: "stone", limit: 4, slot: null },
    { id: "hammer", limit: 1, slot: "hand" },
  ],
  resources: [{ id: "rock", yield: { item: "stone", count: 2 } }],
  recipes: [{ id: "tool", inputs: [{ item: "stone", count: 2 }], output: { item: "hammer", count: 1 } }],
});
const game = { ...stock, tickMs: 100 };
const state = game.step(game.initial(), [{ type: "collect", resource: "rock" }, null]);
const restored = stock.restore(JSON.parse(JSON.stringify(state)));
```

The optional module copies the catalogue. Use 1–256 player slots and 1–1,024 stacks per bag. The [private room host](rooms.md) supports at most 64 players. All counts and stack limits are integers from 1 to 1,000,000. Use 1–64 ASCII letters, digits, underscores or hyphens for IDs and the revision. IDs must be unique within each list. Give each item one equipment slot or `null`. Each recipe needs at least one input and one output. List each ingredient once. Quantities can span stacks. Credits fill earlier stacks first and debits use later stacks first.

Use the rules as a private game or call them from your own rules. The host assigns zero-based frame positions. Send one command or `null` per slot. The host checks exact fields and catalogue references with `accepts`, then checks `legal` against the prior state. Add game-specific checks such as distance or trade permission there. A sender can infer which items fit from the outcome of a transfer. Require prior recipient consent when that information is private.

| Command | Effect |
| --- | --- |
| `{type:"collect", resource:"rock"}` | Claim a resource once per match. All resources start available and bags start empty. |
| `{type:"transfer", to:1, item:"stone", count:2}` | Give items from the sender's bag to another player. |
| `{type:"craft", recipe:"tool"}` | Exchange bag ingredients for the specified output. |
| `{type:"equip", item:"hammer"}` | Wear one unit and return the previous tool to the bag. |
| `{type:"unequip", slot:"hand"}` | Return the tool to the bag. |

`step` resolves commands in ascending slot order. Each must succeed against both the original state and the result of earlier commands. A failed command changes nothing, even if only part of a yield fits. A later slot may still claim that resource. Malformed frames or commands throw `TypeError`. The engine's `simulate` also rejects frames with illegal commands before the step.

Only send `view(state, slot)` to the assigned player. It copies that player's bag, equipped IDs and the public list of available resource IDs. An invalid slot throws `RangeError`. Keep complete version 1 snapshots and traces on the host. Change the revision when rules change. Invalid JSON data shapes, references, version or revision cause `createInventory` or `restore` to throw `TypeError`. Restore only trusted host saves. Validation cannot prove that a player earned an item.

## Combat

> **Deprecated from 0.4.3.** Version 0.6.0 can remove `simwren/combat`. See the [replacement](release.md#deprecated-modules).

`createCombat` from `simwren/combat` returns a public `Game<CombatState, Fire>`. Use it with a room or `simulate`. The host assigns each slot its fighter in array order. The rules copy the initial configuration. With rewind off, a game can update centers before combat. With rewind on, call combat with the published centers first, then move fighters for the next snapshot.

<!-- guide: sdk -->
```ts
import { createCombat } from "simwren/combat";

const body = { half: { x: 0.25, y: 1, z: 0.25 }, layer: 1, health: 10 };
const weapon = { cooldown: 2, damage: 5, range: 12, mask: 3 };
const game = createCombat({
  tickMs: 50,
  maxDelay: 2,
  fighters: [
    { ...body, center: { x: 0, y: 0, z: 0 }, weapon: { ...weapon, kind: "projectile", speed: 5 } },
    { ...body, center: { x: 8, y: 0, z: 0 }, weapon: { ...weapon, kind: "hitscan" } },
  ],
});
```

Use at least one fighter and a positive integer tick duration in milliseconds. Optional `cover` defaults to an empty array. Fighters and cover use axis-aligned boxes with finite centers and positive half extents in world units. A shot tests a box when its weapon mask and the box layer share a bit. Both use nonzero unsigned 32-bit integers. Invalid numeric settings throw `RangeError`.

Health and damage use positive safe integers. Use a smaller unit for fractional damage, such as ten points per heart. Range must be finite and positive. Cooldown counts whole ticks between shots, minimum one. Hitscan tests a ray segment up to range. Melee sweeps a cube of positive half width `radius` along that segment. A projectile travels at positive `speed` in units per tick from the launch tick. Its lifetime in ticks must fit a safe integer. The sum of each projectile weapon’s lifetime divided by its cooldown, rounded up per weapon, cannot exceed 256 concurrent shots. Each shot retains its launch origin. Its current distance from that point is age times speed. Each tick tests the full path up to range against the current boxes. Shots start at the fighter center and ignore their owner and dead fighters. The nearest contact wins. Cover wins ties, then the lowest fighter slot.

A melee contact is the point of the target closest to the cube when they first touch. The swing hits only if that point is in front of the attacker or the attacker’s center is inside the target. Cover blocks the hit only if it touches the straight line from the attacker’s center to that point. A wall beside or behind the attacker, or a floor below, does not stop a swing. A narrow post beside that line does not stop it either.

By default send only `{ tick: 0, aim: { x: 1, y: 0, z: 0 } }` with the latest observed state tick and a direction. Each component must be in [−1, 1] and the vector length must be at least 0.000001. The host normalizes it. A null frame entry means no fire. The room takes the first valid command per slot. It rejects extra fields, dead shooters, cooldown violations, future ticks and ticks at or before the last accepted shot from that slot. The nonnegative integer `maxDelay` defaults to zero. Delayed fire within that many ticks uses current positions and starts cooldown on acceptance. Tick numbers start at zero per match. Use a match identifier in a wrapper if commands can cross resets.

The latest step replaces `hits`. Each event records owner slot, target slot, weapon kind and nominal damage before health clamps at zero. Older projectiles resolve first, then new shots in slot order. All use the same pre-step targets, so both fighters can die together.

### Optional hitscan rewind

Set `rewindMs` to a whole number from 1 to 250 to accept a third field on hitscan commands. Zero disables rewind. Keep `tick` as the latest observed tick and send `renderTick` as the world tick shown under the crosshair, for example `{ tick: 12, renderTick: 9.5, aim: { x: -1, y: 0, z: 0 } }`. The render tick must be finite, nonnegative, no later than the observed tick and within the rewind window at acceptance. The separate `maxDelay` check still applies to `tick`. The first claim sets the delay. Each subsequent claim can move it by at most half a tick per accepted shot. An omitted claim requests zero delay under the same limit. This prevents jumps through alternate command shapes.

The host samples target centers before each combat step. It interpolates between adjacent centers and keeps at most `ceil(rewindMs / tickMs)` earlier frames. Current shooter position, cover, layers, box sizes and health apply. A missing sample or a different occupant excludes that target. Assign a new unique integer `generation` on each respawn or slot replacement (default 0) and reset the new fighter's cooldown, last shot and delay. Preserve history and delay in saves. Bump the rules revision when you enable rewind. Public snapshots include history, so project private views before use with hidden actors.

In a checkout, run `node --test test/rewind.test.ts` to check delayed fire through a room and restored trace.

Run `node examples/combat/run.ts` in the checkout for a headless duel. Run `node --test test/combat.test.ts` to compare both WebSocket clients with replay after every tick.

## Environment

Use the optional `simwren/environment` entry in game rules, a replay or a renderer. It has no runtime dependencies. Supply all six integer fields. Use 4–1,000,000 ticks per day, 1–1,000 days per season, 1–1,000,000 ticks per forecast, an unsigned 32-bit seed and signed wind limits from −10 to 10 m/s. Studio uses the west limit below X = 10 and the east limit elsewhere. Positive wind blows east.

<!-- guide: sdk -->
```ts
import { environmentAt, parseCalendar } from "simwren/environment";

const calendar = parseCalendar({
  ticksPerDay: 400, daysPerSeason: 2, weatherTicks: 100,
  seed: 42, westWind: 3, eastWind: -3,
});
const saved = JSON.stringify({ calendar, tick: 800 });
const restored = JSON.parse(saved);
const sky = environmentAt(restored.calendar, restored.tick);
const newSeason = sky.events.includes("season"); // true, summer starts on day 3
```

`parseCalendar` returns a fresh configuration. It throws `TypeError` for a non-object or array and `RangeError` for invalid or absent numbers. `environmentAt` checks the same fields and requires a non-negative safe integer tick or throws `RangeError`. It returns a fresh JSON value with `tick`, one-based `day`, `season`, `phase`, `weather`, `wind.west`, `wind.east` and `events`. Each changed field contributes its name once in day, season, phase, weather, wind order. Tick zero has no events. Seeking a tick reproduces just that tick's events. Consume them once per simulation step, since multiple snapshots can describe one tick. Studio exposes this value as `state.environment` on configured levels only.

## Repeatable randomness

Rules must give the same result on replay, so they cannot call `Math.random`. Store a position in the game state and pass it to `createRandom` in each step.

<!-- guide: sdk -->
```ts
import type { Game } from "simwren";
import { createRandom } from "simwren/random";

type State = { deck: number[]; drawn: number | null; random: number };

const game: Game<State, "draw"> = {
  slots: 1,
  tickMs: 100,
  initial() {
    const random = createRandom(7);
    return { deck: random.shuffle([1, 2, 3, 4, 5]), drawn: null, random: random.state };
  },
  accepts: (value): value is "draw" => value === "draw",
  step(state, [input]) {
    if (!input) return state;
    const random = createRandom(state.random);
    return { ...state, drawn: random.pick(state.deck), random: random.state };
  },
};
const next = game.step(game.initial(), ["draw"]);
```

| Member | Result |
| --- | --- |
| `next()` | A number from 0 up to but not including 1 |
| `integer(limit)` | A whole number from 0 up to but not including `limit`, which can be 1 to 4,294,967,296 |
| `pick(items)` | One item from a nonempty list |
| `shuffle(items)` | A shuffled copy |
| `state` | The position to store for the next step |

A seed or position is an unsigned 32-bit integer. Invalid seeds, limits and empty `pick` lists throw `RangeError` before a draw. The same seed always gives the same sequence. A change to that sequence is a breaking change.

If you forget to store `state`, the next step repeats the same draws. Keep the seed and position out of every player view in a private game. A player who knows either can predict each draw, and a player who sees enough results can work out the position. Do not use this module for credentials, invitations or prizes. A 32-bit position cannot reach every order of a list with more than 12 items.

## Angles and directions

Do not store the result of `Math.sin`, `Math.cos`, `Math.tan`, `Math.atan2`, `Math.exp`, `Math.log` or `Math.pow` with a fraction in the game state. JavaScript lets each engine choose the last digits. Node gives different digits on arm64 and x64, so a trace from an Apple silicon Mac can stop with `divergence` on an x64 server. Import `sin`, `cos` and `atan2` from `simwren/physics` in game rules. They use only arithmetic that gives the same digits everywhere.

<!-- guide: sdk -->
```ts
import { atan2, cos, sin } from "simwren/physics";

type Ship = { x: number; y: number; heading: number };

const forward = ({ x, y, heading }: Ship, speed: number): Ship => ({
  x: x + cos(heading) * speed,
  y: y + sin(heading) * speed,
  heading,
});
const face = (ship: Ship, x: number, y: number): Ship => ({ ...ship, heading: atan2(y - ship.y, x - ship.x) });
const next = forward(face({ x: 0, y: 0, heading: 0 }, 3, 4), 0.5);
```

- Angles are in radians. `atan2(y, x)` takes `y` first, like `Math.atan2`, and returns a value from −π to π.
- Results agree with `Math` to 15 decimals for angles up to one million radians and take about the same time. No result is a negative zero. A value that is not finite gives `NaN`.
- `+`, `-`, `*`, `/`, `%`, `Math.sqrt` and the rounding functions already give the same digits everywhere. You can also round another result to a coarse grid before you store it, but a value near the middle of two grid steps can still differ.
- `Math.hypot` gives the same digits in every supported Node build, but not in every JavaScript engine. If a stored distance must also match outside Node, use `Math.sqrt(x * x + y * y)`.
- Code that only draws can use `Math.sin` and the others.

## Command shapes

Declare a command once with `command`. The shape supplies `accepts`, `normalizeInput` and the TypeScript type. The optional module has no Node or browser imports.

<!-- guide: sdk -->
```ts
import type { Game } from "simwren";
import { type CommandOf, command, flag, integer, oneOf } from "simwren/input";

const move = command({ x: integer(0, 12), run: flag(), tool: oneOf("axe", "rope") });
type Move = CommandOf<typeof move>;

const game: Game<{ x: number }, Move> = {
  ...move,
  slots: 1,
  tickMs: 100,
  initial: () => ({ x: 0 }),
  step: (state, [input]) => (input ? { x: input.x } : state),
};
const valid = game.accepts({ x: 3, run: true, tool: "axe" }); // true
const outside = game.accepts({ x: 13, run: true, tool: "axe" }); // false
```

| Function | Result |
| --- | --- |
| `integer(min, max)` | A whole number in an inclusive range. Both bounds must be safe integers. |
| `flag()` | A boolean |
| `oneOf(...values)` | One of the listed strings, finite numbers or booleans |
| `text({ min, max, pattern })` | A string of `min` to `max` UTF-16 code units. `min` defaults to 1, and `max` is at most 1,024. An optional regular expression must also match. |
| `command(fields)` | `accepts` and `normalizeInput` for 1 to 32 fields |
| `anyOf(...forms)` | The same for a game with 1 to 32 kinds of command. A form is a fixed string or a shape. |
| `CommandOf<typeof shape>` | The command type |

`accepts` requires exactly the declared fields as own enumerable properties. It rejects arrays, missing or extra fields, inherited fields and accessors. It never throws and never runs a getter of the command. A `Proxy`, which JSON cannot produce, can still run its own traps. `normalizeInput` takes an accepted command. It returns a new object in the declared field order and changes -0 to 0, because JSON cannot store -0. Invalid bounds, an empty `oneOf` list and a wrong field count throw `RangeError` when you declare the shape. A field without a `matches` function throws `TypeError`. Use only fields from `integer`, `flag`, `oneOf` and `text`.

Use `anyOf` for a game with several commands. The first form that matches a command supplies its `normalizeInput`. A repeated string throws `RangeError`. Use only shapes from `command` and `anyOf`, because `anyOf` trusts the check of each form.

<!-- guide: sdk -->
```ts
import { anyOf, type CommandOf, command, integer, text } from "simwren/input";

const cell = integer(0, 134);
const move = anyOf(
  "ready",
  command({ build: cell }),
  command({ sell: cell }),
  command({ guess: text({ max: 24, pattern: /^[a-z ]+$/ }) }),
);
type Move = CommandOf<typeof move>; // "ready" | { build: number } | { sell: number } | { guess: string }
const built = move.accepts({ build: 12 }); // true
const both = move.accepts({ build: 12, sell: 3 }); // false
```

Start a pattern with `^` and end it with `$`. Without them, a part of the text can match. The length check runs first, so keep `max` low if a pattern is slow. A pattern with the `g` or `y` flag throws `RangeError`, because it keeps state between checks. Text from a player is not safe HTML: show it with `textContent`.

Put checks that depend on the slot or state in `legal`. To add your own shape check, call `move.accepts(value)` first in your `accepts`. Write `accepts` by hand for a command with nested objects or lists. The host never passes `NaN`, an infinite number or -0 to it, because it decodes each command from JSON. It ignores a command with a number that is too large, such as `1e999`. Check the range of each number yourself.

**In the browser.** `dev`, `rooms` and the Docker image serve this module as `/simwren-input.js`. [Solo games](sdk-projects.md#solo-game-templates) map it. For another game, add `"simwren/input": "/simwren-input.js"` to the import map before you import it in `client.ts`. A custom host that serves `game.js` must also serve each module that the rules import.

## Levels and scenes

`simwren/level` describes a world as JSON data. It has no Node or browser imports, so rules, bots, replay and clients can share it. Game state refers to a level by ID. The level data stays outside state and never changes.

<!-- guide: data -->
```json
{
  "format": "simwren-level",
  "version": 1,
  "id": "meadow",
  "legend": { "#": { "name": "wall", "solid": true }, ".": { "name": "grass" } },
  "tiles": ["#####", "#...#", "#####"],
  "spawns": [{ "id": "door", "kind": "door", "x": 3, "y": 1, "data": { "to": "hollow" } }]
}
```

Each legend key is one printable ASCII character. `tiles` lists 1–1024 rows from top to bottom. All rows have the same length, 1–1024 tiles. Coordinates are zero-based tile columns `x` and rows `y`. A spawn ID uses 1–64 ASCII letters, digits, underscores or hyphens and must be unique in its level. Optional `data` must be JSON.

| Function | Effect |
| --- | --- |
| `parseLevel(value)` | Validate one level, usually from `JSON.parse`, and return a frozen copy. The input stays unchanged. |
| `parseLevels(values)` | Validate several levels and return a `Map` by level ID. Duplicate level IDs fail. |
| `tileAt(level, x, y)`, `solid(level, x, y)` | Read a legend entry, or `null` outside the map. `solid` is true for solid tiles and every position outside the map. |
| `enterLevel(levels, id, serial, { carry, skipKinds, removed })` | Return a fresh `World` with `level`, `entities` and `serial`. Carried entities come first, with their IDs and data. Spawns follow in file order with the ID `levelId/spawnId`. `skipKinds` leaves out kinds such as start points. `removed` leaves out IDs that must not return, such as collected items. |
| `addEntity(world, { kind, x, y, data })` | Add a runtime entity with the ID `kind#serial` and increase the serial. |
| `findRoute(start, { goal, steps, key, limit })` | [Find a shortest route](#find-a-route) for one actor with your own movement rules. |
| `sceneTracker({ enter, leave })` | Browser display only. Call `show(levelId)` with each snapshot and `end()` on shutdown. `leave` runs for the old scene before `enter` runs for the new one. Repeated snapshots of the same level call nothing. |

Invalid data throws `LevelError` with a `code` (`format`, `version`, `tile`, `bounds`, `duplicate` or `level`), a JSON `path` such as `$.tiles[1][2]` and a `detail` message. Both functions return fresh data and never change their inputs, so a failure leaves the caller's state as it was. `enterLevel` checks the serial, each carried entity's `id`, `kind`, integer position and other fields, and duplicate IDs. It keeps extra fields such as `hp`. Every field must be JSON without `-0` or array holes. A field set to `undefined` is left out of the copy, but `undefined` inside nested data fails. A carried entity outside the target map or on a solid tile fails with `bounds`. `parseLevel` does not check spawns against solid tiles. `addEntity` applies the same entity checks and checks for duplicate IDs. It cannot check tiles, because a world holds only the level ID, so call `solid()` first. JSON data must not contain `-0`, because JSON loses its sign. Spawn and carried coordinates at `-0` become `0`.

A live room has no recovery from an exception in `step`. Check every possible transition when the game loads, as Burrow Run does in `checkDoors`, so a broken level link fails before the first match.

**In the browser.** Generated projects map `simwren/level` to `/simwren-level.js`, and the Docker image includes it. Put the tile data that the client draws in its own module and import it in `game.ts` and `client.ts`. Each player can read such a [shared module](dev.md#game-modules-in-the-browser), so keep hidden data in another one.

**What survives a transition.** The game decides. Pass the entities that survive in `carry` and set their positions. Keep scores, collected IDs and other progress in your own state fields beside the world. Every other entity comes again from the target level's spawns. Keep the serial so runtime IDs never repeat. In the browser, keep animation, music and other display state outside game state and reset it in the scene tracker's `leave` handler.

### Find a route

Use `findRoute` when one actor needs a route, or when the step between two cells decides whether it can pass. Examples are a slope, a thin wall or an actor that stands between cells. Use [`distanceFields`](sdk-api.md#tile-routes) when many actors share goals on a grid with whole-cell blockers.

<!-- guide: sdk -->
```ts
import { findRoute } from "simwren/level";

const heights = [
  [0, 3, 0],
  [0, 1, 1],
];
type Cell = { x: number; y: number };
const height = ({ x, y }: Cell) => heights[y]?.[x] ?? Infinity;

const next = findRoute<Cell>(
  { x: 0, y: 0 },
  {
    goal: cell => cell.x === 2 && cell.y === 0,
    key: cell => `${cell.x},${cell.y}`,
    steps: cell =>
      [
        { x: cell.x + 1, y: cell.y },
        { x: cell.x - 1, y: cell.y },
        { x: cell.x, y: cell.y + 1 },
        { x: cell.x, y: cell.y - 1 },
      ].filter(to => Math.abs(height(to) - height(cell)) <= 1),
  },
);
```

The route goes around the tall cell in four steps. It leaves out the start and ends at the goal. An empty list means that the start already meets the goal. `null` means that no route exists.

The fewest steps win. There are no weighted costs. Routes of equal length follow the order of `steps`, from the first step onwards, so list the neighbours in a fixed order. `steps` returns only the nodes that the actor can enter from that node. The search discards nodes that it has already found, but your check still runs for them, so keep it cheap. Give each place its own `key`, a string or finite number. The callbacks must not change state, and `steps` must return a finite list. `findRoute` keeps nothing between calls.

`limit` counts the start and each new node. The default is 65,536, and you can set a whole number from 1 to 1,048,576. A search that needs more nodes throws `RangeError`, because a route could still exist. Catch it, or set a limit that covers the whole map, because a live room cannot recover from an exception in `step`. An invalid limit throws `RangeError` and an invalid key throws `TypeError`. The [terrain example](https://github.com/danjdewhurst/simwren/blob/main/examples/terrain/game.ts) limits the height of each step, and [Studio](https://github.com/danjdewhurst/simwren/blob/main/examples/studio/navigation.ts) moves its NPC around doors and loose objects.
