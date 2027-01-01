# SDK entry points and hosts

[Reference](reference.md) · [Install the SDK](reference.md#use-the-sdk) · [Examples by task](examples.md)

[Attach a host](#attach-a-host) · [Player interest](#player-interest) · [Private rooms](#private-rooms) · [Self-host a game](#self-host-a-game) · [Tile routes](#tile-routes)

| Entry point | Use |
| --- | --- |
| `simwren` | Define a `Game` or `PrivateGame`, check commands, project player views and call `simulate`. |
| `simwren/level` | Route groups to the nearest reachable goal with `distanceFields` from `simwren/level`. Find one route with your own movement rules with [`findRoute`](sdk-rules.md#find-a-route). Validate tilemaps, create entities with stable IDs and change levels inside game rules. Track the displayed scene in the browser. |
| `simwren/project` | Define a local project with `defineProject(game, settings)`. |
| `simwren/testing` | Run bots, record and validate a versioned trace, replay it, inspect a tick and find when a value changed with `traceTimeline`. Keep this data private. |
| `simwren/balance` | Compare [seeded two-player batches](balance.md) in Node workers and replay sample matches. |
| `simwren/rpg` | [Deprecated](release.md#deprecated-modules). Define [character progression](rpg.md), abilities and skill trees for host rules. |
| `simwren/matchmaking` | [Deprecated](release.md#deprecated-modules). Browse [public lobbies](matchmaking.md) and match whole parties by region and skill. |
| `simwren/fair-play` | [Deprecated](release.md#deprecated-modules). Review [private server diagnostics](fair-play.md) for movement, command rates and action timing. |
| `simwren/spectators` | [Deprecated](release.md#deprecated-modules). Host [read-only cameras, replay and highlights](spectators.md) on a separate WebSocket endpoint. |
| `simwren/server` | Attach a room to an HTTP server or create a host with an explicit public asset list. Serve declared game assets with `assetFiles()`. |
| `simwren/client` | Connect to the current origin’s `/play` endpoint from a browser and send typed commands. |
| `simwren/rooms` | Build a custom [private lobby](rooms.md#custom-clients) with creation, invitations and seat recovery. |
| `simwren/ui` | Project and select tiles and check occlusion with `isometric` from `simwren/ui`. Select square tiles by pointer, touch and keyboard with `bindTiles`. Read held movement from keys, buttons and a gamepad stick with `bindMovement`. Turn and zoom a 3D camera by drag, pinch, wheel, keys and a gamepad stick with `bindLook`. Follow the size and pixel ratio of a canvas with `observeCanvas`. Display scores, bind buttons to mouse, touch, keyboard and gamepad input, and draw a canvas with animated sprites, layers and a 2D camera. Each helper works independently. |
| `simwren/assets` | Load declared images, sprite sheets, fonts and audio by name in the browser, and release them. |
| `simwren/construction` | [Preview, build, remove and restore modular parts](sdk-demos.md#try-beam-yard). |
| `simwren/physics` | Sweep circles and trace tile rays with `slide` and `firstHit` from `simwren/physics`. Find nearby points with `spatial` from `simwren/physics`. Move boxes under gravity and resolve collisions with exact, order-free results inside game rules. See [movement and collisions](physics.md). Turn angles into directions with [`sin`, `cos` and `atan2`](sdk-rules.md#angles-and-directions), which replay on every computer. |
| `simwren/random` | Draw numbers, pick items and shuffle lists with [repeatable results](sdk-rules.md#repeatable-randomness) inside game rules. |
| `simwren/input` | Declare [the shape of a command](sdk-rules.md#command-shapes) once for its type, check and normal form. |
| `simwren/character` | Move a character across static terrain in fixed 40 ms ticks. See [optional 3D modules](sdk-3d.md#optional-3d-modules). |
| `simwren/project3d` | Read and validate [multi-level Studio projects](sdk-studio.md#studio-projects) with one asset library. |
| `simwren/combat` | [Deprecated](release.md#deprecated-modules). Resolve [melee, hitscan and projectile attacks](sdk-rules.md#combat) on the host. |
| `simwren/plugins` | Enable [versioned Studio inspectors and game rules](plugins.md) with an explicit host grant. |
| `simwren/host` | [Deprecated](release.md#deprecated-modules). Allocate and drain [private match servers](host.md) with a fixed capacity. |
| `simwren/inventory` | [Deprecated](release.md#deprecated-modules). Manage [private bags, equipment and recipes](sdk-rules.md#inventory) with shared resources. |
| `simwren/voice` | Use [push-to-talk and text chat](chat.md) with an opt-in single-room host. |
| `simwren/vehicles` | Simulate [cars, boats and aircraft](vehicles.md) with host seat and exit checks. |
| `simwren/environment` | Restore a [calendar phase and gameplay events](sdk-rules.md#environment) at any tick. |
| `simwren/level3d` | Import OBJ geometry, validate [Studio levels](sdk-studio.md#studio-levels) and compile a collision world. |
| `simwren/layout` | Generate [seeded Studio layouts](layout.md) with connected rooms, settlement plots and treasure. |
| `simwren/world3d` | Validate a heightmap, spawn players and walk across terrain and boxes. |
| `simwren/dynamics3d` | Push a block on a track, carry lift riders and test triggers. |
| `simwren/spatial3d` | Compute stereo pan and gain from a sound source and a listener. |
| `simwren/model3d` | Load glTF or GLB models and blend skeletal clips with Three.js. |
| `simwren/camera3d` | Direct local follow, fixed and orbit views and play cutscenes with Three.js. |
| `simwren/follow3d` | Orbit, zoom and avoid camera obstructions with Three.js. |
| `simwren/audio` | Play declared music and sound effects in the browser with separate volumes, mute and cleanup. Play short tones without files, with one button that turns sound on and off. |
| `simwren/predict` | Smooth real-time movement in the browser with interpolation and local prediction. The room stays authoritative. See [prediction and smoothing](prediction.md). |

## Attach a host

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

Use a trusted game and a private project directory. The host reads the files once, relative to the working directory. It serves only the URL keys. If no key matches the whole URL, it ignores the query string, so a shared link with added parameters still works. The caller chooses the bind address and must close connected clients and the server on shutdown. Bundle browser imports or supply an import map for bare package names. The client entry has no Node imports. See the [standalone consumer test](https://github.com/danjdewhurst/simwren/blob/main/test/consumer/main.ts) for bot, replay and private view examples.

The host sends text, JSON, SVG and WebAssembly files over 1 KiB with gzip to a client that accepts it. It compresses off the main thread on the first request and keeps the copy in memory. Other files keep their original bytes.

## Player interest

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

## Private rooms

Use `./node_modules/.bin/simwren rooms --port 0 --json` in a generated game. In this checkout, build first, then use `npm run --silent simwren -- rooms --game seed-dash --port 0 --json` or select `tide-call`. The CLI supplies the invitation screen, retains the current state on a disconnect and stops all rooms on exit. The ordinary `dev` command keeps one room that resets on roster changes.

Use `createRoomHost(game, files, options)` or `attachRooms(server, game, options)` from `simwren/server`. Use [createPersistentRoomHost](rooms.md#save-players-and-matches-together) to commit a match and its player saves in one SQLite or PostgreSQL transaction. See [what to keep](rooms.md#choose-what-to-keep) to select a storage mode. The same entry exports `roomClientFiles()` for existing `connect` clients and the stores `createLocalSaveStore(directory, options)`, `createSqliteSaveStore(path)` and `await createPostgresSaveStore(client)` for [saved player progress](rooms.md#save-player-progress). See the [room guide](rooms.md) for options, limits, lifecycle, wire messages and a complete host example.

## Self-host a game

Use `./node_modules/.bin/simwren deploy --port 0 --json` in a trusted generated project to start a separate local Docker container. The [deployment guide](deploy.md) lists supported files, limits, verification and rollback. In the checkout, use `npm run --silent simwren -- deploy --game tide-call --json` or select `seed-dash`. The CLI reports a healthy instance and its local image ID. It never replaces an existing instance.

Use [`simwren verify CONTAINER --json`](deploy.md#verify-a-game-on-two-devices) for a guided two-player test on that deployment. Supply the full container ID. Use a private HTTPS origin for separate devices or rehearse on the same host. The command returns one report after both players join, move, score and reconnect.

Use `simwren host CONTAINER --json` with the full container ID to see room counts. Add `--action drain` to pause new rooms or `--action open` to accept new ones again. Invitations and seat recovery still work. Check [the update procedure](deploy.md#update-or-roll-back) before a traffic change.

## Tile routes

Call `distanceFields(width, height)` from `simwren/level` once per grid. For example, `const fields = distanceFields(3, 1)` and `const read = fields([2], i => i === 0)` give `read(1)` a distance of 1 and next cell 2. Each request scans all cells and reuses the last lookup for identical effective goals and obstacles. Older lookups retain their results.

Use positive integer dimensions with at most 1,048,576 cells and zero-based row-major goal indices. Invalid dimensions or goals throw `RangeError`. Search starts at unblocked goals in row-major order and expands north, west, east, south. [Thornwall](https://github.com/danjdewhurst/simwren/blob/main/examples/thornwall/game.ts) uses it to move beetles and refuse a tile that closes the last way. Distance counts cardinal steps. Blocked, unreachable and out-of-range cells return -1 for both fields. Goals return distance 0 and next -1.

To route one actor, or to test the step between two cells, use [`findRoute`](sdk-rules.md#find-a-route).
