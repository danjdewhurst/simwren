# Simwren architecture

Simwren runs the same game rules in a live multiplayer room and in a headless test. An agent should be able to reproduce a match from its inputs without a browser, network connection or real-time clock.

## Design rules

1. **Keep the simulation independent.** Given the same initial state and sequence of input frames, the rules must produce the same state at every tick. Keep clocks, sockets, files, browser APIs and unseeded randomness outside the rules.
2. **Share one TypeScript SDK.** Put reusable operations in functions that both agents and application developers can call. The [CLI](src/cli/cli.ts) handles arguments, output and exit codes. Keep game logic and replay comparisons in the SDK.
3. **Test each boundary.** Test rules with input frames, rooms with real WebSocket clients and CLI commands in separate processes. Use browser tests for controls, visual feedback and agreement between players.

## Repository map

Start at the caller. The CLI, Studio and example hosts use the SDK. The SDK calls game code through the [rules contract](src/game.ts), so the simulation never needs to import an application. For example, [Seed Dash](examples/seed-dash/serve.ts) supplies its game to the host, which passes the rules to a match. The match calls `step` without knowing what a bird is.

| Boundary | Responsibility and dependencies |
| --- | --- |
| Engine | [Game contracts and simulation](src/game.ts) define frames, command checks and player views. Each [game](examples/seed-dash/game.ts) owns its state transitions, scores and win conditions. |
| Public SDK | [Package exports](package.json) expose the rules at `simwren` and separate imports for the [server](src/server/index.ts), [browser connection](src/client/connection.ts), [testing](src/testing/index.ts) and [other modules](docs/sdk-api.md). The [project adapter](src/project.ts) combines rules and bots with hosts and replay. |
| Live hosts | The [single room](src/server.ts) and [private rooms](src/server/rooms.ts) own connections, seats and timing. Both use the [match](src/server/match.ts) for pending inputs, authoritative state, snapshots and capture. |
| CLI and development host | The [installed command](src/cli/bin.ts) and [checkout command](examples/cli.ts) share [argument handling](src/cli/cli.ts). [Project commands](src/cli/project.ts) use the [development host](src/dev.ts) to compile trusted projects. It manages reloads and [developer routes](src/devtools/server.ts) outside the rules. |
| Templates and examples | [Create](src/cli/create.ts) generates a standalone SDK consumer from [starter](templates/starter) or [arcade](templates/arcade) files. [Examples](examples) use repository sources directly and supply their own hosts, controls and bots. |
| Studio | The [editor](examples/studio/client.ts) and [Studio host](examples/studio/serve.ts) use the [level](src/level3d.ts) and [project](src/project3d.ts) models. The [MCP executable](examples/studio/mcp.ts) provides a separate entry point for agents. |
| Deployment | The [deployment CLI](deploy/cli.ts) uses the [Docker adapter](deploy/docker.ts). [Project staging](deploy/stage.ts) prepares the game files for the [image](docker/Dockerfile). The [runtime](deploy/runtime.ts) hosts the game independently of the development server. |
| Tests | [Socket tests](test/capture.test.ts) exercise live capture. [CLI tests](test/cli.test.ts) run commands in child processes. [Package tests](test/package.test.ts) use an installed archive and [consumer fixtures](test/consumer). See [coverage by change](docs/testing.md#choose-coverage-by-change). |

**Package or checkout?** In [package.json](package.json), `exports` defines supported imports, `bin` names executables and `files` selects distribution files. The package includes compiled SDK and CLI code, declarations, templates, selected guides, deployment support and the Studio MCP command with its runtime modules. Use a checkout for the Studio editor, example hosts, benchmarks and repository tests. A file in the archive is not automatically a public import. See [SDK installation](docs/reference.md#use-the-sdk) and [checkout setup](CONTRIBUTING.md#set-up-a-checkout).

## How a match runs today

The [Seed Dash](examples/seed-dash/serve.ts) and [Tide Call](examples/tide-call/serve.ts) hosts supply rules and explicit browser assets to the same [host helper](src/server/host.ts) and [room](src/server.ts). Both browsers use the [typed connection](src/client/connection.ts) for snapshots and commands. Seed Dash draws a canvas. Tide Call uses HTML buttons. Each example chooses its renderer and controls. The optional [browser UI module](src/client/ui.ts) shares Canvas helpers between Seed Dash and the responsive starter. It also binds native controls and displays a scoreboard from the local snapshot. It owns no network connection or game state. The engine accepts a public `Game<State, Input>` or a `PrivateGame<State, Input, View>`. Both implement the same [rules](src/game.ts). Code in `src/` stays independent of individual games.

<!-- guide: fragment -->
```text
Browser taps ──► WebSocket room ──► input frame ──► game.step ──► snapshot to each browser
Bot choices ──► headless test ───► input frame ──► game.step ──► state for assertions
Bot trace ────► replayTrace() ───► check tick 0 ─► game.step ──► check each state
```

A tick is one call to `game.step(state, inputs)`. A frame holds one command or `null` per player slot in slot order. The room controls when a tick occurs. The headless test advances as fast as it can.

1. **Receive.** The [Seed Dash client](examples/seed-dash/client.ts) sends a target tile through the [connection](src/client/connection.ts). The [single room](src/server.ts) assigns the slot from the socket and parses the JSON message on `/play`. The player cannot choose a slot in the command.
2. **Validate.** If the game defines `normalizeInput`, the [match queue](src/server/match.ts) checks the raw input with `game.accepts` before normalization. [`acceptsCommand`](src/game.ts) checks the resulting command for shape and applies the optional `legal` predicate against the slot and pre-step state. [Seed Dash](examples/seed-dash/game.ts) normalizes signed zero to tile 0.
3. **Advance.** On the next active tick, the match copies the pending slots into a frame, calls `game.step` and clears the queue. During play, with `[{"x":6,"y":4},null]`, the first bird targets tile (6, 4) and the second keeps its previous destination. The rules return fresh JSON-compatible state.
4. **Project.** The room sends a snapshot to each open player socket unless its output buffer exceeds 65,536 bytes. A slow client can miss a tick. [`playerView`](src/game.ts) returns the full field for Seed Dash or calls the game's `view(state, slot)` for a private game such as [Tide Call](examples/tide-call/game.ts). A join or departure resets this single room and clears pending commands. Tide Call deals a new hand on reset. [Independent private rooms](#independent-private-rooms) have a different roster lifecycle.
5. **Replay.** With [capture enabled](docs/capture.md), the match records the selected frame and full result during advance, before projection. The [replayer](src/testing/replay.ts) checks tick zero, validates each non-null command against the current replay state, calls the same `step` and compares every result. It needs neither socket timing nor browser snapshots. Keep the trace private because it can include information hidden from players.

A game can set `inputPolicy: "first"` to reserve each slot's first valid command until the next tick. A malformed or illegal command never reserves a slot. Further commands for that slot are ignored until the tick or a roster reset. Other slots stay independent. For a choice that must stay locked across ticks, store the choice in state and reject replacements in `legal` until the round ends. The default `"last"` suits movement and lets a player revise a destination. This policy only selects live input. Bots, simulation and replay already have one frame per tick. See the [room tests](test/private.test.ts).

A game can set `requireFullRoom: true` beside `slots` and `tickMs`. The room then ignores commands and skips simulation until every assigned slot has an open socket. It still sends snapshots so a waiting player can see the roster. In this mode, `connected` reports open sockets. A closing socket appears disconnected even before the room releases its slot. The default mode reports occupied slots until close. A roster change resets the state and clears pending commands as usual. The room adds no steps during a wait. A roster that never starts produces a zero-step capture. The flag has no effect on bots, simulation or replay. The default is false so a game can support solo practice. See the [private SDK consumer](test/consumer/game.ts) and [room regression](test/capture.test.ts).

The [bot match](examples/seed-dash/match.ts) keeps frames in memory. It calls `replayTrace()` to check the initial state and every step. It reports the first mismatch even if the final states agree. By default, rooms discard each frame after use. The [opt-in capture guide](docs/capture.md) explains how to keep private traces across roster changes.

## Levels and scenes

The optional [level module](src/level.ts) keeps tilemaps as frozen, versioned JSON data outside game state. State holds the level ID, the entities and a serial for new IDs. Spawned entities get the ID `levelId/spawnId`, so a replay reproduces the same IDs. A transition is an ordinary step: the rules validate the player's action, then call `enterLevel` with the entities that survive. The function builds the complete new world or throws, so a failed transition never leaves a partial state. The browser derives the displayed scene from each snapshot and keeps its own display state. See [Burrow Run](examples/burrow/game.ts).

## Studio

Studio stays in this repository as an SDK consumer. Keep dependencies pointed from Studio to `src/`. The generic engine must work without the editor or the Studio game.

- **Editor.** [The browser client](examples/studio/client.ts) connects the viewport and tools. The [editor session](examples/studio/editor-session.ts) owns the active workspace, draft recovery and local undo and redo. The [object inspector](examples/studio/object-inspector.ts) reads the current selection when an event fires. The [play session](examples/studio/play-session.ts) starts and stops local and hosted playtests.
- **Simulation.** [Studio game rules](examples/studio/game.ts) use the [simulation](examples/studio/simulation.ts) to advance the world. Keep DOM, file access and transport code outside the rules so the player, host and MCP can run the same game.
- **Host.** The [Studio server](examples/studio/serve.ts) serves the project and editor modules. The [shared host](examples/studio/shared-host.ts) validates collaborative edits and owns per-author history. Shared edits bypass the local undo stack. [Player exports](examples/studio/export.ts) exclude editor modules.
- **MCP.** The packaged [stdio command](examples/studio/mcp.ts) uses its own [project session](examples/studio/mcp-project.ts) for file access, preview and undo. It needs neither a browser nor a live editor. See the [MCP guide](docs/studio-mcp.md).

## Replay and CLI

Record the frame that enters `game.step`. Two taps can arrive from one player within a tick, and the room policy selects one valid tap. Recording the accepted frame makes replay independent of network timing.

The server and headless runner share a [recorder](src/testing/trace.ts). Each trace carries a format version, rules revision, initial state and ordered frames with their expected results. Start a new trace when the roster resets. Use the frame index to identify a step across round resets, since a game's own tick counter can restart.

| CLI command | SDK responsibility | Test |
| --- | --- | --- |
| `playtest` | Run bots within a tick budget and optionally save a trace | A stalled match stops with a diagnostic. |
| `replay` | Compare each resulting state with the recorded state | A temporary score error identifies the first affected tick, input, field and values. |
| `inspect` | Read the recorded input and state at a chosen tick | Inspection still works after the game rules change. |

With `--json`, the CLI writes results to stdout and diagnostics to stderr. Failures use documented nonzero exit codes. The optional [Studio MCP adapter](docs/studio-mcp.md) uses the project validator and Studio simulation in a local session with preview and undo.

## Developer tools

`simwren dev` owns one loopback listener and delegates each request to the current room. The [host](src/dev.ts) owns the listener, room sockets and room replacement. The [reload coordinator](src/devtools/reload.ts) owns the debounce timer and cancels pending work on shutdown. The [watcher](src/devtools/watch.ts) closes its directory handles and the [compiler wrapper](src/devtools/build.ts) stops its child process and removes signal handlers. The coordinator [watches the project](docs/dev.md#reload-after-an-edit) and runs the strict build after a saved change to a build input. If an input changes during the build or the import, it discards that build and builds again. After 5 discarded builds in a row it reports a failure instead. A successful build imports a fresh copy of the project with a new query on each project module URL. The host then replaces the room and closes the old sockets with code 1012. A failed build leaves the old room in place. The [developer routes](src/devtools/server.ts) send the build status and step times over a WebSocket to an overlay on the page and serve the [replay debugger](src/devtools/debugger.ts). The page stamp holds a boot id and the build generation, so a page from an older room reloads. [Pure display logic](src/devtools/model.ts) runs in Node tests and in the browser. The debugger reuses the trace format, the path format and the CLI's replay result. The room times `match.advance` only when the dev host marks its server, so the rules and the trace format stay unchanged. With `--bots`, the dev host marks the server in the same way with one bot per slot. The room then queues a command from the bot of each empty seat before a step. Private hosts, `rooms` and the deploy image have no developer routes. The deploy stage copies no file from `src/devtools/`.

## Player views and command legality

Use `PrivateGame<State, Input, View>` for hidden information. Its required `view(state, slot)` builds an allowlist of fields for one player. The [room](src/server.ts) projects the initial snapshot, each tick and every roster reset. The [bot runner](src/testing/runner.ts) passes the same projection to each bot. A projection can return `null` to reveal nothing. Public games omit the projection and keep their original snapshot format.

`accepts(value)` checks the command shape. The optional `legal(state, slot, input)` then checks ownership, turn and other game constraints. All slots use the same pre-step state. A null frame entry means no new command. The room also ignores raw or normalized `null`, even for games whose predicate accepts it. With the default `"last"` policy, use an explicit cancellation command to replace an earlier choice. With `"first"`, even a cancellation must wait until the next tick. In a live room, rejected messages leave earlier valid commands intact. A runner, simulation or replay stops before a rejected step. A turn number expires old commands within a match. A roster change clears queued commands but cannot retract packets still in transit. If a turn number can repeat after a reset, include a fresh match identifier in every choice and check it in `legal`. The host supplies that identifier outside deterministic game rules.

Game code is trusted. A projection must return only permitted JSON data and must not mutate the state. Bot callbacks must treat their views as read-only. This API controls the arguments sent to bots. It does not sandbox code in the same process. Assertions, completion checks, capture hooks and developer traces retain full state. Keep these off the player connection. See the [private game tests](test/private.test.ts) for exact payloads, slot ownership and reset behavior.

## Movement and collisions

The optional [physics module](src/physics.ts) moves axis-aligned boxes by one fixed tick inside `game.step`. Bodies live in game state as JSON data. Every value sits on a 1/1024 grid, so each sum is exact and the order of bodies cannot change a result. All bodies move along x, then along y, and stop at static solids. After each axis, bodies that overlap but did not overlap before the step separate in a fixed number of ordered passes over the bodies, so no new overlap remains. The module uses no clock or browser API, so a client can run the same step for prediction. See [movement and collisions](docs/physics.md) and the [Crate Drop fixture](test/fixtures/crate-drop/game.ts).

## Prediction and smoothing

The optional [predictor](src/predict.ts) runs in the browser after the transport. Both hosts add `tick` and `ack` to each snapshot. `ack` names the latest command from this connection that the room handled. The predictor keeps the commands that the room has not handled yet. It applies them to the player's view with a game-supplied step, ahead of the latest snapshot by the measured delay. Each snapshot replaces the base, so a rejected command disappears and the display converges on the room's state. Interpolation instead shows a tick slightly in the past. A new epoch, slot, roster or match clears all predictions. The room, scores, captures and replay never see a prediction. See [prediction and smoothing](docs/prediction.md) and the [Seed Dash measurement](examples/seed-dash/latency.ts).

## Independent private rooms

The [single room](src/server.ts) and the [private room host](src/server/rooms.ts) use the same [match](src/server/match.ts). It owns the current state, input queue, step count, projection and optional recorder. The transport decides when to reset, pause, resume or end a match. Neither the rules nor the replay format depends on network identity. See the [transport decision](docs/references.md#decision).

Each private host owns a map of rooms, a lookup for unused invites and a separate lookup for seat credentials. It checks admission before sending a projection. It assigns each socket one slot. By default a room advances only with a full roster. An [open co-op roster](docs/rooms.md#open-co-op-roster) advances with any connected player and expires seats individually. Any roster change clears pending commands and advances the epoch. Sequence numbers reject delayed duplicates within each connection. The game still checks the turn and the match identifier.

A disconnect starts a monotonic deadline. The host keeps committed state and a single trace until the player returns or the deadline ends the match. A resume issues a provisional replacement credential. The browser stores it and confirms receipt before the server retires the prior credential and resumes play. An interrupted exchange leaves the original deadline intact. Invite and reconnect deadlines run independently of the simulation. Heartbeats detect broken connections even while the clock is paused. A valid credential for a connected seat also starts one short liveness check of that connection. Ending a room cancels timers, removes its credentials and releases the capture. A game exception closes the affected room.

A game can opt in to [saved progress](docs/rooms.md#save-player-progress). The [save module](src/server/saves.ts) validates a versioned format and stores it through an adapter outside the simulation. A secret profile key selects a save. It stays separate from seat credentials. Each host shares one [profile registry](src/server/profiles.ts) across its rooms. It owns profile claims, restores progress before the first step and queues changed progress after each step. The room host controls admission, reconnect deadlines and match closure. It releases each claim when the seat ends and waits for final writes at shutdown. One seat holds a profile at a time, and writes for one profile never overlap. The local store keeps one folder per game and locks its directory to one host process.

A private SDK host can instead opt into [SQLite room recovery](src/server/recovery.ts). One exclusive database stores full matches before publication. A restart restores the last committed state and tick with paused seats and hashed credentials. The transport enforces the remaining reconnect time. The default host keeps rooms in memory. Player saves can use the local file store, SQLite or a host-supplied PostgreSQL client.

The [persistent host](src/server/persistent.ts) uses one SQLite file or a dedicated PostgreSQL session. Each transaction updates a checkpoint and every profile in its roster. The room serializes admission and socket events around that commit. The match prepares a step before the write and publishes it to capture and players after success. On restart the host validates the profile rows against the checkpoint and claims those seats before admission. No independent profile writer runs in this mode.

The [room protocol](src/room.ts) separates private admission from game snapshots. The [browser SDK](src/client/rooms.ts) handles one connection. The [lobby](src/client/lobby.ts) owns tab storage, retries and invitations. Only private hosts serve the lobby under the game's existing client import. See [private rooms](docs/rooms.md) for the CLI, wire contract and trust boundary.

## Self-hosted games

The checkout [deployment command](deploy/cli.ts) delegates container creation and health checks to a [local Docker adapter](deploy/docker.ts). The [example entry point](deploy/serve.ts) and [standalone entry point](deploy/project.ts) share the [runtime](deploy/runtime.ts). It supplies the request policy, room limit, health asset and event sink to the private host. A [startup check](deploy/probe.ts) uses a disposable loopback host to verify access, assets and admission for every slot before the runtime opens the service port. The installed command [stages](deploy/stage.ts) each public SDK entry in `package.json` `exports`, the image entry points, the lobby script and their relative imports, the game files and the declared assets outside the project. The game files are the page, the client and each emitted server module that `simwren.js` and `game.js` reach. A child process parses each module with `node:vm` to list its import statements without running it. The command checks these imports before it contacts Docker and stages the bytes that it checked. SDK staging fails if an entry is not a compiled `dist/src` or `dist/deploy` module, or a staged module imports a package other than `ws` or a Node built-in. It also fails if `import()`, `import.meta.resolve()` or `new URL(…, import.meta.url)` names an unstaged module or a package other than a public SDK entry. A `new URL()` with another base must name the file name of a staged module. The package test loads every entry from a copy of the staged files. Each target in the [Dockerfile](docker/Dockerfile) has its own label. It shares shutdown code with the local CLI. The Docker launcher binds to loopback and starts each candidate separately. The [operator command](deploy/control.ts) uses a Linux abstract socket in the container network namespace. It can pause new room creation and return aggregate counts. Existing invitations, seats and clocks stay live. The operator selects a verified instance and controls proxy routing. State remains process-local. See [updates and rollback](docs/deploy.md#update-or-roll-back).

The [verification command](src/cli/verify.ts) uses the same private control channel to reserve a two-seat room with a short renewable lease. The [verifier](deploy/verify.ts) checks the game route, displays a separate invitation through the CLI and reads per-seat flags. The host observes accepted moves at the step boundary and calls the game’s score predicate there. Both clients use ordinary join and resume requests. The control socket releases the invitation only after the selected host receives a per-run WebSocket ping through the player route. The report excludes identifiers, credentials, moves and private state. The CLI uses `qr` (MIT or Apache-2.0) to encode the game address locally. It has no runtime dependencies and adds no code to the browser or Docker image. A remote QR service would receive the private host address.

## Game assets

A standalone game declares images, sprite sheets, fonts and audio once in `assets.json`. The [asset list reader](src/server/assets.ts) checks names, types, paths and sizes before a host starts. It derives one route per name and a public list without file paths. `dev`, `rooms` and the deploy stage use the same reader, so local play and the container serve the same set. The [browser loader](src/client/assets.ts) fetches that list and loads, caches and releases assets by name. Files stay outside the rules, state and inputs. See the [asset example](examples/assets/README.md). The optional [audio player](src/client/audio.ts) plays those clips on a music and an effects channel. The browser derives the track from each snapshot. A blocked or failed clip never stops the game. See the [audio example](examples/audio/README.md).

The [browser UI entry point](src/client/ui.ts) exports the [scoreboard](src/client/ui/scoreboard.ts), [controls](src/client/ui/controls.ts), [movement](src/client/ui/movement.ts), [preferences and subtitles](src/client/ui/preferences.ts) and [Canvas helpers](src/client/ui/canvas.ts). The [checkout build](build.mjs) bundles these helpers into one ES module so custom hosts can still serve `simwren/ui` at a single URL. Run `npm run build` after source changes. TypeScript alone emits separate modules.

The Canvas helpers draw sprite sheet clips, layers and a 2D camera. Animation time and camera position are display state in the browser. The rules never see them, so a trace gives the same states with or without graphics. The browser draws the world through the camera and fixed overlays, such as edge markers, after it in canvas pixels. Scores stay in HTML text beside the canvas. See the [Burrow Run renderer](examples/burrow/render.ts).

## How the repository grows

Keep one package while the components share a release cycle. Create a directory with its first implementation. Extract shared helpers once a second game demonstrates the need.

Use the [repository map](#repository-map) to find the current owner before adding a module. Keep new game-specific behaviour in the game. For a new public import, update the [package manifest](package.json), [SDK reference](docs/reference.md) and [consumer tests](test/consumer) together.

Use the [roadmap](ROADMAP.md) for milestone order and acceptance tests. Run [`npm run check`](docs/testing.md#current-checks) to verify the current build, rules, WebSocket room and bot replay.
