# Find an example by task

Use Find in your browser or editor. All examples need Node.js 24 or 26 and npm.

## Play a standalone game

Start in an empty directory. Last Light needs only the published package (first available in **simwren 0.1.0**). The [starter source](../templates/starter/game.ts) defines the rules. Two bots play a complete match before you open a browser.

<!-- guide: create -->
```sh
npx simwren create last-light
cd last-light
npm install
npm run --silent playtest -- --record match.json
./node_modules/.bin/simwren replay match.json --json
npm run dev
```

Expect a win for player 0 after seven ticks. Open the root page on the reported port in two tabs. Take one or two lights per turn. Stop the server with Ctrl+C. Keep the trace private and use a fresh filename for another run.

## Use the SDK without a checkout

**Package** means the [exact 0.2.0-rc.1 candidate or a matching checkout archive](reference.md#use-the-sdk). Stable 0.1.0 supports Last Light but lacks inventory, RPG and Studio MCP.

In a fresh folder run `npm init -y`, `npm pkg set type=module` and the install command from that guide. For an archive, use the filename from `npm pack`. For a TypeScript example, copy the linked block into `example.ts` and run `node example.ts`. Some blocks define functions or compute values without console output. For a new game, [pin the registry candidate inside the game or keep the local archive link](sdk-projects.md#create-a-standalone-game). For CLI tasks, use the local command `./node_modules/.bin/simwren` in place of `npx simwren`.

| Task and source | Version | Launch or input |
| --- | --- | --- |
| [Create a game and check the rules](agent-guide.md) | Package | Change the bots in Last Light, then run the proof commands. |
| [Inspect the first turn](sdk-projects.md#create-a-standalone-game) | Package | Run the full Last Light block in a new directory. |
| [Serve a private room](rooms.md#play-locally) | Package | Run the standalone command in Last Light. |
| [Check the client and reload edits](dev.md) | Package | Run the first block in Last Light. |
| [Move a crate under gravity](physics.md) | Package | Append `console.log(game.step(game.initial(), [{ push: 1 }]))`. |
| [Collect and restore items](sdk-rules.md#inventory) | Package | Print `restored`. |
| [Filter objects per player](sdk-api.md#player-interest) | Package | Call `view` with your items, players and slot. |
| [Unlock a skill](rpg.md) or [queue a party](matchmaking.md) | Package | Run either block to print the result. |
| [Move on a ramp](sdk-3d.md#character-movement), [enter terrain](sdk-3d.md#terrain-and-scene-entry) or [drive](vehicles.md) | Package | Print `next`. |
| [Define weapons](sdk-rules.md#combat) or [advance the calendar](sdk-rules.md#environment) | Package | Print `game.initial()` or `sky`. |
| [Load a level](sdk-studio.md#studio-levels) or [generate a layout](layout.md) | Package | Supply a Studio level as `level.json` or call `expedition` with its assets. |
| [Review movement](fair-play.md), [allocate matches](host.md) or [enable a plugin](plugins.md) | Package | Print `evidence`, supply a worker to `coordinator` or call `enableCount()`. |
| [Connect an MCP client](studio-mcp.md) | Package | Pass a local Studio export to the command. |

## Checkout-only examples

Use the repository revision that contains this guide. First, [set up a checkout](https://github.com/danjdewhurst/simwren/blob/main/CONTRIBUTING.md#set-up-a-checkout). For a browser game open the host in two tabs. The links below lead to source or to recipes with extra files.

| Task | Checkout source | Start at the root |
| --- | --- | --- |
| Upgrade and recover a player save | [Tally](release.md#upgrade-a-player-save) | Run the two blocks in order in one shell. |
| Share a persistent garden | [Shared world](rooms.md#persist-a-shared-world) | `node examples/shared-world/run.ts .simwren/garden ana bo` |
| Capture a match | [Seed Dash capture](capture.md) | `SIMWREN_CAPTURE=1 npm start` |
| Use room chat | [Chat demo](chat.md) | `npm run start:chat` |
| Build a Linux game | [Studio desktop](https://github.com/danjdewhurst/simwren/blob/main/docs/platform.md) | Run the first block with GNU tar. |
| Predict movement or play cards | [Seed Dash](sdk-demos.md#try-seed-dash), [Tide Call](https://github.com/danjdewhurst/simwren/blob/main/examples/tide-call/README.md) | `npm start` or `npm run start:tide-call` |
| Switch levels or solve a dungeon | [Burrow Run](sdk-demos.md#try-burrow-run), [Burrowbound](https://github.com/danjdewhurst/simwren/blob/main/examples/burrowbound/README.md) | `npm run start:burrow` or `npm run start:burrowbound` |
| Build a structure or throw balls | [Beam Yard](sdk-demos.md#try-beam-yard), [Lantern Yard](https://github.com/danjdewhurst/simwren/blob/main/examples/lantern-yard/README.md) | `npm run start:construction` or `npm run start:yard` |
| Orbit a camera or hear directional sound | [Wildwood](https://github.com/danjdewhurst/simwren/blob/main/examples/wildwood/README.md), [Echo Valley](https://github.com/danjdewhurst/simwren/blob/main/examples/echo-valley/README.md) | `npm run start:wildwood` or `npm run start:valley` |
| Create a level or export a game | [Studio](https://github.com/danjdewhurst/simwren/blob/main/examples/studio/README.md) | `npm run start:studio` |
| Edit a landscape or walk a trail | [Terrain](https://github.com/danjdewhurst/simwren/blob/main/examples/terrain/README.md), [Trail](https://github.com/danjdewhurst/simwren/blob/main/examples/trail/README.md) | `npm run start:terrain` or `npm run start:trail` |
| Add sprites or music | [Assets](https://github.com/danjdewhurst/simwren/blob/main/examples/assets/README.md), [Audio](https://github.com/danjdewhurst/simwren/blob/main/examples/audio/README.md) | Run the first block to generate media and start a game. |
| Edit a material or import a pack | [Materials](https://github.com/danjdewhurst/simwren/blob/main/examples/materials/README.md), [Marketplace](https://github.com/danjdewhurst/simwren/blob/main/examples/marketplace/README.md) | Run `node dist/examples/materials/serve.js` or follow the local Python server instructions. |
| Export a solo game | [Platformer, RPG, shooter and survival](sdk-projects.md#solo-game-templates) | Run the template block with the chosen genre. |
| Compare strategies or replay a defect | [Race](balance.md), [replay review](https://github.com/danjdewhurst/simwren/blob/main/docs/regression.md) | `npm run --silent balance -- 1` or `npm run --silent regression` |

See the [guide checks](https://github.com/danjdewhurst/simwren/blob/main/docs/testing.md#guide-examples) for the full block inventory and the limits of automated tests.
