# Simwren reference

[Simwren](../README.md) uses the same TypeScript rules for local bot matches, replay and live play. Use a [supported Node.js version](release.md#supported-nodejs-versions) and npm.

[Start with Last Light](sdk-projects.md#create-a-standalone-game) · [Find an example by task](examples.md) · [Look up an import](sdk-api.md) · [Check CLI commands](sdk-cli.md#local-cli)

## Use the SDK

<!-- x-release-please-start-version -->

Use an ESM project. Install [Simwren 0.4.2](https://www.npmjs.com/package/simwren) for Last Light, all [SDK entry points](sdk-api.md) and the Studio MCP command.

<!-- guide: install -->
```sh
npm install --save-exact simwren@0.4.2
```
<!-- x-release-please-end -->

See the [release guide](release.md) for upgrades and trace compatibility. Use the [checkout](https://github.com/danjdewhurst/simwren) for examples, tests and artwork.

Use TypeScript with `module: "NodeNext"` for the declarations. Set `rewriteRelativeImportExtensions: true` when compiling relative `.ts` imports as in the [host example](sdk-api.md#attach-a-host). Import only documented entry points. The package blocks deep imports such as `simwren/dist/src/game.js`.

To test unreleased SDK changes, build an archive in a clean directory. First, [set up a checkout](https://github.com/danjdewhurst/simwren/blob/main/CONTRIBUTING.md#set-up-a-checkout). Then run `npm run check` and `npm pack`. In a separate ESM project, run `npm install /absolute/path/to/ARCHIVE`. Replace the path with the checkout directory and the filename that `npm pack` prints. Rebuild and reinstall after SDK changes.

## Browser versions

The browser modules need import maps and recent array methods. These are in Chrome and Edge 110, Safari and iOS 16.4, Firefox 115 and later versions. A game can need more, for example WebGL 2. The automated checks run only in a current Chromium, so test older browsers yourself.

## Guides by task

| Guide | Task |
| --- | --- |
| [Standalone games](sdk-projects.md) | Create Last Light or a solo game, configure a project and run its rules. |
| [Playtests and replay](sdk-cli.md) | Run bots, explore levels and diagnose a replay from the command line. |
| [SDK entry points and hosts](sdk-api.md) | Choose an import, attach a host and control what each player sees. |
| [Game rules and worlds](sdk-rules.md) | Build inventories, resolve attacks, advance time and change levels. |
| [Controls and Canvas](sdk-ui.md) | Bind inputs, show scores, apply player preferences and draw sprites. |
| [Assets and audio](sdk-media.md) | Load images, fonts and sounds, then manage playback and cleanup. |
| [3D movement and cameras](sdk-3d.md) | Move characters, resolve terrain collisions and control a camera. |
| [Studio project format](sdk-studio.md) | Validate exported levels, quests, panels and custom rules. |
| [Checkout examples and source map](sdk-demos.md) | Run the example games and locate the code behind them. |

For related contracts, see [physics](physics.md), [prediction](prediction.md), [RPG progression](rpg.md), [vehicles](vehicles.md), [balance](balance.md), [Studio layouts](layout.md) and [plugins](plugins.md).

For project setup, see the [agent guide](agent-guide.md), [local development](dev.md), [trace capture](capture.md) and [deployment](deploy.md).

For multiplayer operations, see [rooms](rooms.md), [chat](chat.md), [matchmaking](matchmaking.md), [spectators](spectators.md), [fair play](fair-play.md) and [host allocation](host.md).

## Standalone games
### [Create a standalone game](sdk-projects.md#create-a-standalone-game)
### [Solo game templates](sdk-projects.md#solo-game-templates)
### [Run a trusted game project](sdk-projects.md#run-a-trusted-game-project)
### [Publish from a project](sdk-projects.md#publish-from-a-project)
### [Sweep many seeds](sdk-projects.md#sweep-many-seeds)
### [Fuzz the rules](sdk-projects.md#fuzz-the-rules)

## Playtests and replay
### [Explore a level](sdk-cli.md#explore-a-level)
### [Agent workflow](sdk-cli.md#agent-workflow)
### [Local CLI](sdk-cli.md#local-cli)

## SDK entry points and hosts
### [Attach a host](sdk-api.md#attach-a-host)
### [Player interest](sdk-api.md#player-interest)
### [Private rooms](sdk-api.md#private-rooms)
### [Self-host a game](sdk-api.md#self-host-a-game)
### [Tile routes](sdk-api.md#tile-routes)

## Game rules and worlds
### [Inventory](sdk-rules.md#inventory)
### [Combat](sdk-rules.md#combat)
### [Environment](sdk-rules.md#environment)
### [Repeatable randomness](sdk-rules.md#repeatable-randomness)
### [Angles and directions](sdk-rules.md#angles-and-directions)
### [Command shapes](sdk-rules.md#command-shapes)
### [Levels and scenes](sdk-rules.md#levels-and-scenes)

## Controls and Canvas
### [Browser UI](sdk-ui.md#browser-ui)
### [Movement](sdk-ui.md#movement)
### [Camera look](sdk-ui.md#camera-look)
### [Tile boards](sdk-ui.md#tile-boards)
### [Canvas size](sdk-ui.md#canvas-size)
### [Isometric boards](sdk-ui.md#isometric-boards)
### [Instant replay](sdk-ui.md#instant-replay)

## Assets and audio
### [Game assets](sdk-media.md#game-assets)
### [Music and sound effects](sdk-media.md#music-and-sound-effects)

## 3D movement and cameras
### [Optional 3D modules](sdk-3d.md#optional-3d-modules)
### [Character movement](sdk-3d.md#character-movement)
### [Terrain and scene entry](sdk-3d.md#terrain-and-scene-entry)
### [Blocks, platforms and triggers](sdk-3d.md#blocks-platforms-and-triggers)
### [Directional sound](sdk-3d.md#directional-sound)
### [Models and cameras](sdk-3d.md#models-and-cameras)
### [Local camera direction](sdk-3d.md#local-camera-direction)

## Studio project format
### [Studio projects](sdk-studio.md#studio-projects)
### [Studio levels](sdk-studio.md#studio-levels)
### [Studio NPCs](sdk-studio.md#studio-npcs)
### [Studio quests](sdk-studio.md#studio-quests)
### [Studio player panels](sdk-studio.md#studio-player-panels)
### [Custom Studio rules](sdk-studio.md#custom-studio-rules)

## Checkout examples and source map
### [Try Seed Dash](sdk-demos.md#try-seed-dash)
### [Try Tide Call](sdk-demos.md#try-tide-call)
### [Try Beam Yard](sdk-demos.md#try-beam-yard)
### [Construction rules](sdk-demos.md#construction-rules)
### [Try Lantern Yard](sdk-demos.md#try-lantern-yard)
### [Try Wildwood](sdk-demos.md#try-wildwood)
### [Try Echo Valley](sdk-demos.md#try-echo-valley)
### [Try Terrain Studio](sdk-demos.md#try-terrain-studio)
### [Try Studio](sdk-demos.md#try-studio)
### [Try Burrow Run](sdk-demos.md#try-burrow-run)
### [Structure](sdk-demos.md#structure)
### [Scope](sdk-demos.md#scope)
### [Further reading](sdk-demos.md#further-reading)
