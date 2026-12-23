# Changelog

Release Please prepares entries from commit messages. Dates refer to release preparation in UTC. See the [release guide](docs/release.md) for compatibility rules, publication and recovery.

## [0.3.0](https://github.com/danjdewhurst/simwren/compare/v0.2.1...v0.3.0) (2026-12-23)


### ⚠ BREAKING CHANGES

* `simwren check` and `simwren playtest` now exit 1 with code `mutation` if a rule, bot or project callback edits existing state, or if `accepts`, `legal` or `step` edits a command. Copy the data before you change it and return the copy. Use `normalizeInput` to adjust a live command. The `project.playtest()` result type also gains the `mutation` failure with `target` and `path`.

### Features

* capture private traces for stalled playtests and failed assertions ([28dba12](https://github.com/danjdewhurst/simwren/commit/28dba12beda86a4b7ae5be540a1452c649052f4d))
* draw repeatable random numbers with simwren/random ([37c134b](https://github.com/danjdewhurst/simwren/commit/37c134b7e2a3179a35b41f5925c3f08fca52229e))
* **examples:** defend a nest together in Thornwall ([d27388f](https://github.com/danjdewhurst/simwren/commit/d27388f93bd3085ea6b6915c6b49355e33cc1fc1))
* find rule defects with simwren fuzz ([9e96011](https://github.com/danjdewhurst/simwren/commit/9e960114fa5be1169662554876abd264a8d517d3))
* report rules that edit state or inputs in place ([fa4f5b4](https://github.com/danjdewhurst/simwren/commit/fa4f5b44df1b8447f3081d3e5e85c2a6e2bde9e6))
* retest match completion on recorded inputs ([2e6394f](https://github.com/danjdewhurst/simwren/commit/2e6394fe6d5ed236ae0ace4fc9415bd50ec247b5))
* retest project assertions on recorded inputs ([99034ac](https://github.com/danjdewhurst/simwren/commit/99034ac5607b8cb04b649a7cab2283b86930822b))


### Bug Fixes

* end CLI commands when a project import stalls or leaves handles open ([5ea1a41](https://github.com/danjdewhurst/simwren/commit/5ea1a41f12a49d6ed168ec48036ad25a54ad09e0))
* hold remote Studio edits only for uncommitted text ([e2e8abb](https://github.com/danjdewhurst/simwren/commit/e2e8abb6974171c1ed4409c66478c1b4a932e759))
* identify unsupported completion retests on older adapters ([f2f8a6a](https://github.com/danjdewhurst/simwren/commit/f2f8a6a99fc5b8e0ba9d0a76c7fdf935051db9c1))
* ignore a refused Escape when Back closes the room lobby ([2ec9767](https://github.com/danjdewhurst/simwren/commit/2ec9767f20e3ea887fbfc2400bc3d8c544a8a9c7))
* keep the room lobby open after repeated Escape ([ea82713](https://github.com/danjdewhurst/simwren/commit/ea82713c02061095d4684d35085d90a2a1809884))
* keep the stored Studio draft when Redo leaves its work ([534feef](https://github.com/danjdewhurst/simwren/commit/534feef5287a8962734da7448829965092c12cd9))
* let Android Back leave a page with an open room lobby ([89796d3](https://github.com/danjdewhurst/simwren/commit/89796d373fb86ef0212dcecb0cedd3f48011c681))
* let remote Studio edits arrive while a checkbox has focus ([7cda21c](https://github.com/danjdewhurst/simwren/commit/7cda21cf1a50b90ff5421e40a92696b697582a90))
* let slow project imports finish and report only stalled ones ([3451166](https://github.com/danjdewhurst/simwren/commit/3451166a22f2f049223d6fa45d4051107f5f351d))
* normalize signed zero in Terrain and Trail input ([a2777d3](https://github.com/danjdewhurst/simwren/commit/a2777d3a620140d0f236115632a97fb996859d0f))
* place the dev overlay correctly after characters that change length in lower case ([d4aa116](https://github.com/danjdewhurst/simwren/commit/d4aa116dd4315401e24ab6ebe93f5591e9a4fcb9))
* resume Studio autosave after Undo returns to a stored draft ([ca1656f](https://github.com/danjdewhurst/simwren/commit/ca1656f0d7d3277e9a600f7d2a002119c0eb8b56))
* retry a profile save that fails while its seat ends ([e782e7d](https://github.com/danjdewhurst/simwren/commit/e782e7d93251e89ee996406cd5211a43aa1fef32))
* stop a climbing body before it enters a raised hinge ([e91df8c](https://github.com/danjdewhurst/simwren/commit/e91df8c824bdd9a115edd3fe4ba27ca96f2ba09a))


### Performance Improvements

* skip hinge lift checks for bodies outside the swing ([84608b0](https://github.com/danjdewhurst/simwren/commit/84608b0ac007d80237c90228e5ad7d9c0e6a1c62))

## [0.2.1](https://github.com/danjdewhurst/simwren/compare/v0.2.0...v0.2.1) (2026-12-20)


### Features

* **examples:** play Castle Crash against a bot or a second player with four projectiles, destructible towers and slow-motion replay in the checkout ([#310](https://github.com/danjdewhurst/simwren/issues/310)) ([a11fbfc](https://github.com/danjdewhurst/simwren/commit/a11fbfc27f4c2f30a61bcb69cfd10e78193993b7))
* **ui:** replay recent player views with createReplay and bindReplay in Seed Dash and Lantern Yard ([#306](https://github.com/danjdewhurst/simwren/issues/306)) ([087e53a](https://github.com/danjdewhurst/simwren/commit/087e53a8f8e30918b198255dd326fe5ff788766d))

## [0.2.0] - 2026-12-20

This release expands the SDK from 13 to 36 entry points and retains all 0.1.0 import paths. It includes the [candidate features](#020-rc1---2026-12-18), including four solo templates, inventory, RPG rules, public lobbies and the Studio MCP command. The changes below followed the candidate.

### Added

- **Breaking wire change for opt-in rooms.** Upgrade both peers before you enable `rosterV1` snapshots. Private hosts can opt into [late co-op joins and seat replacement](docs/rooms.md#open-co-op-roster) ([#288](https://github.com/danjdewhurst/simwren/issues/288)).

- Route groups to the nearest reachable goal with `distanceFields` from `simwren/level`. ([#283](https://github.com/danjdewhurst/simwren/issues/283)).

- [Persistent room hosts](docs/rooms.md#save-players-and-matches-together) can commit player progress, seat ownership and match state in a single SQLite or PostgreSQL transaction.

- Both hosts support [snapshot cadence](docs/rooms.md#snapshot-cadence) and bounded catch-up ([#286](https://github.com/danjdewhurst/simwren/issues/286)).

- **Breaking wire change for opt-in rooms.** Upgrade the host and client together for version 1. Private hosts can send [partial entity snapshots](docs/rooms.md#partial-entity-snapshots) to paired clients ([#289](https://github.com/danjdewhurst/simwren/issues/289)).

- Combat games can [rewind hitscan targets](docs/sdk-rules.md#optional-hitscan-rewind) by up to 250 ms ([#285](https://github.com/danjdewhurst/simwren/issues/285)).

- Find nearby points with `spatial` from `simwren/physics`. ([#284](https://github.com/danjdewhurst/simwren/issues/284)).

- Sweep circles and trace tile rays with `slide` and `firstHit` from `simwren/physics`. ([#290](https://github.com/danjdewhurst/simwren/issues/290)).

- Private SDK hosts can [recover full matches](docs/rooms.md#recover-private-matches) from SQLite after a restart. Player saves now support SQLite and a caller-supplied PostgreSQL client.

- Project and select tiles and check occlusion with `isometric` from `simwren/ui`. ([#291](https://github.com/danjdewhurst/simwren/issues/291)).

- Measure [crowd simulation and trace capture costs](https://github.com/danjdewhurst/simwren/blob/main/examples/crowd/README.md) with one or four players ([#293](https://github.com/danjdewhurst/simwren/issues/293)).

- The host example demonstrates [controlled local match transfer](docs/host.md#controlled-local-handoff) ([#292](https://github.com/danjdewhurst/simwren/issues/292)).

- Games can select one replay command from [ordered input batches](docs/rooms.md#ordered-input-batches) ([#287](https://github.com/danjdewhurst/simwren/issues/287)).

### Changed

- The [example index](docs/examples.md) now lists player counts and separates solo games, multiplayer games, tutorials, demos and benchmarks ([#238](https://github.com/danjdewhurst/simwren/issues/238)).

- The README now separates the game author walkthrough from engine setup, CI and release tasks ([#235](https://github.com/danjdewhurst/simwren/issues/235)).

- The [SDK reference](docs/reference.md) now links to nine packaged guides by task. Existing section anchors remain available ([#234](https://github.com/danjdewhurst/simwren/issues/234)).

### Fixed

- Room hosts now limit concurrent profile loads to 16, including storage operations that outlive the connection or timeout. Extra loads receive 4013 ([#268](https://github.com/danjdewhurst/simwren/issues/268)).
- A failed profile transfer now preserves the original seat if the destination fills, creation pauses or a write fails temporarily during the read. A replacement can reuse its old room’s capacity ([#267](https://github.com/danjdewhurst/simwren/issues/267)).
- A room’s `closed` handler can call `rooms.stop()` without an early or duplicate save store close. The host waits for final writes or their deadline ([#266](https://github.com/danjdewhurst/simwren/issues/266)).
- Seed Dash playtests now report the first replay mismatch even if the final scores agree ([#230](https://github.com/danjdewhurst/simwren/issues/230)).
- The SDK and Studio MCP guides now distinguish the 0.2.0 npm package from a local archive ([#229](https://github.com/danjdewhurst/simwren/issues/229)).
- Single-room hosts now contain game callback failures and close the affected room with code 1011 ([#228](https://github.com/danjdewhurst/simwren/issues/228)).
- Replay now checks an explicit `null` initial state at tick 0 for ordinary and restored traces ([#227](https://github.com/danjdewhurst/simwren/issues/227)).

### Upgrade

- From 0.1.0 or the candidate, run `npm install --save-exact simwren@0.2.0`. Rebuild the host and client, restart the host and reload clients. Replay a known trace before you change rules. Trace format 1 remains supported.
- For the default initial state, omit the fourth argument to `replayTrace` or pass `undefined`. An explicit `null` now requires a null state at tick 0 ([#227](https://github.com/danjdewhurst/simwren/issues/227)).
- Upgrade both peers before you enable single-room chat, `rosterV1` or partial entity snapshots. These optional protocols require support at both ends. Keep them off for older peers.
- From 0.1.0, stop old writers before the local save lock transition. Back up saves before you [upgrade a player save](docs/release.md#upgrade-a-player-save). Older hosts reject v2 saves. Keep the originals for rollback.

## [0.2.0-rc.1] - 2026-12-18

This candidate targets standalone trials [#208](https://github.com/danjdewhurst/simwren/issues/208). Check npm for availability before installation. The [SDK inventory](docs/release.md#sdk-inventory) covers 36 entry points, up from 13 in 0.1.0. All previous paths remain. Runtime dependencies and supported Node versions are unchanged. The new `simwren-studio-mcp` command ships alongside `simwren`.

The Studio editor, desktop and mobile packagers, marketplace, sample games, benchmarks and browser test tools still require a checkout. See [examples by task](docs/examples.md).

### Added

- The [SDK inventory](docs/release.md#sdk-inventory) lists public names, stability and retirement rules ([#213](https://github.com/danjdewhurst/simwren/issues/213)).
- The [example index](docs/examples.md) lists tasks, package requirements and launch commands. CI checks guide code and links ([#216](https://github.com/danjdewhurst/simwren/issues/216)).
- [Studio shared sessions](https://github.com/danjdewhurst/simwren/blob/main/examples/studio/README.md#share-an-editing-session) add editor and viewer roles, presence, conflict resolution and per-author undo ([#145](https://github.com/danjdewhurst/simwren/issues/145)).
- The [plugin SDK](docs/plugins.md) adds versioned opt-in hooks for Studio inspectors and game rules, with Model usage and Mirror Dash examples ([#146](https://github.com/danjdewhurst/simwren/issues/146)).
- [Optional room chat](https://github.com/danjdewhurst/simwren/blob/main/docs/chat.md) adds push-to-talk, text and server moderation for room, team and nearby channels ([#135](https://github.com/danjdewhurst/simwren/issues/135)).
- [Studio platform packages](https://github.com/danjdewhurst/simwren/blob/main/docs/platform.md) add a Linux launcher and an Android offline player with USB multiplayer ([#149](https://github.com/danjdewhurst/simwren/issues/149)).
- [Public matchmaking](docs/matchmaking.md) adds opt-in lobbies, whole-party queues and expiring offers ([#132](https://github.com/danjdewhurst/simwren/issues/132)).
- The optional [spectator host](docs/spectators.md) adds delayed live cameras, replay seeks and highlight exports ([#136](https://github.com/danjdewhurst/simwren/issues/136)).
- [Studio Git history](https://github.com/danjdewhurst/simwren/tree/main/examples/studio#compare-and-merge-git-revisions) adds stable placement IDs, offline visual comparisons and validated three-way merges ([#150](https://github.com/danjdewhurst/simwren/issues/150)).
- The [asset marketplace](https://github.com/danjdewhurst/simwren/blob/main/examples/marketplace/README.md) adds a curated local library with verified packs, version selection and script previews ([#148](https://github.com/danjdewhurst/simwren/issues/148)).
- The [Studio MCP server](https://github.com/danjdewhurst/simwren/blob/main/docs/studio-mcp.md#preview-a-natural-language-edit) previews local English requests to place models, move groups and set mechanic channels. Authors can accept, reject or undo edits ([#139](https://github.com/danjdewhurst/simwren/issues/139)).
- The optional [host SDK](https://github.com/danjdewhurst/simwren/blob/main/docs/host.md) allocates and drains private match servers with bounded capacity and a local load test ([#133](https://github.com/danjdewhurst/simwren/issues/133)).
- [Studio](https://github.com/danjdewhurst/simwren/blob/main/examples/studio/README.md#generate-a-model-locally) can preview, optimise and import an original vase locally ([#142](https://github.com/danjdewhurst/simwren/issues/142)).
- [Player preferences](https://github.com/danjdewhurst/simwren/blob/main/docs/reference.md#browser-ui) add control remaps, subtitles and visual options to the [Last Light audio example](https://github.com/danjdewhurst/simwren/tree/main/examples/audio) ([#152](https://github.com/danjdewhurst/simwren/issues/152)).
- The [material editor](https://github.com/danjdewhurst/simwren/tree/main/examples/materials) previews reusable surface graphs on WebGL 2 and WebGPU ([#119](https://github.com/danjdewhurst/simwren/issues/119)).
- [Studio workflow benchmarks](https://github.com/danjdewhurst/simwren/blob/main/docs/benchmark/studio.md) compare cold and warm author tasks and score submitted projects ([#144](https://github.com/danjdewhurst/simwren/issues/144)).
- [Studio](https://github.com/danjdewhurst/simwren/blob/main/examples/studio/README.md#import-animated-models) and exported games support speed blends, facial morphs, hand targets and recoverable ragdolls on skinned glTF models ([#118](https://github.com/danjdewhurst/simwren/issues/118)).
- The optional [Studio profiler](https://github.com/danjdewhurst/simwren/blob/main/docs/studio-profiler.md) correlates frame, simulation, physics, graphics, memory and network activity in Studio and exported development games ([#147](https://github.com/danjdewhurst/simwren/issues/147)).
- [Solo game templates](docs/reference.md#solo-game-templates) add a CLI picker, four playable games and single-file offline exports ([#151](https://github.com/danjdewhurst/simwren/issues/151)).

- [Terrain Trail](https://github.com/danjdewhurst/simwren/blob/main/examples/trail/README.md) streams nearby terrain and textures within a per-player budget and restores both walkers after reconnect ([#117](https://github.com/danjdewhurst/simwren/issues/117)).
- [Shared worlds](docs/rooms.md#persist-a-shared-world) add optional local checkpoints, recovery and rollback to `simwren/server` ([#131](https://github.com/danjdewhurst/simwren/issues/131)).
- [Beam Yard](docs/reference.md#try-beam-yard) and `simwren/construction` add snap previews, host checks and partial collapse for modular structures ([#129](https://github.com/danjdewhurst/simwren/issues/129)).
- [Terrain Studio](docs/reference.md#try-terrain-studio) adds seeded tiled landscapes, sculpt and cover brushes, map files and a walk test ([#116](https://github.com/danjdewhurst/simwren/issues/116)).

- [Fair-play diagnostics](docs/fair-play.md) add optional server checks and bounded private evidence for human review ([#134](https://github.com/danjdewhurst/simwren/issues/134)).
- [Studio quests](docs/reference.md#studio-quests) add shared and individual story paths, rule prerequisites and one-time rewards ([#126](https://github.com/danjdewhurst/simwren/issues/126)).
- [Vehicle controllers](docs/vehicles.md) add optional car, boat and aircraft physics and host seat checks through `simwren/vehicles` ([#121](https://github.com/danjdewhurst/simwren/issues/121)).

- [Player interest](docs/reference.md#player-interest) filters private snapshots by region, distance and explicit relevance with `projectInterest` ([#130](https://github.com/danjdewhurst/simwren/issues/130)).
- [Seeded layouts](docs/layout.md) add connected rooms, settlement plots, landmarks and treasure encounters to Studio and `simwren/layout` ([#127](https://github.com/danjdewhurst/simwren/issues/127)).
- [Combat](docs/reference.md#combat) adds optional host rules for melee, hitscan and projectile weapons through `simwren/combat` ([#123](https://github.com/danjdewhurst/simwren/issues/123)).
- [Character progression](docs/rpg.md) adds optional `simwren/rpg` rules for attributes, abilities, skill choices and host rewards ([#124](https://github.com/danjdewhurst/simwren/issues/124)).

- [Inventory rules](docs/reference.md#inventory) add private bags, resource collection, transfers, equipment and crafting through `simwren/inventory` ([#125](https://github.com/danjdewhurst/simwren/issues/125)).
- Studio adds player menus, HUDs, dialogue and private inventory choices to Playtest and exported games ([#114](https://github.com/danjdewhurst/simwren/issues/114)). Update the editor and host together. Older editors drop panels on save.

- [Shared environments](docs/reference.md#environment) add an optional Studio calendar, seeded weather, regional wind and tick events through `simwren/environment` ([#122](https://github.com/danjdewhurst/simwren/issues/122)). Update the editor and host together. Older editors discard `environment` on save.
- The optional `simwren/camera3d` module adds follow, fixed and orbit rigs and skippable camera timelines. Try the Wildwood tour ([#120](https://github.com/danjdewhurst/simwren/issues/120)).

- Studio adds hinged gates, suspended platforms and breakable bodies ([#111](https://github.com/danjdewhurst/simwren/issues/111)). Update the editor and host together. Older editors discard the optional joint and break fields or reject prefabs with those fields.
- Studio saves sun direction, shadow quality, fog, particles and reduced effects per level ([#112](https://github.com/danjdewhurst/simwren/issues/112)). Older editors discard these optional settings on save.
- Studio supports NPC patrols, chase and idle behaviour with a route preview ([#113](https://github.com/danjdewhurst/simwren/issues/113)). Update the editor and host together. Older editors discard the optional `npc` field.
- Studio adds NPC behaviour trees, perception, faction attitudes, relationships and playtest diagnostics ([#128](https://github.com/danjdewhurst/simwren/issues/128)). Update the host and editor together. Older versions reject tree mode and can discard inactive trees.

- Studio exports now include a local Docker host with private invites, independent matches and seat recovery ([#107](https://github.com/danjdewhurst/simwren/issues/107)).

- Studio links levels through team exits and shared checkpoints in Playtest, hosted matches and exported games ([#105](https://github.com/danjdewhurst/simwren/issues/105)). Update the editor and host together to retain exits.
- Studio adds an optional [local MCP server](docs/studio-mcp.md) for project inspection, solo playtests and opt-in edits with preview and undo ([#137](https://github.com/danjdewhurst/simwren/issues/137)).

- Studio adds named group prefabs with per-object overrides, independent puzzle channels and project-wide template edits ([#104](https://github.com/danjdewhurst/simwren/issues/104)). Update the host and editor together to preserve links.
- Studio adds **Check routes**, cell highlights and a headless route report for cooperative puzzles and softlocks ([#141](https://github.com/danjdewhurst/simwren/issues/141)). Update the Studio host and client together for the new route module.

- Studio dynamic bodies can slide, roll and stack with optional mass, friction and initial impulses ([#110](https://github.com/danjdewhurst/simwren/issues/110)). Existing levels retain direct pushes. Use a matching editor and host to preserve the new fields.
- Studio adds a visual level rule editor and a local Playtest inspector for live variables and recent rule matches ([#109](https://github.com/danjdewhurst/simwren/issues/109)). Update the Studio host and client together for the editor module.

- Studio adds **Export game** and `npm run export:studio -- project.json game.tar` for a standalone local player and authoritative server ([#106](https://github.com/danjdewhurst/simwren/issues/106)). Update the Studio client and host together for the runtime archive and shared controls.

- Studio saves local project drafts, detects conflicts between tabs and offers recovery or discard after reload ([#103](https://github.com/danjdewhurst/simwren/issues/103)). Update the Studio client and host together for `/drafts.js`.
- `simwren/testing` adds seeded, bounded level exploration with replayable solo and cooperative defect reports ([#138](https://github.com/danjdewhurst/simwren/issues/138)).
- Studio levels support typed variables, contact events, channel overrides and custom win or loss rules ([#108](https://github.com/danjdewhurst/simwren/issues/108)). See [custom rules](docs/reference.md#custom-studio-rules). Update the host and client together before opening these files.
- Studio can save multiple levels in a project with a shared library and start level. The new `simwren/project3d` entry point reads projects and standalone levels ([#102](https://github.com/danjdewhurst/simwren/issues/102)). Update Studio client and host together for `/project.json`.
- `simwren/testing` adds [replay fix reviews](https://github.com/danjdewhurst/simwren/blob/main/docs/regression.md) with a minimal private fixture and a shareable verification report ([#143](https://github.com/danjdewhurst/simwren/issues/143)).
- The optional Node module `simwren/balance` compares seeded two-player matches across rule variants and saves replay samples ([#140](https://github.com/danjdewhurst/simwren/issues/140)). See the [balance guide](docs/balance.md).
- Studio adds animated glTF models, group transforms, channel logic and dynamic bodies ([#100](https://github.com/danjdewhurst/simwren/issues/100)). Update the Studio host and client together for the new state fields. The SDK accepts older levels. Older editors may discard new object settings.
- [Studio](https://github.com/danjdewhurst/simwren/blob/main/examples/studio/README.md) adds a visual editor, solo playtest and two-player host. The optional `simwren/level3d` module imports OBJ models, validates self-contained JSON levels and builds collision worlds ([#98](https://github.com/danjdewhurst/simwren/issues/98)).
- [Echo Valley](https://github.com/danjdewhurst/simwren/blob/main/examples/echo-valley/README.md) adds a two-player rescue game. Its optional SDK modules cover heightmaps and scene entry (`simwren/world3d`), push blocks, lifts and triggers (`simwren/dynamics3d`), and directional sound (`simwren/spatial3d`) ([#96](https://github.com/danjdewhurst/simwren/issues/96)).
- The SDK adds optional `predictionDelayMs`. Wildwood predicts local movement and smooths remote movement. Run `npm run --silent latency:wildwood` for a comparison with snapshots ([#94](https://github.com/danjdewhurst/simwren/issues/94)).
- Optional character movement, skeletal animation and follow cameras in `simwren/character`, `simwren/model3d` and `simwren/follow3d`. [Wildwood](https://github.com/danjdewhurst/simwren/blob/main/examples/wildwood/README.md) demonstrates all three ([#92](https://github.com/danjdewhurst/simwren/issues/92)).
- [Lantern Yard](https://github.com/danjdewhurst/simwren/blob/main/examples/lantern-yard/README.md), a two-player 3D physics sandbox with checkout CLI playtests and replay ([#90](https://github.com/danjdewhurst/simwren/issues/90)).
- [Burrowbound](https://github.com/danjdewhurst/simwren/blob/main/examples/burrowbound/README.md), a cooperative dungeon example with two browser clients, bots and replay tests ([#86](https://github.com/danjdewhurst/simwren/issues/86)).

### Fixed

- Only one [local save store](docs/rooms.md) can take over a lock after a host exits, even if several stores start at once. Stop all hosts and disable automatic restarts before upgrades or rollbacks. All contenders must use the new protocol ([#181](https://github.com/danjdewhurst/simwren/issues/181)).

### Upgrade

- Pin the candidate with `npm install --save-exact simwren@0.2.0-rc.1` after publication. Rebuild client and host together, restart the host and reload clients. Replay a reference trace before you change rules. Trace format 1 remains supported.
- **Breaking wire addition.** Optional single-room chat adds a roster revision and binary packets. Enable it only after both ends use this SDK. Existing games default to chat off. Private invite rooms keep their existing protocol.
- Stop all old writers before the local save lock transition. Keep the original files for rollback.

- **Breaking format addition.** Hosts read v1 and v2 player saves. New saves still use v1. Update all hosts and [back up each save](docs/release.md#upgrade-a-player-save) before the optional `upgradeSave` call. Older hosts reject v2 ([#214](https://github.com/danjdewhurst/simwren/issues/214)).

## [0.1.0] - 2026-12-16

The first public release. Install it with `npm install simwren` or start a game with `npx simwren create my-game`. Node.js 24 and 26 are supported.

### Added

- **Game contract.** `simwren` defines public and private games, command checks, player views and `simulate`. `simwren/project` defines a local project with bots, a tick budget and a report.
- **Rooms and hosts.** `simwren/server` attaches an authoritative WebSocket room to an HTTP server, creates a host with an explicit file list and runs independent private rooms with invitations, seat recovery and limits. `simwren/client` and `simwren/rooms` connect browser clients.
- **Traces.** `simwren/testing` runs bot matches, records a version 1 trace, validates it, replays every tick and reports the first difference.
- **CLI.** The `simwren` command has `create`, `check`, `dev`, `playtest`, `replay`, `inspect`, `rooms`, `screenshot`, `deploy`, `host` and `verify`. Each command accepts `--json` for one JSON result on stdout.
- **Starter.** `simwren create` writes the Last Light starter with a minimal or a responsive layout.
- **Assets** ([#63](https://github.com/danjdewhurst/simwren/issues/63)). Declare images, sprite sheets, fonts and audio in `assets.json`. `simwren/assets` loads them by name in local and deployed games.
- **2D graphics** ([#64](https://github.com/danjdewhurst/simwren/issues/64)). `simwren/ui` draws animated sprites in layers with a 2D camera.
- **Input** ([#65](https://github.com/danjdewhurst/simwren/issues/65)). `simwren/ui` maps keyboard, mouse, touch and gamepad input to the same game actions.
- **Physics** ([#66](https://github.com/danjdewhurst/simwren/issues/66)). `simwren/physics` moves boxes under gravity and resolves collisions with identical results in live play and replay.
- **Levels** ([#67](https://github.com/danjdewhurst/simwren/issues/67)). `simwren/level` validates tilemaps, creates entities with stable IDs and changes scenes inside game rules.
- **Audio** ([#68](https://github.com/danjdewhurst/simwren/issues/68)). `simwren/audio` plays music and sound effects with separate volumes and mute.
- **Prediction** ([#69](https://github.com/danjdewhurst/simwren/issues/69)). `simwren/predict` interpolates snapshots and predicts local movement. Room snapshots carry an input acknowledgement. The room stays authoritative.
- **Saves** ([#70](https://github.com/danjdewhurst/simwren/issues/70)). Hosts save player profiles and game progress in version 1 save files across sessions and restarts.
- **Developer tools** ([#71](https://github.com/danjdewhurst/simwren/issues/71)). `simwren dev` rebuilds and reloads the game after each saved edit, serves a visual replay debugger and shows a simulation and frame timing overlay. Use `--no-watch` to turn off live reload and `--no-overlay` to hide the overlay.
- **Distribution** ([#72](https://github.com/danjdewhurst/simwren/issues/72)). Install the SDK and the CLI from npm. `simwren create` writes a starter that depends on the published version range. The [release guide](docs/release.md) gives the version policy and the compatibility rules for traces and saves. The [security policy](SECURITY.md) describes private vulnerability reports.
- **Self-hosting** (alpha, no 0.x compatibility promise). `simwren deploy` builds a private Docker image of a generated game. `simwren host` pauses room creation. `simwren verify` checks a live match with two players.

### Upgrade

- Projects that `simwren create` wrote from a checkout before this release depend on a local `file:` path. Replace that dependency with `npm install simwren@^0.1.0`. Existing version 1 traces and saves stay valid.

[0.1.0]: https://github.com/danjdewhurst/simwren/releases/tag/v0.1.0
