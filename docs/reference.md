# Simwren reference

[Simwren](../README.md) uses the same TypeScript rules for local bot matches, replay and live play. Use Node.js 24 or 26 and npm.

[Examples](#try-seed-dash) · [SDK](#use-the-sdk) · [Browser UI](#browser-ui) · [Starter](#create-a-standalone-game) · [Project setup](#run-a-trusted-game-project) · [Agent workflow](#agent-workflow) · [CLI](#local-cli) · [Source map](#structure) · [Scope](#scope)

## Try Seed Dash

From the repository root, run the following commands.

<!-- guide: checkout -->
```sh
npm ci
npm run check
npm start
```

The example listens on the loopback interface on port 3177. Set `PORT` to change the port. Open the root page in one tab for practice or two tabs for a match. Tap a tile to send your wren there. Reach five seeds with a clear lead to win. A tie extends the round. Each join or departure resets the field. Your wren moves at once because the client [predicts](prediction.md) its path. Add `#motion=off` to the address to show only the room's snapshots. Run `npm run --silent latency` to compare both displays under a simulated network delay.

## Try Tide Call

After `npm ci`, run `npm run start:tide-call`. Open the root page on port 3178 in two tabs. Choose a card in each tab by touch, mouse or keyboard. The higher card wins on a flood tide and the lower card on an ebb. The room reveals both choices together. See the [rules and player contract](https://github.com/danjdewhurst/simwren/blob/main/examples/tide-call/README.md).

## Try Beam Yard

Run `npm run start:construction` from a checkout and open port 3199 in one or two tabs. Each join or departure resets the yard. Each player can place 12 parts on the shared 10 × 6 grid. Pick a tool, toggle the orientation and select a cell. Green dots mark legal starts. The outline previews the footprint. A red outline and message explain why **Confirm** is unavailable. Choose **Remove** and select any cell of your own part to estimate how many other parts will fall. A simultaneous edit can change that count. Confirm waits for the host acknowledgement before another submission. The host rejects edits from an earlier roster.

Try a bridge. Put vertical walls at C1 and E1, a horizontal floor at C3 and a roof at D4. Remove either wall. The floor stays up until you remove the other wall. The host drops all unsupported pieces on that tick, including those owned by other players. A roof carries no load.

### Construction rules

Import `construction`, `footprint` and `isEdit` from `simwren/construction`. The four arguments to `construction(width, height, slots, limit)` are positive safe integers. The last argument caps parts per slot. Invalid configuration throws a RangeError. Start with `{version: 1, parts: []}`. Save the structure as JSON and use `site.restore(JSON.parse(text))` on the same configuration. Restore checks the version, owners, geometry, quota and support from the ground up. It throws on invalid data. The example keeps state only for the current match.

`isEdit` checks command shape. Send `{kind, x, y, vertical}` to build or `{kind: "remove", x, y}` to demolish. Cells start at (0, 0) at the bottom left. A support occupies one cell, a wall or roof two and a floor three. `footprint(build)` lists cells to the right or, for vertical parts, up. One cell under the base must rest on ground or a non-roof part. Players can share supports.

Use `site.preview(state, slot, edit)` for both display and host legality. Pass the zero-based slot from the host. Success returns `next` and the number of additional pieces that `collapsed`. Failure returns an `error` code of `invalid`, `bounds`, `empty`, `owner`, `overlap`, `limit` or `support`. The room checks each command against the pre-step state. Beam Yard then repeats the check in slot order against the latest result, skipping null and newly invalid edits. The lower slot wins simultaneous claims. A build cannot rely on a support placed in the same tick.

## Try Lantern Yard

Run `npm run start:yard` from a checkout with development dependencies. Open port 3181 in one or two WebGL 2 tabs. Use WASD to move, Space to jump and F to throw. The [sandbox guide](https://github.com/danjdewhurst/simwren/blob/main/examples/lantern-yard/README.md) covers the touch controls, optional graphics and physics libraries, and the 60-tick bot replay. Run `npm run --silent simwren -- playtest --game lantern-yard --json` without a browser.

## Try Wildwood

From a checkout with development dependencies, run `npm run start:wildwood`. Open port 3182 in one or two WebGL 2 tabs. Move with WASD, hold Shift to sprint and press Space on the top step to jump across the water. Drag to orbit and scroll to zoom. See the [Wildwood guide](https://github.com/danjdewhurst/simwren/blob/main/examples/wildwood/README.md) for touch controls, the fox model and the [optional 3D modules](#optional-3d-modules).

## Try Echo Valley

Run `npm run start:valley` from a checkout with development dependencies. Open port 3183 in one or two WebGL 2 tabs. Push the crate onto the gold plate and ride the lift beyond the gate. Select **Sound off** to hear the bird or look for its yellow feathers. See the [Echo Valley guide](https://github.com/danjdewhurst/simwren/blob/main/examples/echo-valley/README.md) for both rescues and the [world helpers](#terrain-and-scene-entry) for the SDK.

## Try Terrain Studio

Run `npm run start:terrain` and open port 3196. Paint a river across tiles, add trees and test a route. Save the landscape and restart with `npm run start:terrain -- landscape.json`. See the [terrain example](https://github.com/danjdewhurst/simwren/blob/main/examples/terrain/README.md) for the file format and movement rules.

Run `npm run start:trail` on port 3197 for a two-player walk with streamed terrain and textures. See [Terrain Trail](https://github.com/danjdewhurst/simwren/blob/main/examples/trail/README.md) for room setup, memory budgets and measurements.

## Try Studio

Run `npm run start:studio` from a checkout with development dependencies. Open port 3184 in a WebGL 2 browser. Place a model, change the terrain and select **Playtest** to try your edits. Select **Export level** to save them. Restart with `npm run start:studio -- level.json` from the checkout, with the path to your export. Open **Join hosted match** in two fresh tabs to collect gems together. See the [Studio guide](https://github.com/danjdewhurst/simwren/blob/main/examples/studio/README.md) for a sample OBJ file.

## Try Burrow Run

After `npm ci`, run `npm run start:burrow`. Open the root page on port 3179 in two tabs. Move with the arrow keys or the buttons and gather seeds. Stand on a door and press the `e` key (lower case) or **Door**. One wren on a door takes both wrens to the other level. Scores and collected seeds survive each transition. The round ends when no seeds remain. The [rules](https://github.com/danjdewhurst/simwren/blob/main/examples/burrow/game.ts) and [levels](https://github.com/danjdewhurst/simwren/blob/main/examples/burrow/levels.ts) show the [level format](#levels-and-scenes). The browser loads a sprite sheet that [assets.json](https://github.com/danjdewhurst/simwren/blob/main/examples/burrow/assets.json) declares. It animates the wrens and seeds and follows your wren with a camera. Markers at the canvas edge point to the other wren and to seeds outside the view. The text above the canvas shows the scores, the other wren and the seeds left. With reduced motion, the sprites stay still and the camera moves only when your wren comes near the view edge. If the sheet fails to load, circles stand in for the sprites. Run `node examples/burrow/sprites.ts` to write the sheet again. Run `npm run --silent simwren -- playtest --game burrow --json` for a bot match that crosses the level boundary at least twice. `playtest`, `replay` and `inspect` accept Burrow traces. The `rooms` and `deploy` commands support only Seed Dash and Tide Call.

## Use the SDK

Use Node.js 24 or 26 in an ESM project. The [stable npm release](https://www.npmjs.com/package/simwren) 0.1.0 supports Last Light. Install it with `npm install --save-exact simwren@0.1.0` for that starter.

For all entry points below, including inventory and RPG, install this release candidate. The exact version also supplies the Studio MCP command.

<!-- guide: install -->
```sh
npm install --save-exact simwren@0.2.0-rc.1
```

The package includes this reference, the agent guide, the [room guide](rooms.md), the [capture guide](capture.md), the [deployment guide](deploy.md), the [local build guide](dev.md), the [release guide](release.md), the changelog and the README banner. Use the [full repository](https://github.com/danjdewhurst/simwren) for the examples, tests, artwork and other guides. The [release guide](release.md) describes the version policy, upgrades and trace compatibility. Use TypeScript with `module: "NodeNext"` for the declarations. Set `rewriteRelativeImportExtensions: true` when compiling relative `.ts` imports such as the one below. Import only the entry points below. The package blocks deep imports such as `simwren/dist/src/game.js`.

To test unreleased SDK changes, build an archive from a clean checkout with `npm ci`, `npm run check` and `npm pack`. In a separate ESM project, run `npm install /absolute/path/to/ARCHIVE`. Replace the path with the checkout directory and the filename that `npm pack` prints. Rebuild and reinstall after SDK changes.

| Entry point | Use |
| --- | --- |
| `simwren` | Define a `Game` or `PrivateGame`, check commands, project player views and call `simulate`. |
| `simwren/level` | Validate tilemaps, create entities with stable IDs and change levels inside game rules. Track the displayed scene in the browser. |
| `simwren/project` | Define a local project with `defineProject(game, settings)`. |
| `simwren/testing` | Run bots, record and validate a versioned trace, replay it and inspect a tick. Keep this data private. |
| `simwren/balance` | Compare [seeded two-player batches](balance.md) in Node workers and replay sample matches. |
| `simwren/rpg` | Define [character progression](rpg.md), abilities and skill trees for host rules. |
| `simwren/matchmaking` | Browse [public lobbies](matchmaking.md) and match whole parties by region and skill. |
| `simwren/fair-play` | Review [private server diagnostics](fair-play.md) for movement, command rates and action timing. |
| `simwren/spectators` | Host [read-only cameras, replay and highlights](spectators.md) on a separate WebSocket endpoint. |
| `simwren/server` | Attach a room to an HTTP server or create a host with an explicit public asset list. Serve declared game assets with `assetFiles()`. |
| `simwren/client` | Connect to the current origin’s `/play` endpoint from a browser and send typed commands. |
| `simwren/rooms` | Build a custom [private lobby](rooms.md#custom-clients) with creation, invitations and seat recovery. |
| `simwren/ui` | Display scores, bind buttons to mouse, touch, keyboard and gamepad input, and draw a canvas with animated sprites, layers and a 2D camera. Each helper works independently. |
| `simwren/assets` | Load declared images, sprite sheets, fonts and audio by name in the browser, and release them. |
| `simwren/construction` | [Preview, build, remove and restore modular parts](#try-beam-yard). |
| `simwren/physics` | Move boxes under gravity and resolve collisions with exact, order-free results inside game rules. See [movement and collisions](physics.md). |
| `simwren/character` | Move a character across static terrain in fixed 40 ms ticks. See [optional 3D modules](#optional-3d-modules). |
| `simwren/project3d` | Read and validate [multi-level Studio projects](#studio-projects) with one asset library. |
| `simwren/combat` | Resolve [melee, hitscan and projectile attacks](#combat) on the host. |
| `simwren/plugins` | Enable [versioned Studio inspectors and game rules](plugins.md) with an explicit host grant. |
| `simwren/host` | Allocate and drain [private match servers](host.md) with a fixed capacity. |
| `simwren/inventory` | Manage [private bags, equipment and recipes](#inventory) with shared resources. |
| `simwren/voice` | Use [push-to-talk and text chat](chat.md) with an opt-in single-room host. |
| `simwren/vehicles` | Simulate [cars, boats and aircraft](vehicles.md) with host seat and exit checks. |
| `simwren/environment` | Restore a [calendar phase and gameplay events](#environment) at any tick. |
| `simwren/level3d` | Import OBJ geometry, validate [Studio levels](#studio-levels) and compile a collision world. |
| `simwren/layout` | Generate [seeded Studio layouts](layout.md) with connected rooms, settlement plots and treasure. |
| `simwren/world3d` | Validate a heightmap, spawn players and walk across terrain and boxes. |
| `simwren/dynamics3d` | Push a block on a track, carry lift riders and test triggers. |
| `simwren/spatial3d` | Compute stereo pan and gain from a sound source and a listener. |
| `simwren/model3d` | Load glTF or GLB models and blend skeletal clips with Three.js. |
| `simwren/camera3d` | Direct local follow, fixed and orbit views and play cutscenes with Three.js. |
| `simwren/follow3d` | Orbit, zoom and avoid camera obstructions with Three.js. |
| `simwren/audio` | Play declared music and sound effects in the browser with separate volumes, mute and cleanup. |
| `simwren/predict` | Smooth real-time movement in the browser with interpolation and local prediction. The room stays authoritative. See [prediction and smoothing](prediction.md). |

<!-- guide: host -->
```ts
import { createHost } from "simwren/server";
import { game } from "./game.ts";

const { server } = createHost(game, {
  "/": ["text/html", "index.html"],
  "/client.js": ["text/javascript", "dist/client.js"],
});
server.listen(3177, "127.0.0.1");
```

Use a trusted game and a private project directory. The host reads the files once, relative to the working directory. It serves only the exact URL keys. The caller chooses the bind address and must close connected clients and the server on shutdown. Bundle browser imports or supply an import map for bare package names. The client entry has no Node imports. See the [standalone consumer test](https://github.com/danjdewhurst/simwren/blob/main/test/consumer/main.ts) for bot, replay and private view examples.

### Inventory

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

### Player interest

Call `projectInterest` from `PrivateGame.view(state, slot)` to limit a large scene for each browser and bot. Derive the observer and permissions from host state. For example, this view hides other players' private objects and always includes the permitted quest target.

<!-- guide: sdk -->
```ts
import { projectInterest } from "simwren";

type Item = { id: number; x: number; y: number; region: string; owner: number | null };
type Player = { x: number; y: number; region: string; target: number };

function view(state: { players: Player[]; items: Item[] }, slot: number) {
  const player = state.players[slot];
  if (!player) return null;
  return projectInterest(
    state.items,
    ({ owner, id, x, y, region }) =>
      owner === null || owner === slot ? { id, x, y, region } : null,
    {
      region: player.region,
      distance: { from: player, radius: 20 },
      relevant: item => item.id === player.target,
    },
  );
}
```

The projection must return only permitted JSON fields or `null` to omit the entity. The helper calls `relevant` only on permitted results. A true result overrides both spatial limits. Otherwise all specified limits must match. Regions use strict string or number equality. Distance includes the boundary and uses Euclidean world units with optional `z` (default zero). A negative or nonfinite radius throws `RangeError`. An empty `PlayerInterest<View>` selects all permitted results.

The helper scans the supplied list once per slot and returns a fresh array in source order. Replace the entire previous list on every snapshot, including an empty list. Discard cached entities on terminal close. The default lobby masks transient outages. For immediate cleanup on transport loss, use the `transportClosed` callback on `connectRoom` (see [rooms](rooms.md)). Invalidate draws still in progress on transport loss and check the connection generation before each cache update. The next snapshot covers entry, exit, deletion, teleport or resume without a baseline. The server still simulates the complete world. Keep full state, traces and unrestricted entity references out of the view.

### Private rooms

Use `./node_modules/.bin/simwren rooms --port 0 --json` in a generated game. In this checkout, build first, then use `npm run --silent simwren -- rooms --game seed-dash --port 0 --json` or select `tide-call`. The CLI supplies the invitation screen, retains the current state on a disconnect and stops all rooms on exit. The ordinary `dev` command keeps one room that resets on roster changes.

Use `createRoomHost(game, files, options)` or `attachRooms(server, game, options)` from `simwren/server`. The same entry exports `roomClientFiles()` for existing `connect` clients and `createLocalSaveStore(directory, options)` for [saved player progress](rooms.md#save-player-progress). See the [room guide](rooms.md) for options, limits, lifecycle, wire messages and a complete host example.

### Self-host a game

Use `./node_modules/.bin/simwren deploy --port 0 --json` in a trusted generated project to start a separate local Docker container. The [deployment guide](deploy.md) lists supported files, limits, verification and rollback. In the checkout, use `npm run --silent simwren -- deploy --game tide-call --json` or select `seed-dash`. The CLI reports a healthy instance and its local image ID. It never replaces an existing instance.

Use [`simwren verify CONTAINER --json`](deploy.md#verify-a-game-on-two-devices) for a guided two-player test on that deployment. Supply the full container ID. Use a private HTTPS origin for separate devices or rehearse on the same host. The command returns one report after both players join, move, score and reconnect.

Use `simwren host CONTAINER --json` with the full container ID to see room counts. Add `--action drain` to pause new rooms or `--action open` to accept new ones again. Invitations and seat recovery still work. Check [the update procedure](deploy.md#update-or-roll-back) before a traffic change.

### Optional 3D modules

[Install the candidate or a local archive](#use-the-sdk) to use these entry points. The controller has no graphics dependencies. For the Three.js display modules, install the versions used by [Wildwood](https://github.com/danjdewhurst/simwren/blob/main/examples/wildwood/scene.ts) with `npm install three@0.187.0` and, for TypeScript, `npm install -D @types/three@0.187.0`. Supply your own Three.js instance and loader. Bundle the browser modules or serve them with an import map.

#### Character movement

<!-- guide: sdk -->
```ts
import { createCharacter, stepCharacter } from "simwren/character";

const ramp = { x: 0, z: 0, width: 4, depth: 4, top: 0.5, rise: 1 };
const player = createCharacter(0, 0, 2);
const next = stepCharacter(player, { x: 0, z: -1, sprint: false, jump: false }, [ramp]);
```

Call `stepCharacter` once per 40 ms tick with a validated world-space direction. It caps the magnitude at one, walks at 4 m/s and sprints at 7 m/s. A fresh jump press on the ground lifts the feet 1.6 m. Keep the returned JSON state, including `vy` in m/s, `grounded` and `jumpHeld`. Spawn on the ground. The first step checks support. Without terrain the character falls indefinitely, so the game owns recovery.

Use finite values in metres with Y up. Each `Surface` extends down from its top. Give its X/Z centre, positive width and depth, and centre height `top`. Optional `rise` defaults to zero. Positive values raise the negative Z edge. Keep its magnitude at most half the depth. The 0.64 m square footprint follows steps up or down by at most 0.32 m. Allow at least 0.28 m per tread. The controller resolves X then Z to slide along walls. It does not simulate ceilings, moving platforms or contact between characters.

#### Terrain and scene entry

<!-- guide: sdk -->
```ts
import { defineWorld, enterWorld, heightAt, travel } from "simwren/world3d";

const world = defineWorld({
  id: "grove",
  origin: { x: -1, z: -1 },
  heights: [[0, 0, 0], [0, 0.25, 0.25], [0, 0.25, 0.25]],
  maxSlope: 0.5,
  placements: [{ kind: "tree", x: 0.5, z: 0.5, width: 0.4, depth: 0.4, top: 3 }],
  spawns: [{ x: -0.5, z: -0.5 }],
});
const ground = heightAt(world, 0, 0); // 0.25 m
const next = enterWorld(world).map(point => travel(world, point, 0.1, 0));
```

`defineWorld` validates and freezes a detached copy. Use finite metres with Y up. The rectangular grid needs at least two rows and two columns. Start at `origin` and advance one metre along +X per column and +Z per row. Split each cell from its (1, 0) corner to (0, 1). `heightAt` samples the terrain triangle, including outer vertices, and throws `RangeError` outside the grid. `maxSlope` limits the magnitude of the triangle’s gradient in metres of rise per horizontal metre.

Each placement has a nonblank `kind` and a `Box` with centre `x`, `z`, positive full `width` and `depth`, and an absolute `top` above the terrain at its centre. Supply at least one walkable spawn clear of placements. Invalid worlds throw `TypeError` or `RangeError`. Keep the world outside snapshots. On a transition, call `enterWorld(destination)` for fresh foot points in spawn order and reset the game’s other level state in the same tick.

`travel(world, point, dx, dz, extra = [])` returns a new point. Supply displacements per tick and optional temporary boxes. Each substep resolves X then Z to allow a slide along an obstacle. The square footprint has half-width `radius` (0.32 m). `overlaps(x, z, box)` checks horizontal overlap only. The highest box under the footprint can support a player above a steep slope. Steps onto boxes allow up to 0.32 m of ascent. Drops settle immediately. A call that requires more than 4096 substeps of 0.32 m throws `RangeError`.

#### Studio projects

`readProject(text)` from `simwren/project3d` validates a UTF-8 JSON string. `parseProject(value)` validates decoded data. Both return an independent project or throw on invalid input. The raw text and normalised project each have a 4 MiB limit. For decoded data only the normalised size can be checked.

A project has `projectVersion: 1`, a shared `assets` array, an ordered `levels` array of 1–16 entries and a `start` level ID. Each entry has the level fields below except `version` and `assets`, plus a unique `id` of 1–32 ASCII letters, digits, underscores or hyphens. Object references use asset IDs. Rename and reorder levels without changing their IDs. Revalidate all levels after a library edit.

Optional `prefabs` holds up to 128 flat templates. Each has a unique trimmed `name` (1–48 UTF-16 units) and 1–128 ordinary `objects` without groups. Coordinates use the original terrain grid. A level’s optional `instances` array associates each linked `group` with its template `name`. The optional flag `independent: true` requests local channel allocation for new circuit members. Group members in level order must match template order, assets, relative positions and rotations after translation and quarter turns. The first member defines the transform. Each instance has an `overrides` array with one list per member. Each list names the fields that use local values from the level object, even if the values match the template. Allowed keys are `scale`, `role`, `channel`, `shape`, `gravity`, `bounce`, `mass`, `friction`, `impulseX`, `impulseZ`, `joint`, `anchorX`, `anchorZ`, `limit`, `breakImpulse` and `elevation`. Other values must match the template. See the [prefab example](https://github.com/danjdewhurst/simwren/blob/main/examples/studio/README.md#reuse-a-prefab). The standalone result contains resolved objects and omits links.

A project level can declare up to 128 `exits`, for example `[{"x":10,"z":8,"condition":"complete","destination":"level-2","spawn":1}]`. Use distinct walkable interior cells away from spawn points. Each destination must name another level ID. Cycles are valid. The zero-based spawn index (0 or 1) selects the first player's start. Use `touch` for immediate travel or `complete` to require a level win first. The [Studio guide](https://github.com/danjdewhurst/simwren/blob/main/examples/studio/README.md#connect-levels) describes shared checkpoints. Standalone levels omit exits.

A standalone version 1 level becomes a project with start ID `level-1`. Mixed formats and broken references fail. Call `projectLevel(project, id)` on a validated project for a detached standalone level with the shared assets. Omit the ID to select the start. Save with `JSON.stringify(project)`.

#### Combat

`createCombat` from `simwren/combat` returns a public `Game<CombatState, Fire>`. Use it with a room or `simulate`. The host assigns each slot its fighter in array order. The rules copy the initial configuration. A game with movement can pass a fresh state with updated centers to the combat step before each tick.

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

Send only `{ tick: 0, aim: { x: 1, y: 0, z: 0 } }` with the latest observed state tick and a direction. Each component must be in [−1, 1] and the vector length must be at least 0.000001. The host normalizes it. A null frame entry means no fire. The room takes the first valid command per slot. It rejects extra fields, dead shooters, cooldown violations, future ticks and ticks at or before the last accepted shot from that slot. The nonnegative integer `maxDelay` defaults to zero. Delayed fire within that many ticks uses current positions and starts cooldown on acceptance. Tick numbers start at zero per match. Use a match identifier in a wrapper if commands can cross resets.

The latest step replaces `hits`. Each event records owner slot, target slot, weapon kind and nominal damage before health clamps at zero. Older projectiles resolve first, then new shots in slot order. All use the same pre-step targets, so both fighters can die together.

Run `node examples/combat/run.ts` in the checkout for a headless duel. Run `node --test test/combat.test.ts` to compare both WebSocket clients with replay after every tick.

#### Environment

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

#### Studio levels

The optional `Level.appearance` field uses the exported `Appearance` type. Supply all five fields. Defaults are `{ sun: "west", shadows: "standard", fog: "clear", particles: "none", reduced: false }`. Other choices are east, north or south for sun, low or off for shadows, mist or dusk for fog and snow or fireflies for particles. Reduced effects disable shadows and particles. Studio checks the browser motion preference at scene load. The simulation ignores these settings. Older editors drop them on save.

The optional `simwren/level3d` module works in Node.js and the browser without Three.js. For example, load a Studio export in Node.js and inspect the player starts.

<!-- guide: sdk -->
```ts
import { readFileSync } from "node:fs";
import { compileLevel, parseLevel } from "simwren/level3d";
import { enterWorld } from "simwren/world3d";

const level = parseLevel(JSON.parse(readFileSync("level.json", "utf8")));
const world = compileLevel(level);
console.log(enterWorld(world));
```

`parseLevel(input)` accepts a decoded JSON value and returns an independent, editable `Level`. `compileLevel(level)` repeats validation and returns a detached, frozen [World](#terrain-and-scene-entry). The level name becomes the world ID. Each box has its asset ID as its kind and rises from the terrain at its centre. Keep the level for visuals and gem positions. Both functions throw `TypeError` or `RangeError` on invalid data.

| Version 1 field | Required data |
| --- | --- |
| `version`, `name` | The number `1` and a nonblank name of at most 64 characters. |
| `heights` | 17 rows of 21 heights from 0 to 3 m in 0.25 m steps. Use `heights[z][x]` with origin (0, 0) and 1 m spacing. |
| `assets` | Up to 16 reusable `Asset` records. Each has a unique `id` of 1–32 ASCII letters, digits, underscores or hyphens, a `#rrggbb` string in `color`, full `width` and `depth` of 0.1–8 m, `height` of 0.5–8 m and a `vertices` array. |
| `objects` | Up to 128 `Placement` records. Each adds an `asset` ID to a `Cell`. The axis-aligned footprints must fit the terrain and may touch but cannot overlap. |
| `spawns`, `gems` | Exactly two player starts in slot order and 1–32 gems (0–32 with custom rules). Use distinct cells with a slope at most 0.75 and space for the player footprint. |

A `Cell` has integer `x` from 1 to 19 and integer `z` from 1 to 15. Validation checks each marker locally. Test the paths between them in play.

The built-in IDs `pine`, `oak`, `rock` and `crate` require empty vertex arrays. OBJ models store a flat list of XYZ triples, three per nondegenerate triangle. X and Z run from −0.5 to 0.5 and Y from 0 to 1. Multiply each axis by its model dimension. OBJ limits are 2,048 triangles per asset and 8,192 across the library. A glTF asset uses an empty vertex array plus `gltf`, the base64 encoding of a complete GLB or JSON glTF file. Allow 32,768 triangles across the glTF library. All placed copies together may use up to 32,768 imported triangles. See the [Studio guide](https://github.com/danjdewhurst/simwren/blob/main/examples/studio/README.md) for format limits.

Optional placement properties extend version 1. Existing levels default to static objects with unit scale and no rotation. Older editors may discard these properties. Use the new host for interactive exports.

| Field | Meaning |
| --- | --- |
| `rotation`, `scale`, `group` | Y rotation in degrees (0, 90, 180 or 270), uniform multiplier 0.25–4, optional editor group ID (1–24 ASCII letters, digits, underscores or hyphens). |
| `role`, `channel` | Omit role for static scenery or choose `switch`, `trigger`, `door`, `lift`, `objective` or `dynamic`. Signals use integer channels 1–8 (default 1). |
| `shape`, `gravity`, `bounce` | Dynamic body footprint (`box` or `ball`), gravity 1–30 m/s² and restitution 0–1. Defaults are box, 10 and 0. |
| `mass`, `friction` | Dynamic body mass 0.25–100 kg and friction coefficient 0–1. Defaults after opt-in are 1 and 0.4. |
| `impulseX`, `impulseZ` | Initial world-axis impulses, −20 to 20 N·s each. Both default to zero. |
| `joint`, `anchorX`, `anchorZ` | Optional `hinge` or `suspension` on a dynamic box. Supply both integer offsets in metres (−18 to 18) from the body to a static object's centre, before quarter turns and independent of scale. The target must exist in the same scene or template. |
| `limit` | Required with a joint only. Hinge angle on each side of rest (0.05–180 degrees) or maximum deck descent (0.05–5 m). Suspension requires a higher anchor top and zero horizontal impulses. |
| `breakImpulse` | Optional threshold on a dynamic body (0.1–1000 N·s, inclusive). Omit for no break. A joint releases its body. A free body disappears. |
| `elevation` | Rest height above terrain for a joint, initial drop for a dynamic body or vertical travel for a lift, 0–5 m. Defaults are 0 and 2 respectively. |

Any of the four momentum fields enables [momentum and stacking](https://github.com/danjdewhurst/simwren/blob/main/examples/studio/README.md#momentum-yard) on a dynamic body. Omit all four and the joint for direct pushes. Opted-in snapshots add `vx` and `vz` in m/s. Balls record rotation in radians. Travel along X changes `rollZ` and travel along Z changes `rollX`.

[Joint physics](https://github.com/danjdewhurst/simwren/blob/main/examples/studio/README.md#joints-and-breaks) uses the same 50 ms steps. Hinge snapshots can add `yaw` relative to the authored angle (radians) and `omega` (radians per second). The first break sets `broken: true` on the object for this attempt. Optional scene `debris` records up to eight burst origins with tick age 0–14. Debris has no contacts.

`compileLevel` returns transformed static boxes in placement order. Studio uses the placement metadata to replace these boxes with gameplay contacts at runtime. Its snapshots include player participation and per-object positions, vertical speeds and activation flags. Use matching Studio client and host versions.

`importOBJ(text, id, color)` returns one `Asset` for the library. Supply at most 524,288 characters of OBJ text with Y up. Use three coordinates per `v` and convex `f` faces with positive or relative negative position indices. The importer splits each face into a fan of triangles, ignores materials, UVs and normals, and fetches no files. It scales the longest horizontal side to 1 m and clamps each dimension to the allowed range. Invalid geometry or metadata throws `TypeError` or `RangeError`.

#### Studio quests

A level may include one `quest` with `scope` (`shared` or `individual`), an opening `objective` and 1–32 `branches`. Each branch requires all six string fields below. Text has no outer spaces.

| Field | Value |
| --- | --- |
| `id`, `from` | Unique branch ID and parent ID, each 1–32 characters. Only the root uses the reserved ID `start`. |
| `choice` | Button label, 1–48 characters, unique among siblings. |
| `objective` | Next objective or final text. All objectives have 1–160 characters. |
| `when` | Empty or a rule variable name. The host checks for true or nonzero before the frame. |
| `reward` | Empty or a collectible name of up to 48 characters. Names identify rewards within a quest. |

The host reserves panel index 12 for quests. The button index identifies the branch in declaration order. The host checks the visit, level, current parent and prerequisite. A level transition or reset takes priority over choices. A new match clears the journal. Retry, Restart and return visits preserve paths and rewards. The level definition lists all possible branches and rewards publicly. A snapshot exposes only the current shared or own card.

The optional host-only `journal` array stores level ID, owner (slot or −1 for shared), ordered branch IDs and unique rewards. Use the same project revision and seat identities to restore it. The [quest tests](https://github.com/danjdewhurst/simwren/blob/main/test/studio-quest.test.ts) round-trip the journal with the version 1 save codec and `playerGame(project).acceptsJournal`, then compare each frame with replay. Keep this whole-match data private. Never put it in a player's profile or accept it from a client. Studio holds live progress in memory and does not write it to disk.

Private room resume restores the same seat. Studio and standalone local sockets lack identity proof. They keep shared progress but retire a departed seat's started individual quests for the rest of the match. A replacement cannot inspect those paths or claim those rewards again. The absent card reveals that the former player started the quest. If the first choice was unique, its reward is therefore inferable. Use private rooms when this matters.

#### Studio player panels

An optional level field `panels` contains 1–12 panels in display and keyboard order. Each panel has five required fields. The [sample](https://github.com/danjdewhurst/simwren/blob/main/examples/studio/sample.ts) includes a ranger who offers two items.

| Field | Value |
| --- | --- |
| `layout` | `Menu`, `HUD`, `Inventory` or `Dialogue` |
| `text` | 1–180 characters of plain text. Insert `{page}`, `{item}`, `{gems}` or `{rule.NAME}`. Braces mark bindings only. |
| `page` | Up to 32 characters. Empty matches all pages. Players start on `start`. |
| `when` | Empty or one binding name without braces. Empty means no extra condition. Zero, false and empty values hide the panel. |
| `buttons` | Up to four objects with `label` (1–48 characters), `page` (1–32 characters, a defined page or `start`) and `item` (up to 32 characters). Empty item retains the current item. |

Use exact case and omit outer spaces. Gems count team pickups. Rule names refer to public level variables. Players send only `{scene, visit, panel, button}` with the current scene ID, host visit token and zero-based indices. The host rejects stale choices and choices after a win or loss. The server resolves the visible action for the sender before movement. A choice takes one input tick. It can change only the sender's page and single inventory slot. A transition, retry or restart takes precedence and resets both interfaces.

Panel definitions, item options and rule values are public. Only the recipient's snapshot includes their current `personal: {page, item}` when panels exist. A seat change clears that seat's private values in linked games and games with a calendar or quest on the start level. Other single-level matches reset for everyone on roster changes. Private Docker rooms preserve the choice on a valid seat resume. Local hosts do not authenticate players or save choices. Older editors drop panels on save. Update both editor and host.

#### Custom Studio rules

Add an optional `rules` object to a level. Its TypeScript type is `Rules` from `simwren/level3d`. With rules, only an explicit outcome ends play. Without rules, collect every gem and reach every objective as before. Use a current host and editor together. Older versions can discard rules.

For a trigger at (4, 4), this example awards a win on the second activation.

<!-- guide: fragment -->
```json
{
  "variables": [{ "name": "visits", "initial": 0 }],
  "handlers": [
    {
      "on": { "role": "trigger", "x": 4, "z": 4, "active": true },
      "conditions": [],
      "actions": [{ "add": "visits", "amount": 1 }]
    },
    {
      "on": { "role": "trigger", "x": 4, "z": 4, "active": true },
      "conditions": [{ "variable": "visits", "equals": 2 }],
      "actions": [{ "outcome": "win" }]
    }
  ]
}
```

- Declare 0–32 variables. Each unique, case-sensitive name starts with an ASCII letter and has up to 31 more ASCII letters, digits or underscores. The initial value fixes the type to boolean or safe integer. Use 0 instead of -0 in rule values for JSON replay. Both players share variables and channel overrides for one level. Each game reset restores initial values, clears overrides and clears the outcome.
- After movement and physics, sample all switch toggles, trigger presses and releases, and first objective contacts. Match a change to the specified `active` value at the exact role and cell. Objectives only activate. Update references in the file if a source moves.
- Check 1–64 handlers once each in file order, even for simultaneous contacts. All 0–8 conditions must pass. Compare a variable to a same-type literal as above, or check a channel with `{"channel":2,"active":true}`. Channels 1–8 start each tick with the combined switch and trigger signals unless an override exists.
- Apply 1–8 actions in order. Later handlers see earlier writes. Use `{"set":"visits","value":0}` for assignment, or add a signed integer as above. Addition clamps to the safe integer range. A channel action such as `{"channel":2,"active":false}` overrides that channel until another write or reset. Doors and lifts use the result this tick, with the usual door clearance check.
- The first `win` or `loss` outcome stops dispatch. The tick finishes and subsequent steps freeze the snapshot. Inspect `state.won` or `state.custom.lost`. Panel actions cannot alter rule variables or the outcome. Actions cannot emit events, invoke code or start handlers. Each tick has at most 512 condition checks and 512 actions. Imports reject unknown rule fields, invalid references and type mismatches.

#### Blocks, platforms and triggers

Use `simwren/dynamics3d` before horizontal travel. The [Echo Valley rules](https://github.com/danjdewhurst/simwren/blob/main/examples/echo-valley/game.ts) show how to update the boxes each tick.

- `shuttle(from, to, tick, travelTicks, pauseTicks)` returns one coordinate. It pauses at each end and travels linearly in both directions. Use nonnegative whole ticks, at least one per trip, and a safe integer period. Invalid times throw `RangeError`.
- `carry(point, oldPlatform, newTop)` returns a fresh point. A rider whose feet overlap the platform at exactly its old height moves to the new height.
- `pushOnTrack(block, axis, target, actors)` returns the next centre coordinate on an unobstructed one-way X or Z track. Pass `"x"` or `"z"` and each actor’s `{ point, dx, dz }`. For a Z track, resolve lateral X movement against obstacles first. The strongest push toward the target wins. An actor in front limits travel.
- `triggered(point, centre, radius)` includes the boundary of a sphere. For a pressure plate, test the block centre and omit the gate from the extra boxes when the plate activates.

#### Directional sound

`spatialMix(listener, yaw, source, halfDistance = 6)` from `simwren/spatial3d` takes two finite 3D points and the camera yaw in radians. At zero yaw the listener faces −Z. Positive yaw turns toward −X. The result has `pan` from −1 (left) to +1 (right) and linear `gain` from 1 at the listener to 0.5 at `halfDistance`. A nonpositive or nonfinite half-distance throws `RangeError`. A source directly above or below the listener stays centred.

The helper needs no graphics or audio library. The [browser example](https://github.com/danjdewhurst/simwren/blob/main/examples/echo-valley/sound.ts) applies the values to Web Audio stereo panners and gain nodes after a user gesture. Keep audio playback and camera rotation out of the simulation.

#### Models and cameras

<!-- guide: fragment -->
```ts
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { animateCharacter, loadModel } from "simwren/model3d";
import { createFollowCamera } from "simwren/follow3d";

const model = await loadModel(new GLTFLoader(), "/fox.glb");
const animator = animateCharacter(model, THREE);
const camera = new THREE.PerspectiveCamera(55, 16 / 9, 0.1, 100);
const follow = createFollowCamera(camera, THREE);
```

Serve the model and any external glTF buffers or textures. Configure decoders on the loader as needed. A load failure preserves the loader error as `cause`. Each independently animated scene needs its own skeleton and animator. Supply clips named idle, walk, run and jump (case insensitive). A missing clip throws. Call `animator.update(motion, seconds)` each frame with a finite non-negative delta. Transitions blend over 0.16 seconds. Jump plays once and holds its last pose.

Use a scene-root perspective camera. Call `follow.orbit(yawDelta, pitchDelta)` in radians and `follow.zoom(delta)` in world units. Positive yaw turns from +Z toward +X. Pitch stays between 0.06 and 1.3 radians. Positive zoom moves out. The requested distance starts at 5.8 and stays between 2 and 10. Each frame, call `follow.update(feet, obstacles, seconds)` with the player position and solid raycast targets, excluding the player. The camera aims 1.15 units above the feet. Nine rays sample the near plane. Thin obstacles can fit between rays. The camera retracts immediately, even inside the minimum zoom, and eases back after the obstruction clears.

### Local camera direction

Use one director per scene-root perspective camera. It starts in follow mode. Supply Three.js as above. The module has no runtime import of Three.js.

<!-- guide: fragment -->
```ts
import { createCameraDirector } from "simwren/camera3d";

const director = createCameraDirector(camera, THREE);
director.follow.orbit(0, 0.18);
director.select({ mode: "orbit", center: { x: 0, y: 1, z: 0 },
  radius: 8, pitch: 0.4, yaw: 0, radiansPerSecond: 0.3, fov: 58 });
const wide = { position: { x: 0, y: 6, z: 10 }, yaw: 0, pitch: 0.55, fov: 62 };
director.play([
  { ...wide, seconds: 0 },
  { ...wide, seconds: 2, pitch: 0.4, fov: 42, transition: "smooth" },
  { ...wide, seconds: 3, transition: "cut" },
  { ...wide, seconds: 4 },
]);
```

Call `director.update(feet, obstacles, elapsedSeconds)` once per frame with a nonnegative delta. Only follow uses the feet and obstacles. Select `{ mode: "fixed", pose: wide }` for a static view or `{ mode: "follow" }` to resume the original lens and follow controls. Orbit uses a positive radius in world units around a fixed center.

Use world coordinates, YXZ angles in radians and vertical FOV in degrees strictly between 0 and 180. Positive pitch looks down. Roll defaults to zero. Use finite numbers and at least two keys with strictly increasing times from zero. Invalid bounds throw `RangeError` before playback changes. Each destination key specifies linear interpolation by default, smoothstep or a cut at its timestamp. Orientation follows the shortest quaternion arc. Repeat a pose at a later time to hold it.

Playback pauses the base rig. The final timestamp or `director.stop()` restores its pose and lens. A replacement sequence keeps the original return pose. Selecting another rig interrupts playback. Gate local commands and camera controls while `director.playing` is true. Clear held inputs at both boundaries. [Wildwood](https://github.com/danjdewhurst/simwren/blob/main/examples/wildwood/client.ts) demonstrates skip, Escape and disconnect cleanup. No camera data enters a replay.

### Browser UI

Both starter import maps include `simwren/ui`. The responsive layout uses the scoreboard, controls and canvas helpers. The minimal layout loads none until you import one. For an older game, rebuild or reinstall the SDK and add `"simwren/ui": "/simwren-ui.js"` beside `simwren/client` in the import map. The local CLI serves both modules. A custom host must supply the same routes or bundle the modules.

This example expects a canvas, a score container, a status paragraph and a button with ID `boost`. The server supplies each player's scores, turn and result. Keep command validation in the game rules.

<!-- guide: fragment -->
```ts
import { connect } from "simwren/client";
import { bindControls, canvas2d, scoreboard, type MatchDisplay } from "simwren/ui";

const show = scoreboard(document.querySelector<HTMLElement>("#scores")!,
  document.querySelector<HTMLElement>("#status")!, ["Coral", "Sky"]);
const boost = document.querySelector<HTMLButtonElement>("#boost")!;
const art = canvas2d(document.querySelector("canvas")!);
boost.disabled = true;
const room = connect<MatchDisplay & { fuel: number }, { boost: true }>(snapshot => {
  const { state, connected, slot } = snapshot;
  show(snapshot, state);
  boost.disabled = !connected.every(Boolean) || state.winner != null || state.turn !== slot;
  art.clear();
  art.bar({ x: 8, y: 8, width: 100, height: 12 }, state.fuel / 100, "gold", "navy");
}, () => {
  boost.disabled = true;
});
const unbind = bindControls([{ button: boost, key: "b", run: () => room.send({ boost: true }) }]);
```

`room.send(command)` returns `number | false`: the command's sequence on this connection, from 1, or `false` when the socket is closed. A truthy check still works. Each snapshot also carries `tick` and `ack`, the steps in the current match and the latest command sequence that the room handled. [Prediction](prediction.md#acknowledgements-on-the-wire) uses them.

**Scores.** Create `scoreboard(root, status, names?)` once with two separate elements. Call its return value with a snapshot and a `MatchDisplay`. Supply one numeric score per slot in absolute order. Names default to Player 1, Player 2 and so on. The helper creates a `.player[data-slot]` row with a name span and a score in `strong`. It marks the local name with “(you)” and writes all labels as text. It reuses the rows until the slot count changes.

The live status shows a wait if a slot is vacant. Otherwise it shows the result, turn or active play, in that order. `winner` accepts a zero-based slot, `"all"` for a shared win or `"draw"`. Omit `winner` or use `null` during play. Omit `turn` or use `null` for simultaneous play. An optional `message` overrides automatic status text. Invalid slots and mismatched list lengths throw `RangeError`.

**Controls.** Each `Control` supplies a native `button`, a `run` callback, a `hold` callback or both, an optional exact `KeyboardEvent.key` and an optional `gamepad` button index. TypeScript and the runtime reject a control without `run` or `hold`. Use distinct buttons from one document, and unique shortcuts and gamepad buttons per call. Release a button before you bind it again. Invalid bindings throw before registration. Keep Enter, Space and Tab for native keyboard use. Shortcuts ignore repeats, composition, editable fields, unavailable buttons and keys with Ctrl, Alt or Meta. Shift can produce a matching printable character. The helper sets `aria-keyshortcuts`. Call `unbind()` when you remove the controls to detach the listeners and restore prior shortcut labels.

All devices share one action. `run` executes once per activation. A mouse click, a tap, Enter or Space on the focused button and assistive technology use the native click. A shortcut runs on its first keydown. A gamepad button runs when it changes to pressed. A tap and its compatibility click count as one activation. A pointer that leaves the button before release does not run the action. Keep validation in the game rules, because the server still checks each command.

For a shortcut or a gamepad press, `hold(true)` runs before `run`. A pointer reports `hold(true)` on press and `hold(false)` on release, then its click runs `run`. The helper passes an error from a callback to `reportError` and continues, so other controls and later presses still work. If two bindings in one document use the same shortcut or gamepad button, a press reaches only the earliest binding whose control is available.

While a modal dialog is open, a shortcut or a gamepad press can only activate a button in the top modal. This includes a modal in an open shadow root, such as **Room options** on a private host. The browser keeps focus in the top modal, so the helper uses focus to find it. If focus is outside every modal and one modal is open, only buttons in that modal respond. If focus is outside every modal and two or more modals are open, no control responds, because the helper cannot tell which modal is on top. The helper cannot see a dialog in a closed shadow root. Without `:modal` support, an open dialog limits shortcuts and gamepad presses only while focus is inside it.

`gamepad` uses the [standard layout](https://w3c.github.io/gamepad/#remapping) index, for example 0 for the bottom face button, 9 for Start and 14 or 15 for left or right on the directional pad. The helper reads the same index from every connected gamepad, and each gamepad presses separately. A gamepad with `mapping` set to `"standard"` follows that layout. Other gamepads report an empty `mapping` and can number their buttons differently. A gamepad press counts only while the document has focus and is visible. The helper polls gamepads on each animation frame while one is connected, so it misses a press and release between two frames. A button already down at binding, during focus loss or while the page is hidden must rise before it counts.

Browsers expose gamepads only in a secure context, such as HTTPS or `localhost`. A page on a plain HTTP network address, or one that a permissions policy blocks, gets no gamepad input. Keyboard and pointer input still work. A gamepad press is not a user activation. A `run` callback from a gamepad cannot open a popup, enter full screen or start audio that needs one.

`hold(true)` reports the start of a hold from a pointer, a key or a gamepad button. `hold(false)` reports the end after the last of these releases the control. Focus loss, a hidden page, `pagehide` and `unbind()` end every hold. Removal of a gamepad ends the holds of that gamepad. Meta, or Command on macOS, ends key holds, because macOS sends no keyup for a key that is down while Command changes. A pointer hold also ends on `pointercancel`, `lostpointercapture`, a context menu, or a later pointer event with no buttons down, for example after the button becomes disabled. A held button has a `data-held` attribute for styling. Give a held control a shortcut for keyboard players, and add `touch-action: none` to stop a touch scroll from cancelling the hold.

For a control with `run`, native Enter and Space activation runs the action without a hold. A control with only `hold` has no click action. While it has focus, Enter or Space holds it from keydown until keyup or blur. A click without a pointer or key, for example from assistive technology or `button.click()`, toggles its hold. The first click starts the hold and the next click ends it. Enter and Space with Ctrl, Alt or Meta neither hold the control nor activate it natively, so they cannot toggle the hold. A modifier pressed during a key hold does not keep the hold, and a keyup outside the button still ends it, for example after `hold(true)` disables the button. If the button becomes disabled, hidden or removed during a toggled hold, the hold ends at the next key or pointer press in the document. If the binding has gamepad buttons and a gamepad is connected, the next gamepad poll also ends it. Without such an event, it ends at focus loss, a hidden page, `pagehide` or `unbind()`. Show the held state in the game so that assistive technology users can follow it.

<!-- guide: fragment -->
```ts
const thrust = document.querySelector<HTMLButtonElement>("#thrust")!;
const unbindThrust = bindControls([
  { button: thrust, key: "ArrowUp", gamepad: 7, hold: held => room.send({ thrust: held }) },
]);
```

`Control` was an interface with a required `run` before gamepad and hold support. It is now a type alias. Code that reads `control.run` from a `Control` must handle `undefined`. An interface cannot extend `Control`. Use an intersection type instead.

**Player preferences.** Import `playerPreferences`, `preferenceProblem`, `subtitle` and the `PlayerPreferences` type from `simwren/ui`. The [Last Light audio example](https://github.com/danjdewhurst/simwren/tree/main/examples/audio) shows a complete editor and game.

<!-- guide: fragment -->
```ts
const profile = playerPreferences("my-game:player-a", {
  controls: { boost: { key: "b", gamepad: 0, touch: "left" } },
  sound: { on: false, muted: false, music: 0.5, effects: 0.8 },
  reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches,
  palette: "default", subtitles: true, subtitleScale: 1,
});
const next = profile.read();
next.subtitleScale = 1.5;
const { problem, persisted } = profile.save(next);
subtitle(captionElement, profile.read(), { speaker: "Pilot", text: "Boost ready" });
```

Use a nonempty game and player identifier, without credentials. Each profile reads version 1 from local storage once. An optional third argument supplies `getItem` and `setItem`. Missing, corrupt, incompatible or inaccessible data selects the supplied defaults. Invalid defaults throw. `read()` returns a copy. `save(next)` and `reset()` return a null problem on success, including in-memory changes when storage fails (`persisted: false`). Reset restores the original defaults. An invalid edit leaves the active profile unchanged. `preferenceProblem(defaults, candidate)` checks without saving and returns null or a reason (`invalid` or `conflict`) with the action and field when known.

Keep the same action names and assign each a unique lowercase ASCII letter, digit or arrow key name, standard gamepad index (0–16) and named touch position from the defaults. Swap touch positions together and move the native buttons in DOM order to preserve keyboard order. Unbind before each new `bindControls` call. Pass `{ foldCase: true }` as the second argument to match uppercase input to lowercase shortcuts. The default stays case-sensitive.

Music and effect volumes range from 0 to 1. Use the sound values with `createAudio` and keep browser activation separate. The game applies its own `default`, `contrast` and `ocean` colours and skips optional motion when requested. Call `subtitle(node, preferences, cue)` on game events regardless of sound availability. It writes plain text with a speaker label at 1–2 rem. A null cue or disabled subtitles clears and hides the node.

**Canvas.** `canvas2d(canvas)` requires a 2D context. Coordinates use the canvas bitmap size before CSS scaling. Use `art.ctx` for custom work. The helpers preserve drawing styles and the current path. Supply a text equivalent alongside visual information.

| Method | Effect |
| --- | --- |
| `clear()` | Clear the canvas rectangle under the current transform and clip. |
| `rect(x, y, width, height, color)`, `circle(x, y, radius, color)` | Fill a rectangle from its top left or a circle about its center. |
| `text(value, x, y, font, color)` | Center a string at the point with a canvas font such as `"24px system-ui"`. |
| `grid(columns, rows, draw)` | Visit each cell in row order with zero-based `column`, `row` and its box. Both counts must be positive safe integers. |
| `bar(box, fraction, color, track)` | Fill from left to right. Clamp a finite fraction to 0–1. |
| `sprite(image, box, source?)` | Scale a loaded image or canvas into the destination. Use an optional source box for a sprite sheet. |
| `animate(sheet, box, clip, ms)` | Draw the frame of a clip that shows `ms` milliseconds after the clip starts. |
| `camera(view, draw)` | Run `draw` in world coordinates. The world point `view.x`, `view.y` appears at the canvas top left, scaled by `view.zoom`. |
| `layers(items)` | Draw each item's `draw` callback in order of `layer`, then `depth`, then list position. |

A box has `x`, `y`, `width` and `height`. Invalid grid counts and nonfinite fractions throw `RangeError`. The helpers never fetch assets or send commands on their own.

**Sprites, layers and camera.** Animation time and the camera are display state. Keep them in the browser and out of game state, so the same inputs give the same states with or without graphics. Draw the world through `camera`, then fixed overlays such as edge markers after it in canvas pixels. Keep scores and other text in HTML beside the canvas, so zoom, text size and forced colors apply to them. Give the canvas `role="img"` and point `aria-describedby` at that text.

<!-- guide: fragment -->
```html
<div id="scores"></div>
<canvas width="320" height="240" role="img" aria-label="Level" aria-describedby="scores"></canvas>
<p id="status"></p>
```

<!-- guide: fragment -->
```ts
import { openAssets } from "simwren/assets";
import { connect } from "simwren/client";
import { canvas2d, type Clip, follow, type Layered, scoreboard } from "simwren/ui";

type State = { hero: { x: number; y: number }; scores: number[] };
const canvas = document.querySelector("canvas")!;
const art = canvas2d(canvas);
art.ctx.imageSmoothingEnabled = false; // Sharp pixel art.
const show = scoreboard(document.querySelector("#scores")!, document.querySelector("#status")!);
const sheet = await (await openAssets()).sheet("sprites");
const walk: Clip = { frames: [0, 1, 2, 3], fps: 8 };
const world = { width: 640, height: 480 };
let hero = { x: 320, y: 240 }; // World units: the center of the hero.
connect<State, never>(
  snapshot => {
    hero = snapshot.state.hero;
    show(snapshot, { scores: snapshot.state.scores }); // Real text, not canvas pixels.
  },
  () => {},
);

const started = performance.now();
function frame(now: number) {
  // No other transform is active, so the canvas bitmap size is the view size in canvas pixels.
  const view = follow(hero, canvas, world);
  const heroBox = { x: hero.x - 16, y: hero.y - 16, width: 32, height: 32 };
  art.clear();
  art.camera(view, () => {
    const items: Layered[] = [
      { layer: 0, draw: () => art.rect(0, 0, world.width, world.height, "#2b5946") },
      { layer: 1, depth: hero.y, draw: () => art.animate(sheet, heroBox, walk, now - started) },
    ];
    art.layers(items);
  });
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
```

- `animate(sheet, box, clip, ms)` takes its arguments in the order of `sprite(image, box, source?)`: what to draw, where, then which frame.
- A `Sheet` has an `image`, a frame `count` and `frame(index)`, which returns a source `Box`. `SpriteSheet` from `simwren/assets` fits. A `Clip` lists zero-based sheet frame indices and a positive `fps`. `loop` is true, false or omitted, and defaults to true. `Box`, `Sheet`, `Clip`, `Camera` and `Layered` are exported read-only types.
- `frameAt(clip, ms)` returns the sheet frame index. Clip frame k starts at exactly (k × 1000) / fps ms. A looping clip repeats. Otherwise the last frame stays. A negative time shows the first frame, because an animation frame timestamp can come before the start time. A nonfinite time, an empty clip, an invalid fps, a `loop` that is not a boolean or a frame index that is not a non-negative integer throws `RangeError`.
- `animate` also throws `RangeError` before it draws if the sheet `count` is not a positive safe integer or any clip frame is outside the sheet, even a frame the clip does not show yet.
- `follow(point, canvas, world)` centers a camera on a world point and keeps the view inside a world from (0, 0) to `world.width` and `world.height`. `canvas` is the drawing size in the units that `camera` uses and an optional `zoom`. A world smaller than the view stays centered. Nonfinite values, a size that is not positive and a zoom that is not positive and finite throw `RangeError`.
- `camera` rounds its offset to whole units of the current coordinates. With no other transform, those are canvas pixels. If you scale the context first, for example by the device pixel ratio, pass `follow` the canvas size in the scaled units. The offset then rounds to whole scaled units, which are whole device pixels only for an integer scale.
- Each `layers` item draws between `save` and `restore`, so it starts with the canvas state from before the call. `camera` and `layers` restore the canvas state even when a callback throws. A callback that calls `ctx.save()` must restore it before it returns or throws, or its state stays on the stack. Both check every position, layer and depth before they draw. Equal layers and depths keep list order.

See how [Burrow Run](https://github.com/danjdewhurst/simwren/blob/main/examples/burrow/render.ts) animates two wrens and seeds, follows the local wren, marks items outside the view and describes the picture in text.

### Levels and scenes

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

Each legend key is one printable ASCII character. `tiles` lists rows from top to bottom. All rows have the same length. Coordinates are zero-based tile columns `x` and rows `y`. A spawn ID uses 1–64 ASCII letters, digits, underscores or hyphens and must be unique in its level. Optional `data` must be JSON.

| Function | Effect |
| --- | --- |
| `parseLevel(value)` | Validate one level, usually from `JSON.parse`, and return a frozen copy. The input stays unchanged. |
| `parseLevels(values)` | Validate several levels and return a `Map` by level ID. Duplicate level IDs fail. |
| `tileAt(level, x, y)`, `solid(level, x, y)` | Read a legend entry, or `null` outside the map. `solid` is true for solid tiles and every position outside the map. |
| `enterLevel(levels, id, serial, { carry, skipKinds, removed })` | Return a fresh `World` with `level`, `entities` and `serial`. Carried entities come first, with their IDs and data. Spawns follow in file order with the ID `levelId/spawnId`. `skipKinds` leaves out kinds such as start points. `removed` leaves out IDs that must not return, such as collected items. |
| `addEntity(world, { kind, x, y, data })` | Add a runtime entity with the ID `kind#serial` and increase the serial. |
| `sceneTracker({ enter, leave })` | Browser display only. Call `show(levelId)` with each snapshot and `end()` on shutdown. `leave` runs for the old scene before `enter` runs for the new one. Repeated snapshots of the same level call nothing. |

Invalid data throws `LevelError` with a `code` (`format`, `version`, `tile`, `bounds`, `duplicate` or `level`), a JSON `path` such as `$.tiles[1][2]` and a `detail` message. Both functions return fresh data and never change their inputs, so a failure leaves the caller's state as it was. `enterLevel` checks the serial, each carried entity's `id`, `kind`, integer position and other fields, and duplicate IDs. It keeps extra fields such as `hp`. Every field must be JSON without `-0` or array holes. A carried entity outside the target map or on a solid tile fails with `bounds`. `parseLevel` does not check spawns against solid tiles. `addEntity` applies the same entity checks and checks for duplicate IDs. It cannot check tiles, because a world holds only the level ID, so call `solid()` first. JSON data must not contain `-0`, because JSON loses its sign. Spawn and carried coordinates at `-0` become `0`.

A live room has no recovery from an exception in `step`. Check every possible transition when the game loads, as Burrow Run does in `checkDoors`, so a broken level link fails before the first match.

**In the browser.** Generated projects map `simwren/level` to `/simwren-level.js`, and the Docker image includes it. There is no bundler, so `client.ts` cannot import `game.ts` at runtime. Keep the tile data that the client draws in `client.ts`, or serve it from a custom host.

**What survives a transition.** The game decides. Pass the entities that survive in `carry` and set their positions. Keep scores, collected IDs and other progress in your own state fields beside the world. Every other entity comes again from the target level's spawns. Keep the serial so runtime IDs never repeat. In the browser, keep animation, music and other display state outside game state and reset it in the scene tracker's `leave` handler.

### Game assets

Declare images, sprite sheets, fonts and audio once in `assets.json` beside `simwren.ts`. `dev`, `rooms`, `screenshot` and `deploy` serve each file at `/assets/NAME` and nothing else. In the browser, `openAssets()` from `simwren/assets` loads each asset by name and `release()` frees it. New starters include `"simwren/assets": "/simwren-assets.js"` in the import map. Add it to an older game. The [asset example](https://github.com/danjdewhurst/simwren/blob/main/examples/assets/README.md) in the full repository adds an image, a sheet, a font and a clip to the starter.

<!-- guide: data -->
```json
{
  "version": 1,
  "assets": [
    { "name": "wren", "type": "image", "file": "assets/wren.png" },
    { "name": "lamps", "type": "sheet", "file": "assets/lamps.png", "frameWidth": 16, "frameHeight": 16 },
    { "name": "star", "type": "font", "file": "assets/star.ttf", "family": "Last Light Icons" },
    { "name": "chime", "type": "audio", "file": "assets/chime.wav" }
  ]
}
```

The file contains only `version` and `assets`. A game without the file has no assets and works as before.

| Field | Rule |
| --- | --- |
| `name` | Unique. 1 to 64 letters, digits, underscores or hyphens. Start with a letter or digit. The host serves the file at `/assets/NAME`. |
| `type` | `image`, `sheet`, `font` or `audio`. Other fields fail. |
| `file` | A relative path inside the project with forward slashes and a file extension. Hidden segments, `..` and absolute paths fail. A link, named pipe or other non-regular file as the final segment fails. A linked directory passes only when it resolves inside the project. |
| `frameWidth`, `frameHeight` | Sheets only. Whole pixels from 1 to 4096. The image must divide into equal frames. |
| `family` | Fonts only and optional. A string of 1 to 64 letters, digits, spaces, underscores or hyphens. The default is the asset name. Use the family in quotes in CSS and Canvas fonts, for example `'16px "Last Light Icons"'`. |

| Type | Extensions |
| --- | --- |
| `image`, `sheet` | `.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.avif` |
| `font` | `.woff2`, `.woff`, `.ttf`, `.otf` |
| `audio` | `.mp3`, `.m4a`, `.wav`, `.ogg` |

Some Safari versions cannot decode `.ogg`. Use `.m4a` or `.mp3` for audio that must play in every browser. Each file can have up to 16 MiB. All files together can have up to 64 MiB. A list can have up to 256 assets. `assets.json` can have up to 1 MiB.

The host opens each declared file once at startup without a link in the final segment and keeps its bytes in memory. The check does not detect a hard link. Do not hard-link files from outside the project. The check assumes that nobody changes the project tree while the host starts: a directory that becomes a link between the check and the read is not detected. `dev` rebuilds after a change to `assets.json` or a declared file and reads them again after each successful build. Restart `rooms` or `deploy` after a change. The host serves the derived list at `/simwren-assets.json` and each file only at its `/assets/NAME` route. Other paths return 404, including the original file paths. Each response has `X-Content-Type-Options: nosniff`, `Cache-Control: no-cache` and a content-hash `ETag`. A matching `If-None-Match` gets 304. The deploy stage copies `assets.json` and the declared files into the image and no other project files.

`check`, `dev`, `rooms`, `screenshot` and `deploy` stop before a host starts when the list is invalid, a file is missing or unreadable, or a limit fails. They exit 1. With `--json` they return `code: "assets"`, a `reason`, a `nextStep` and, for a field, the JSON `path`:

<!-- guide: output -->
```json
{"ok":false,"code":"assets","reason":"Duplicate asset name \"wren\" at $.assets[0] and $.assets[4].","nextStep":"Give each asset a unique name.","path":"$.assets[4].name"}
```

In the browser, `openAssets({ signal })` fetches the list. An aborted signal rejects with its reason. Each method loads its asset once and returns the same promise until you release it. Use the method for the declared type.

| Method | Result |
| --- | --- |
| `image(name)` | An `ImageBitmap`. |
| `sheet(name)` | A `SpriteSheet` with `image`, `frameWidth`, `frameHeight`, `columns`, `rows` and `count`. `frame(index)` returns the source rectangle. Indices start at 0 and run in row order from the top left. Another index throws `RangeError`. |
| `font(name)` | A loaded `FontFace`, added to `document.fonts` under the declared family. |
| `audio(name, context?)` | An `AudioBuffer`, decoded with your context or a 48 kHz offline context. Playback stays in your code. |
| `release(name?)` | Frees one loaded asset, or all of them without a name. It closes bitmaps, removes the font from `document.fonts` and drops the audio. A later call loads again. A load in progress rejects with `released`. |

Release on `pagehide` only when `event.persisted` is false. A page in the back-forward cache can return without a reload. Failures reject with `AssetError` from `simwren/assets`. Check `error.code` and `error.asset`. The message names the asset and a next step. A wrapped failure keeps the original error in `cause`.

| Code | Cause |
| --- | --- |
| `manifest` | The host serves no valid asset list, or the request for it failed. Use the SDK host or add `assetFiles()` to a custom host. |
| `missing` | The name is not in `assets.json`. The message lists the declared names. |
| `type` | The asset has another type. The message names the correct method. |
| `load` | The request or its body failed, or the host returned an HTTP error. |
| `format` | The browser cannot decode the file or rejects the font family, or a sheet does not divide into its frames. |
| `released` | `release` ran before the load finished, even if the load then failed. |

For a custom host, spread `assetFiles(root)` from `simwren/server` into the files for `createHost` or `createRoomHost`. Also serve `/simwren-assets.js` from `simwren/assets`. The function reads every declared file and returns its bytes. Call it once and pass the same result to each host that serves the game. The hosts serve those bytes without a copy, so do not change a returned or custom `Uint8Array` after you pass it to a host. It throws `AssetListError` with `code: "assets"`, `reason`, `nextStep` and `path` for an invalid list or file.

<!-- guide: fragment -->
```ts
import { assetFiles, createRoomHost } from "simwren/server";

createRoomHost(game, { ...files, ...assetFiles(".") }, options);
```

### Music and sound effects

`createAudio(assets, options)` from `simwren/audio` plays declared `audio` assets in the browser. It uses the loader from `openAssets()`. Playback stays outside the rules, state and inputs. Keep one player per page. New starters include `"simwren/audio": "/simwren-audio.js"` in the import map. Add it to an older game. `dev`, `rooms`, `screenshot` and `deploy` serve the module. A custom host must also serve `/simwren-audio.js` from `simwren/audio`. The [audio example](https://github.com/danjdewhurst/simwren/blob/main/examples/audio/README.md) in the full repository adds music, a chime and volume controls to the starter.

<!-- guide: fragment -->
```ts
import { openAssets } from "simwren/assets";
import { createAudio } from "simwren/audio";
import { sceneTracker } from "simwren/level";

// Call connect() before this line, so a slow asset list never delays the join.
const assets = await openAssets();
const audio = createAudio(assets, {
  music: 0.5,
  effects: 0.8,
  onproblem: problem => showHint(problem.message),
});
// Browsers play sound only after an input event. After the player turns sound on, ask again from each input handler.
button.addEventListener("click", () => {
  if (soundChosen) void audio.unlock();
});

const scene = sceneTracker({
  enter: level => void audio.music(level === "cave" ? "drips" : "meadow"),
  leave: () => audio.stopEffects(),
});
// In the snapshot handler:
scene.show(state.world.level);
if (state.score > previous.score) void audio.effect("chime");
```

| Member | Behaviour |
| --- | --- |
| `status` | `locked` until the browser allows sound, then `running`. A device can lock it again. `unavailable` means no Web Audio, or the browser or other code closed the context. A closed context stops all music, and `playing` becomes null. `closed` follows `close()`. |
| `unlock()` | Asks the browser to play sound. Call it from an input event handler. Resolves `true` when audio runs. Otherwise it reports `blocked` and resolves `false` after at most 250 ms. The browser can still start audio after that. Then `status` changes, `onchange` runs and the requested track starts. `unlock()` also loads a failed track again, so call it from game controls only while `status` is not `running`. It never resumes a closed context. |
| `music(name)` | Loops one track and stops the previous one with a short fade. A call with the requested name never restarts the track, so you can call it on every snapshot. It also never loads a failed track again. A different name or the next `unlock()` loads it again. `null` stops the music. While audio is locked, the request waits until audio runs. `music()` never resumes the context itself. A load that finishes after a newer request never starts. Resolves `true` when the track plays. |
| `effect(name)` | Plays a clip once. Clips can overlap. Resolves `false` without sound while audio is locked or the clip fails. Effects never queue for later. |
| `setVolume(channel, value)`, `volume(channel)` | `channel` is `"music"` or `"effects"`. Values run from 0 to 1. A value below 0 becomes 0 and a value above 1 becomes 1. `NaN` or a non-number throws `RangeError`. The default for each channel is 1. Changes ramp over a few milliseconds, so they do not click. |
| `mute(muted)`, `muted` | Silences both channels and keeps the volumes. The music keeps its position, so unmute continues it. |
| `track`, `playing` | The requested track and the track that plays now. Both are null when no music plays. |
| `stopEffects()` | Stops the effects that play now. An effect whose clip still loads never starts. Call it when a scene ends. |
| `close()` | Stops all sound, disconnects its nodes, removes listeners and closes the context that the module created. A context from `options.context` stays open. Later calls, `setVolume()` and `mute()` change nothing. Release the assets separately. |

Options are `music`, `effects`, `muted`, `context`, `onproblem` and `onchange`. `onchange` runs after a change to the status, the playing track, the mute state or a volume. Problems never throw and never stop the game. An error from `onproblem` or `onchange` goes to `reportError()` and playback continues. `onchange` can call `music()`. The latest request wins and only one track plays. A problem from a request that a newer request replaced, or from a closed player, is never reported. `onproblem` receives `{ code, asset, message, cause }`:

| Code | Cause |
| --- | --- |
| `blocked` | The browser did not allow sound. Call `unlock()` from the next input. `asset` is null. |
| `unavailable` | A clip failed to load or decode, the browser has no Web Audio, or the context closed. `asset` names the clip or is null. `cause` holds the `AssetError` or other error. The next `unlock()` or a different track name loads a failed track again. A failed effect loads again at its next `effect()` call. |

The message can include a technical cause. Show a short text to the player and log the message and `cause` for yourself.

Each clip loads at its first use, so the first effect can play late. To load a clip earlier, call `assets.audio(name)` after `openAssets()`. The loader keeps the decoded clip for the player.

Close the player on `pagehide` only when `event.persisted` is false, as for assets. A page in the back-forward cache can return with its sound intact.

Sound must not surprise or exclude players. Start with sound off, or ask the player first, and start music only after the player turns sound on. Give a mute button and separate music and effect volumes. Keep the button names fixed and show the state with `aria-pressed`. Save the choice and the volumes, for example in `localStorage` inside `try`/`catch`, and use them at the next visit. Show the same information as text where a sound gives information, as the game state already does in the starter.

### Create a standalone game

Use Node.js 24 or 26 and npm. Run these commands in the directory that will contain the new game. No Simwren checkout or global installation is necessary.

<!-- guide: create -->
```sh
(
  set -e
  npx simwren create last-light --json
  cd last-light
  npm install
  npm run --silent check
  npm run --silent playtest -- --record match.json
  ./node_modules/.bin/simwren replay match.json --json
  ./node_modules/.bin/simwren inspect match.json --tick 1 --json
)
```

`npx simwren` can reuse a local or global executable. Use `npx simwren@0.1.0 create last-light --json` for the exact stable CLI. An SDK from the npm registry writes a `simwren` dependency of `^VERSION` in the new `package.json`. An SDK from git writes its git spec. To keep the exact registry candidate in the generated game, run the [exact candidate install command](#use-the-sdk) inside it instead of `npm install`. For local archives, preserve the generated file dependency. npm also installs TypeScript 7 and Node types. With an SDK installed in a project, use `./node_modules/.bin/simwren create ../last-light --json`.

A global npm install also writes `^VERSION`, because npm keeps no record of the source of a global package. A global install of a local archive thus needs that version in the registry. Any other SDK copy, such as a checkout, a local directory or a local archive installed in a project, gives an absolute `file:` dependency on the copy you ran. `npx` with a local archive or directory fails, because npm can remove its temporary copy. Install the archive in a project first. In a checkout, run `npm ci`, `npm run build` and `npm run --silent simwren -- create ../last-light --json`. Keep that checkout or installation in place. If it moves, update the path in the new project's `package.json` and run `npm install` again.

`create DIRECTORY [--layout responsive | --template NAME] [--json]` only writes files. Use a trusted, writable parent directory. Keep exclusive access until the command finishes. An existing directory, file or symbolic link fails with exit 1 and code `create`. Missing or extra arguments, an unknown layout or a repeated option exit 2. Success returns `ok`, the absolute `directory` and a `nextStep`. Use `create --help` for syntax.

The default starter uses a minimal HTML page. For a responsive canvas, two player labels, match scores, live status and touch controls, use `simwren create ../last-light --layout responsive`. This replaces only `index.html` and `client.ts`. Both layouts use the same rules, bots, dependencies and trace format.

In [Last Light](../templates/starter/README.md), take one or two lights per turn. The player who takes the last light wins. The two bots finish in seven ticks. Edit `game.ts` for rules, `simwren.ts` for bots and replay identity, and `client.ts` and `index.html` for controls and appearance.

From the new directory, run `npm run dev` and open the root page on port 3177 in two tabs. Each saved edit rebuilds the game and reloads both tabs. A compile error names the file on the page until the next successful build. Open `/simwren-dev/debugger` to step through a trace and replay it with the current rules. Stop with Ctrl+C. Use `npm run --silent dev -- --port 0 --json` for a free port. See [local builds and matches](dev.md) for asset paths, compiler requirements and exit codes.

For [a private screenshot](dev.md#capture-a-players-view), install `playwright-core` in the new project and set `CHROME_PATH` to a local Chromium executable. Run `./node_modules/.bin/simwren screenshot first.png --json` there. From the SDK checkout, [test all three games in two browser contexts](https://github.com/danjdewhurst/simwren/blob/main/docs/testing.md#optional-browser-checks) with `npm run test:browser`.

### Solo game templates

The npm 0.1.0 release lacks solo templates. With the [candidate SDK](#use-the-sdk) installed, run `./node_modules/.bin/simwren create ../my-game --template pick`. From a Simwren checkout, run `npm ci` and `npm run build` first. Then run `npm run simwren -- create ../my-game --template pick` and enter a menu number or genre. The picker writes prompts to stderr. For scripts, pass the genre directly. An unknown choice or a combination with `--layout` exits with code 2 before directory creation.

<!-- guide: checkout -->
```sh
npm run simwren -- create ../my-game --template platformer
cd ../my-game
npm install
npm run check
npm run playtest
npm run export
```

| Genre | Game | Objective | Keys |
| --- | --- | --- | --- |
| `platformer` | Sunset Skip | Cross three gaps to reach the flag. Jump from each edge. | A/D step left/right, W jumps three tiles forward |
| `rpg` | Vault of Thorns | Defeat two guardians. Guard against 6 damage and gain a level after the first fight. | A strikes, S guards, D drinks your tonic |
| `shooter` | Orbit Patrol | Clear all five lanes before the drones land. Each action uses one of 14 moves. | A/D move left/right, F fires |
| `survival` | Frostwatch | Keep food and heat above zero for 12 hours. Every third hour costs two heat. | F catches fish, C chops wood, S feeds the fire |

Tap the buttons or use the keys. R resets the game. Each tick lasts 100 ms and uses the last valid action. Wait for a jump to finish before the next step. The other games wait for each choice.

Use `npm run dev` for live edits with one local player. The SDK runs the rules on the server and checks the bot route against a replay. Each game imports only the core types, project helper and browser connection. The original Canvas art ships under the SDK's MIT licence.

Change the rules and solution in `game.ts`, increment the rules revision in `simwren.ts` and edit the pixel patterns in `client.ts`. The generated README explains how to add an action. After each change, run `npm run check` and `npm run export`. The export replaces `dist/play.html`. Copy that file alone and open it directly in a modern browser with import map support. It embeds the game, art, controls, local tick loop and licence. No SDK, network or server is necessary for play. The offline file has no shared scores or multiplayer authority. Extend `export.mjs` if you add external assets or runtime imports.

### Run a trusted game project

In the directory that contains your ESM `package.json`, create `simwren.ts`. Export a single project as the default. This counter example expects a public game with two slots, numeric state and commands of 1. See the [private game example](https://github.com/danjdewhurst/simwren/blob/main/test/consumer/simwren.ts) for a different bot view type.

<!-- guide: project -->
```ts
import { defineProject } from "simwren/project";
import { game } from "./game.ts";

export default defineProject(game, {
  gameId: "counter",
  rulesRevision: "1",
  bots: [() => 1, () => 1],
  maxTicks: 20,
  done: score => score >= 10,
  report: score => ({ score }),
});
```

Use the locally installed executable from the game directory. These commands take the game from the project. The checkout's separate example CLI still accepts `--game` and `--seed`.

<!-- guide: counter -->
```sh
./node_modules/.bin/simwren --help
./node_modules/.bin/simwren playtest --record match.json --json
./node_modules/.bin/simwren replay match.json --json
./node_modules/.bin/simwren inspect match.json --tick 1 --json
```

Use only trusted projects. Playtest and replay import `simwren.ts` with your user permissions. Node strips types, so use erasable syntax and explicit `.ts` imports. Help and inspection do not load the project. The CLI never selects a module path from trace contents. The entry point sends console output from project code to stderr. Reserve stdout for the CLI. Keep reports, logs and traces private.

The SDK returns `result`, `trace` and `summary` from `project.playtest()`. The CLI returns the summary with `ok`, `gameId`, `ticks`, `repeatable` and optional JSON `report`. Supply one bot per slot. An optional `check(state, tick)` returns an assertion failure message or undefined. The tick budget limits simulation steps, not the execution time of trusted code. Use a deterministic initial state. The SDK checks every replay step. A different game's trace fails with `unknown-game` in the CLI or `RangeError` in `project.replay(trace)`.

## Explore a level

Use `explore(game, plan)` from `simwren/testing` with a deterministic public `Game`. The [Studio example](https://github.com/danjdewhurst/simwren/blob/main/examples/studio/explore.ts) supplies a typed `Exploration<State, Input>`. Run `node examples/studio/playtest.ts` from the checkout for four JSON results. No browser or server is required.

- Set `seed` to an unsigned 32-bit integer. Set `maxActions` and `timeLimitMs` to non-negative safe integers. Zero permits the initial checks only. The runner checks elapsed wall time between expansions and frame attempts. It cannot interrupt synchronous callbacks. Use an ample time limit for repeatable results.
- Supply a non-empty array of `objectives` with unique nonblank names and a `progress(state)` function for each. Return a finite number from 0 to 1. The runner expands states by frame count, then higher total progress, then seeded tie order. It checks each child immediately in candidate order. It stops when all objectives equal 1 in one state (`complete`) or the optional `check(state)` returns a defect reason instead of undefined (`defect`). Checks take precedence at each state, including the initial state.
- Return area names from `areas(state)` and an ordered array of possible simultaneous frames from `candidates(state)`. Each attempt costs one action, even a duplicate or rejected frame. Use one command or null per slot. The runner skips frames with missing or rejected commands and checks legality against the pre-step state. Invalid limits, objectives or frame widths throw. Use lossless JSON for states and commands, as for traces. Equal serialized states must have the same future behaviour. Keep callbacks pure, return fresh states and treat frames and area arrays as immutable.
- The report counts `actions` and distinct `states` by JSON serialization. `visited` lists unique areas in discovery order. `stuck` records depth and areas where no proposed legal frame changed state. A cycle need not have a stuck state. Memory grows with the explored states and retained paths.
- `frames` and `progress` describe the first terminal route or the best partial route. Replay with `simulate(game, report.frames)` from `simwren` and repeat the same check. A defect route has minimum length among the supplied choices. Only `defect` proves a violated assertion. Neither `action-limit` nor `time-limit` nor an empty frontier (`exhausted`) proves an unreachable goal in the full game.

With seed 138 the solo player toggles a switch. In co-op the second player holds a trigger while the first crosses the door. Both routes reach the checkpoint and turn toward the gem in 30 frames. The fixed bot moves right with the other slot idle for the same action count. Exploration visits 11 versus 8 rounded cells solo and 14 versus 4 in co-op. A mismatched door channel produces a six-frame defect in each mode.

## Agent workflow

1. Edit [the rules](https://github.com/danjdewhurst/simwren/blob/main/examples/seed-dash/game.ts). The browser only submits a target tile. The server assigns the slot and calculates movement and scores.
2. Run `npm run --silent playtest`. The command emits one JSON object and exits with a failure code if the match stalls or any state differs on replay.
3. Run `npm run check` to check lint and formatting, compile, test the simulation and WebSocket room, and repeat the bot match. Restart the example after edits.

The default bots produce this result. Slots start at zero.

<!-- guide: output -->
```json
{"ok":true,"repeatable":true,"ticks":51,"winner":0,"scores":[5,1]}
```

## Local CLI

After `npm ci`, run `npm run --silent simwren -- --help` from the repository root. Append `--json` for one JSON object on stdout. The npm separator passes arguments to Simwren. No global installation or build is necessary.

Record a reference match before you edit the rules. After the edit, replay the same file and inspect the first tick that differs. This example uses tick 12. Each command runs in a fresh process. Use `COMMAND --help` for its syntax.

<!-- guide: checkout -->
```sh
npm run --silent simwren -- playtest --record match.json --json
npm run --silent simwren -- replay match.json --json
npm run --silent simwren -- inspect match.json --tick 12 --json
```

Seed Dash is the default game. `playtest` and `playtest --game seed-dash` run the bots for up to 500 ticks. The summary matches `npm run --silent playtest` above. `repeatable` checks tick 0 and every step. A mismatch exits with code 1. The npm script reports the first mismatch on stderr. The CLI returns `repeatability` with the tick and reason in JSON mode.

For [Tide Call](https://github.com/danjdewhurst/simwren/blob/main/examples/tide-call/README.md), save the trace in a private directory that Git ignores. Use a trusted parent directory that other users cannot replace. The command below does not change permissions on existing directories.

<!-- guide: checkout -->
```sh
(umask 077 && mkdir -p .simwren/traces)
npm run --silent simwren -- playtest --game tide-call --seed port --record .simwren/traces/port.json --json
npm run --silent simwren -- replay .simwren/traces/port.json --json
npm run --silent simwren -- inspect .simwren/traces/port.json --tick 2 --json
```

Tide Call bots play five rounds in five ticks. The optional `--seed` takes 1–64 case-sensitive ASCII letters, digits, underscores or hyphens. Use `--seed=-port` for a seed that starts with a dash. The default is `harbour`. The same seed reproduces the deal. The summary includes the seed, and `repeatable` checks every tick. The seed `port` gives this result.

<!-- guide: output -->
```json
{"ok":true,"repeatable":true,"seed":"port","ticks":5,"scores":[3,2],"winner":0}
```

Keep traces and command output private. Tide Call traces include both hands, pending choices and the seed.

- `playtest --record FILE` saves a successful match as a version 1 trace. Choose a new path in an existing directory. The command creates the file with Unix mode `0600` and refuses to overwrite it. Publication requires hard link support. Git ignores the example path `/match.json`.
- `replay` selects the rules by `gameId` (`seed-dash`, `tide-call`, `burrow` or `lantern-yard`) and checks the initial state and every step. For Tide Call, it reconstructs the deal from `initialState.seed`. Success returns `ticks`, `recordedRulesRevision` and the current `rulesRevision`. A revision change alone is allowed. The first state mismatch returns both revisions, `code` (`initial` or `divergence`), `tick`, `inputs`, a state-relative `path` such as `$.birds[0].score`, `expected` and `actual`. An absent field has value `null` and `missing` names the absent side. A rejected frame returns `code: "input"`, the revisions, `tick`, `inputs` and the zero-based `slot` (`null` for an incorrect frame width).
- `inspect` reads `tick`, `inputs` and `expectedState` from the trace without loading the game. Use a decimal integer from 0 through the number of steps. Tick 0 has the initial state and `inputs: null`. Tick `n` from 1 has the frame and resulting state at `steps[n - 1]`. Inputs follow slot order. A `null` slot means no new command. Trace ticks continue across round resets.

Trace files can contain up to 16 MiB, including the final newline. Both trace readers require a regular UTF-8 JSON file. Use the file directly instead of a symbolic link.

| Exit | Meaning | JSON fields |
| --- | --- | --- |
| 0 | Success | `ok: true` and the result, such as `help` |
| 1 | Operation failed | `ok: false`, a stable `code`, `reason` and `nextStep` |
| 2 | Invalid usage | The same error fields with `code: "usage"` |

Invalid arguments exit 2. These include an unknown `--game`, a seed for Seed Dash, an invalid `--seed` and an invalid or out-of-range tick.

A missing or invalid Tide Call seed in a trace makes replay exit 1 with code `trace` and path `$.initialState.seed`. Inspection still works. File errors (`read`, `write`), invalid JSON (`json`), malformed or unsupported traces (`trace`), unknown trace game IDs (`unknown-game`) and replay mismatches exit 1. A stalled match (`budget`), changed replay state (`repeatability`) or failed game module (`game`) also exits 1.

Errors produce a human diagnostic on stderr. Without `--json`, failures leave stdout empty. Use `./` before a filename that starts with a dash.

## Structure

| File | Role |
| --- | --- |
| [src/game.ts](https://github.com/danjdewhurst/simwren/blob/main/src/game.ts) | Defines the game contract and replays input frames. |
| [examples/cli.ts](https://github.com/danjdewhurst/simwren/blob/main/examples/cli.ts) | Connects the [CLI commands](https://github.com/danjdewhurst/simwren/blob/main/src/cli/commands.ts) to Seed Dash, Tide Call, Burrow Run, Lantern Yard and the [replay SDK](https://github.com/danjdewhurst/simwren/blob/main/src/testing/replay.ts). |
| [src/level.ts](https://github.com/danjdewhurst/simwren/blob/main/src/level.ts) | Validates tilemaps, creates entities with stable IDs and builds the world for a new level. |
| [src/server.ts](https://github.com/danjdewhurst/simwren/blob/main/src/server.ts) | Attaches one authoritative WebSocket room to an HTTP server. |
| [src/server/rooms.ts](https://github.com/danjdewhurst/simwren/blob/main/src/server/rooms.ts) | Owns the invites and reserved seats for independent matches. |
| [examples/seed-dash/game.ts](https://github.com/danjdewhurst/simwren/blob/main/examples/seed-dash/game.ts) | Defines the field, legal targets, movement, scores and round reset. |
| [examples/seed-dash/playtest.ts](https://github.com/danjdewhurst/simwren/blob/main/examples/seed-dash/playtest.ts) | Runs the bots and checks the replay. |
| [src/predict.ts](https://github.com/danjdewhurst/simwren/blob/main/src/predict.ts) | Interpolates between snapshots and predicts this player's commands in the browser. |
| [examples/seed-dash/client.ts](https://github.com/danjdewhurst/simwren/blob/main/examples/seed-dash/client.ts) | Draws server snapshots and maps taps to tiles. |
| [examples/seed-dash/motion.ts](https://github.com/danjdewhurst/simwren/blob/main/examples/seed-dash/motion.ts) | Supplies the prediction and blending rules. It turns the `#motion` mode that `client.ts` reads (the default `predict`, `smooth` or `off`) and the reduced-motion setting into predictor options. |
| [examples/seed-dash/latency.ts](https://github.com/danjdewhurst/simwren/blob/main/examples/seed-dash/latency.ts) | Compares the three display modes under simulated network profiles for `npm run --silent latency`. |
| [examples/seed-dash/serve.ts](https://github.com/danjdewhurst/simwren/blob/main/examples/seed-dash/serve.ts) | Serves the demo and attaches the room. |
| [test](https://github.com/danjdewhurst/simwren/tree/main/test) | Checks game rules, replay and real WebSocket clients. |

A [public or private game](https://github.com/danjdewhurst/simwren/blob/main/ARCHITECTURE.md#player-views-and-command-legality) supplies `slots`, `tickMs`, `initial()`, `accepts(value)` and `step(state, inputs)`. Each frame holds one command or `null` per slot. The last valid command before a tick wins by default. Set `inputPolicy: "first"` to keep the first valid command per slot in that tick. A null command leaves the prior destination in effect in Seed Dash.

## Scope

The default local host serves one in-memory room. The optional `rooms` command serves independent private rooms. Each Seed Dash client sees the entire field. Private games supply a per-slot view for clients and bots. Neither built-in host enables [public matchmaking](matchmaking.md). A custom host can use the optional SDK. For [local live capture](capture.md), start the host with `SIMWREN_CAPTURE=1 npm start`. Close a client to save the completed roster. Use the same replay and inspection commands with that private trace.

## Further reading

- The [agent guide](agent-guide.md) covers rules, bots, player views and verification.
- The [Beacon Link pilot](https://github.com/danjdewhurst/simwren/blob/main/docs/pilot/README.md) includes the brief, implementation and independent checks. The [paired benchmark](https://github.com/danjdewhurst/simwren/blob/main/docs/benchmark/README.md) compares Simwren with plain TypeScript.
- The [test strategy](https://github.com/danjdewhurst/simwren/blob/main/docs/testing.md) covers automated checks and browser verification.
- [Prediction and smoothing](prediction.md) reports response and position error under network delay.
- [Reference projects](https://github.com/danjdewhurst/simwren/blob/main/docs/references.md) lists upstream designs, exact revisions and licences.
