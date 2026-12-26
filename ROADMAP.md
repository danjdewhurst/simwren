# Simwren roadmap

Simwren targets web browsers on desktop and mobile. Players join through a link without installing an app.

Simwren helps an agent build a browser game from a brief, test it with bots, diagnose a defect from a replay and host a private match. The next priority is to make that workflow easier to follow and verify.

## What authors can use

| Source | Available capabilities |
| --- | --- |
| **npm 0.1.0** | Create Last Light, run bots, replay and inspect matches, and host private rooms with reconnects. This first public release has 13 package entry points. |
| **Simwren 0.2.0** | The release retains those paths and expands the [SDK inventory](docs/release.md#sdk-inventory) to 36 entry points. It adds solo templates, inventory, RPG rules and [public lobbies and matchmaking](docs/matchmaking.md) on a host you operate. The optional [Studio MCP server](docs/studio-mcp.md) lets an agent inspect a local project, preview edits and playtest a route. |
| **Repository checkout** | Run the [Studio editor](examples/studio/README.md), [browser exports](examples/studio/PLAY.md), example games and benchmark drivers. |

See the [installation guide](docs/reference.md#use-the-sdk) for exact versions and local archives. The [changelog](CHANGELOG.md) lists changes by version. See the [release guide](docs/release.md#release-notes) for how commits become release notes.

## Current priorities

The [maintenance plan](https://github.com/danjdewhurst/simwren/issues/226) covered the author guides, CI smoke test, save tests and module boundaries. Keep the [package inventory](test/package-inventory.ts) and [two-consumer rule](CONTRIBUTING.md#shared-sdk-proposals) in place as the SDK evolves.

[`simwren fuzz`](docs/sdk-projects.md#fuzz-the-rules) checks rules against inputs that the bots never send. [`simwren/random`](docs/sdk-rules.md#repeatable-randomness) replaces a private generator in the latency report. [Thornwall](examples/thornwall/README.md) uses both, with tile routes, in a cooperative tower defence.

The [local 0.2.0 archive check](docs/trials/compatibility.md#020-release-check) passed both starter layouts and all three standalone games. The results below describe the original registry trials.

## Standalone candidate trials

Three projects used the exact npm candidate outside the engine checkout. Each passed its own acceptance checks.

- [Emberstead](docs/trials/emberstead.md) upgraded from 0.1.0, verified a shared camp checkpoint and replayed all 18 turns. Both players kept their seats across a disconnect.
- [Switchback Race](docs/trials/race.md) reproduced both live results with two clients. Across 200 races with swapped assignments, each slot won 100 times.
- [Rye & Hearth](docs/trials/bakery.md) restored a bakery queue mid-job. Follow-up tests covered malformed saves and unavailable or full browser storage.

## Open goals

| Goal | Evidence still needed |
| --- | --- |
| Faster game creation | The [paired studies](#measure-the-benefit) have yet to show a 50% reduction in median time at the required pass rate. Further author studies remain on hold. The standalone trials did not compare author time against plain TypeScript. |
| Private publishing [#429](https://github.com/danjdewhurst/simwren/issues/429) | Register a target and check a prepared host. The [two-game trial](docs/trials/two-games.md) kept both sockets open during route changes. A forced proxy reload disconnected both. |

## Milestone history

The sections below preserve the original goals, acceptance criteria and results. Earlier study reports record the decisions at the time of each trial.

## Original starting point

[Seed Dash](examples/seed-dash) runs in one authoritative WebSocket room. Its two bots finish in 51 ticks with a 5–1 score. The [playtest](examples/seed-dash/playtest.ts) checks tick 0 and each step on replay. It discards the input history on exit. Every client sees the full state, and each roster change resets the match.

## CLI first

The Simwren CLI is the primary interface for agents, developers and CI. Keep the operations in a shared TypeScript SDK so the CLI handles argument parsing, output and exit codes. The CLI works without an MCP server.

Each command must support `--help` and non-interactive use. With `--json`, write machine-readable results to stdout and diagnostics to stderr. Document stable exit codes and include a concrete next step in each error.

Use the [local CLI](docs/sdk-cli.md#local-cli) for playtest, replay and inspection. For local project creation, checks, browser play and screenshots, see the [agent guide](docs/agent-guide.md).

## Build order

| Order | Milestone | What it unlocks |
| --- | --- | --- |
| 1 · Complete | Reproduce a defect with the CLI | An agent can locate the first wrong tick without a browser. |
| 2 · Complete | Build a second game | A different genre tests which parts of the engine are reusable. |
| 3 · Speed target open | Create games from a brief | A fresh agent can use the public API and CLI without help. |
| 4 · Local implementation | Run independent matches | Friends can join a private room and resume after a disconnect. |
| 5 · Local alpha | Ship a self-hosted alpha | An agent can deploy, verify and roll back a playable game. |

### 1. Reproduce a defect with the CLI

The [milestone 1 issues](https://github.com/danjdewhurst/simwren/milestone/1) delivered a [bounded runner](src/testing/runner.ts), a [versioned recorder](src/testing/trace.ts), [per-tick replay](src/testing/replay.ts) and [local room capture](docs/capture.md). The original npm playtest still emits a one-line summary.

Record the baseline before a rule edit. Replay the same file after the edit. Inspect the first affected tick, such as tick 12.

<!-- guide: checkout -->
```sh
npm run --silent simwren -- playtest --record match.json --json
npm run --silent simwren -- replay match.json --json
npm run --silent simwren -- inspect match.json --tick 12 --json
```

**Evidence** from `npm run check` on Node 24 and 26

- The [CLI regression](test/cli.test.ts) replays the [unmodified fixture](test/fixtures/seed-dash.json) in 51 steps. A test-only rule awards an extra point at tick 12 and removes it at tick 13. Both runs end with the same full state. Replay reports `$.birds[0].score`, expected 1 and actual 2, at tick 12. A separate process reads the recorded frame and state at that tick.
- The [offline regression](test/capture.test.ts) sends one move from each of two WebSocket clients and compares five live states. It closes the sockets and host before a fresh CLI process replays the saved trace.

### 2. Prove the API with a different game

The [milestone 2 issues](https://github.com/danjdewhurst/simwren/milestone/2) deliver [Tide Call](examples/tide-call), a two-player simultaneous card game. Each player chooses a card in secret. The server reveals the choices together and awards the round. This tests private information, discrete turns and repeatable shuffles alongside Seed Dash's continuous movement.

- Give each player a restricted view of state. Keep full state and traces on the server. Check whether an action is legal for that player and turn.
- Add seeded randomness and turn resolution. Give bots the same view and legal actions as human players.
- Extract the browser connection, input and drawing helpers both games need. Leave genre rules in their examples.

**Pass when** both games use the same server and the same CLI commands for playtests, replay and inspection. A network test must show that neither client receives the other hand or an unrevealed choice. Repeated or late actions cannot score twice.

**Evidence** from the [network tests](test/hosts.test.ts), [CLI tests](test/cli.test.ts), [Tide Call replay tests](test/cli-tide.test.ts) and [browser checks](docs/testing.md#tide-call-browser-check)

- Both hosts use the same room. The two clients receive different hands. They can commit in the same tick or wait for each other. A roster change replaces the deal.
- Both games share the browser connection and CLI. Their controls and drawing code remain separate because only Seed Dash uses a canvas.
- A recorded Tide Call match with seed `port` replays in five ticks. The score reaches 2–2 before slot 0 wins. Inspection needs no game code.

### 3. Measure how fast an agent can build a game

Package the TypeScript SDK and a minimal starter. Extend the CLI with `simwren create`, `simwren dev`, `simwren check` and `simwren screenshot`. Include a short agent guide and a two-browser smoke test. Allow custom renderers.

**Pass when** a fresh agent can build a third game from a held-out brief without edits to the engine or help from a human. Require a bot match, a repeatable replay and a playable two-client browser session. Track the separate speed target below.

The [Beacon Link pilot](docs/pilot/README.md) passed with a fresh agent and a private package. It demonstrated creation, playtest, replay, inspection, capture and a cooperative match in two independent Chromium contexts. This single pilot does not establish a speed benefit. Keep the comparison below separate.

#### Measure the benefit

- Prepare three unseen briefs with fixed acceptance tests. Cover real-time play, private turns and cooperation. Keep the solutions out of the starter.
- For each brief, compare Simwren with plain TypeScript, Canvas and WebSockets. Use the same model, tools, assets, time limit and fresh context. Run each pair three times.
- Record passes out of nine, elapsed time to the first passing two-client build, token cost, human interventions and defects. Report failures and timeouts separately. Check controls and clarity with human players.
- **Proposed target** — Pass at least eight of nine attempts, match or exceed the baseline pass count and halve median time on paired successes. If too few pairs pass to compare, report the result as inconclusive. When the study resumes, address the most frequent source of delay before the next trial.

The [paired benchmark](docs/benchmark/README.md) recorded 36 builds in two series. In the first, Simwren passed 8/9 and plain TypeScript passed 9/9. A direct command scored in a solo room despite disabled controls. After the room gained options to wait for both players and lock a command for a tick, both arms passed 9/9. The repeat median was 192.69 seconds with the SDK and 210.51 seconds without it. The target was 105.26 seconds. These small trials do not isolate the effect of either option.

The [author time study](docs/benchmark/effort/README.md) found that interface work took the most time in all nine SDK builds. Both arms passed 9/9. The SDK median of 148.12 seconds exceeded the target of 88.40 seconds.

The [layout benchmark](docs/benchmark/layout/README.md) tested the [optional responsive starter](docs/sdk-projects.md#create-a-standalone-game) against minimal HTML and plain TypeScript. All 27 builds passed. The minimal starter was faster in seven of nine comparisons with the responsive starter. The medians were 157.17 seconds for minimal, 187.49 for responsive and 201.57 for plain TypeScript. Neither starter met the 100.78 second target.

The [prompt comparison](docs/benchmark/reuse/README.md) used the same responsive starter for all 18 builds. All passed. Explicit reuse instructions reduced median interface time from 103.14 to 87.53 seconds. Median total time rose from 164.62 to 169.39 seconds. This trial had no plain TypeScript baseline. Keep the minimal default. Further trials are on hold. Human feedback on controls and clarity remains open.

The [browser UI helpers](docs/sdk-ui.md#browser-ui) share controls, a scoreboard and Canvas operations. The responsive starter uses all three. Their effect on author time remains unknown. The earlier layout trials predate these helpers.

### 4. Support private rooms and reconnection

The [transport review](docs/references.md#decision) favours the existing WebSocket adapter for now. A live Colyseus comparison remains open. The single room and private host share one match implementation and trace format.

Add room creation, invite codes, server-owned player identity, expiring reconnect credentials and cleanup for empty rooms. Test latency, interrupted connections and stale commands. Record room and tick identifiers for diagnosis.

**Pass when** two simultaneous matches stay isolated. A player can disconnect and reclaim the correct slot without a reset. An expired credential fails, and closing one room leaves the other playable.

**Evidence** from the [room tests](test/rooms.test.ts), [client tests](test/room-client.test.ts) and [browser suite](test/room-browser.ts)

- The [private host](docs/rooms.md) runs both examples and generated games. Two matches keep separate state and clocks. A lost seat pauses only its own match. Stale commands and retired credentials fail.
- A returning Tide Call player recovers the same hand and choice. One trace spans the pause and replays from the initial deal. The other player sees the choice only after the reveal.
- An expired seat or an explicit end closes that match without a replacement. A second game continues. A host restart loses all matches.
- A player can copy a room ID and tick. The [capture check](test/capture.test.ts) uses these values to find the exact Seed Dash state before and after a reconnect.

### 5. Ship a self-hosted alpha

Package the browser assets and server in a container. Provide `simwren deploy`, configuration examples, health checks, bounded resource use, logs and rollback instructions. Start with trusted game code and invite-only sessions. Document what happens to active matches on restart.

**Pass when** a fresh host can serve either example from the same deployment recipe. Two devices join by invite, finish a round and recover from a dropped connection. A failed update can roll back to a verified build.

**Local evidence** from the [container check](test/deploy.ts) and [host tests](test/deploy.test.ts)

The [checkout deploy command](docs/deploy.md) builds one restricted image for both examples. The installed command packages a generated game into its own image. The Docker test plays Last Light to completion from a fresh project. An occupied port or a failure to initialize a new game leaves the first game playable. Operators can pause new rooms while existing guests and returning players join. A fresh host from the saved image accepts new matches and rejects old credentials.

The [guided verification command](docs/deploy.md#verify-a-game-on-two-devices) checks the deployed route and records joins, legal moves, points and seat recovery in one temporary room. The [Docker exercise](test/verify-deploy.ts) covers two browser contexts on one machine.

In the [private deployment trial](docs/trials/private-deployment.md) for [#215](https://github.com/danjdewhurst/simwren/issues/215), a Mac and an iPhone played Tide Call through Caddy on a separate VM. The phone recovered its seat at the same tick. The player confirmed that the hand and score survived and a round finished. A failed candidate left the original match connected. A fresh match worked after restoring the verified image. The physical devices used a normal room. The guided check verified the route only.

## Engine roadmap

These ten issues trace the development of the reusable engine through the first public npm release. Each issue records the original scope and acceptance criteria.

F1–F6 cover the 2D toolkit. Sprites and audio share the asset loader. Browser tools remain optional so authors can supply their own renderer and run the same rules in headless tests.

| ID | Feature | What game authors can do | Issue |
| --- | --- | --- | --- |
| F1 | Asset management | Declare images, sprite sheets, fonts and audio once. Load the same assets in local and deployed games. | [#63](https://github.com/danjdewhurst/simwren/issues/63) |
| F2 | 2D graphics | Animate sprites, draw layers and move a camera independently of the scoreboard. | [#64](https://github.com/danjdewhurst/simwren/issues/64) |
| F3 | Input system | Map keyboard, mouse, touch and gamepad input to the same game actions. | [#65](https://github.com/danjdewhurst/simwren/issues/65) |
| F4 | Physics | Simulate movement, gravity and collisions with identical results in live play and replay. | [#66](https://github.com/danjdewhurst/simwren/issues/66) |
| F5 | World tools | Build levels from tilemaps, place entities and control which state survives scene transitions. | [#67](https://github.com/danjdewhurst/simwren/issues/67) |
| F6 | Audio | Play music and sound effects with separate volume controls and mute support. | [#68](https://github.com/danjdewhurst/simwren/issues/68) |
| F7 | Network performance | Measure latency in a real-time game. Test snapshot interpolation and local prediction against the same baseline. Keep the server authoritative. | [#69](https://github.com/danjdewhurst/simwren/issues/69) |
| F8 | Persistence | Save player profiles and game progress across sessions and host restarts. | [#70](https://github.com/danjdewhurst/simwren/issues/70) |
| F9 | Developer tools | Reload local edits, inspect replay ticks in a visual debugger and measure simulation and browser frame times. | [#71](https://github.com/danjdewhurst/simwren/issues/71) |
| F10 | Distribution | Install the versioned SDK and CLI from npm and create games without a Simwren checkout. Released in 0.1.0. | [#72](https://github.com/danjdewhurst/simwren/issues/72) |

## Optional 3D support

[Lantern Yard](examples/lantern-yard/README.md) is the first playable milestone. It exercises Three.js cameras and lights, Rapier rigid bodies, character movement, shared physics and deterministic replay.

[Wildwood](examples/wildwood/README.md) adds optional SDK modules for character movement, skeletal animation and a third-person camera ([#92](https://github.com/danjdewhurst/simwren/issues/92)). The browser supplies Three.js. Neither the core SDK nor the character controller needs a 3D library.

Wildwood now predicts local movement and interpolates the other player. The [latency benchmark](examples/wildwood/README.md#latency) compares both response and corrections against snapshots ([#94](https://github.com/danjdewhurst/simwren/issues/94)).

[Echo Valley](examples/echo-valley/README.md) demonstrates heightmaps, slope limits and directional sound ([#96](https://github.com/danjdewhurst/simwren/issues/96)). Players push a crate onto a plate, pass through a gate and ride a lift to find a bird in each of two scenes.

[Studio](examples/studio/README.md) adds a visual level editor and OBJ import ([#98](https://github.com/danjdewhurst/simwren/issues/98)). The editor and host validate the same terrain, colliders and player starts. A single JSON export supplies the models and level for a two-player match.

Studio also supports glTF and GLB models with materials and skeletal animation, group transforms, channel-based puzzles and dynamic boxes and balls ([#100](https://github.com/danjdewhurst/simwren/issues/100)). The host and local playtest run the same fixed-step rules.

Studio projects share one asset library across up to 16 levels ([#102](https://github.com/danjdewhurst/simwren/issues/102)). Playtest the active tab or host the start level.

## What comes later

Use benchmark and playtest reports to decide whether to extend the engine further.

| Evidence | Candidate work |
| --- | --- |
| Snapshot size limits responsiveness after F7 | Evaluate smaller snapshots |
| Public lobbies need identities that persist across host restarts | Evaluate account support beyond the in-memory matchmaker |
| Playtests show a repeated need for live event subscriptions or persistent debug sessions | Evaluate live SDK tools beyond the local Studio project operations |

The [MIT licence](LICENSE) covers Simwren. Managed hosting and public game submissions remain separate decisions.
