# Find an example by task

Use Find in your browser or editor. Use Node.js 24 or 26 and npm. For the asset and audio generators, host load test, spectator demo and Seed Dash latency benchmark, use Node.js 24.2 or later in the 24 series, or Node.js 26. Those commands rely on `import.meta.main`.

## Play a standalone game

**Last Light is a complete game for two players.** Start in an empty directory. Last Light needs only the published package (first available in **simwren 0.1.0**). The [starter source](../templates/starter/game.ts) defines the rules. Two bots play a complete match before you open a browser.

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

### Play a solo template

**One player, one tab.** Choose a complete game from the [solo templates](sdk-projects.md#solo-game-templates). Use the [0.2.0 SDK](reference.md#use-the-sdk) or a [built checkout](#checkout-only-examples). Simwren 0.1.0 lacks these templates.

From a project with Simwren 0.2.0 installed, run `./node_modules/.bin/simwren create ../my-game --template platformer`. Choose `platformer` to jump gaps, `rpg` to defeat guardians, `shooter` to clear lanes or `survival` to keep a fire lit. From a checkout, use `npm run simwren -- create ../my-game --template platformer` instead.

Run `cd ../my-game`, `npm install` and `npm run dev`. Open the reported page once. A second live tab cannot claim the occupied seat. Stop with Ctrl+C. For offline play, run `npm run export` and open `dist/play.html` in a browser with import map support.

## Use the SDK without a checkout

These tutorials need no live players unless you start Last Light. Use two tabs for its live match. For a private room, create a room in one tab and join by code in the other.

**Package** means the [0.2.0 release or a matching checkout archive](reference.md#use-the-sdk). Simwren 0.1.0 supports Last Light but lacks inventory, RPG and Studio MCP.

In a fresh folder run `npm init -y`, `npm pkg set type=module` and the install command from that guide. For an archive, use the filename from `npm pack`. For a TypeScript example, copy the linked block into `example.ts` and run `node example.ts`. Some blocks define functions or compute values without console output. For a new game, [pin the registry version inside the game or keep the local archive link](sdk-projects.md#create-a-standalone-game). For CLI tasks, use the local command `./node_modules/.bin/simwren` in place of `npx simwren`.

| Task and source | Version | Launch or input |
| --- | --- | --- |
| [Create a game and check the rules](agent-guide.md) | Package | Change the bots in Last Light, then run the proof commands. |
| [Inspect the first turn](sdk-projects.md#create-a-standalone-game) | Package | Run the full Last Light block in a new directory. |
| [Serve a private room](rooms.md#play-locally) | Package | Run `./node_modules/.bin/simwren rooms --port 0 --json` in Last Light. |
| [Check the client and reload edits](dev.md) | Package | Run `npm run dev` in Last Light. |
| [Move a crate under gravity](physics.md) | Package | Append `console.log(game.step(game.initial(), [{ push: 1 }]))`. |
| [Collect and restore items](sdk-rules.md#inventory) | Package | Print `restored`. |
| [Draw a random card](sdk-rules.md#repeatable-randomness) | Package | Print `next.drawn`. |
| [Check a command shape](sdk-rules.md#command-shapes) | Package | Print `valid` and `outside`. |
| [Find a rule defect](sdk-projects.md#fuzz-the-rules) | Package | Run `./node_modules/.bin/simwren fuzz --json` in Last Light. |
| [Filter objects per player](sdk-api.md#player-interest) | Package | Call `view` with your items, players and slot. |
| [Unlock a skill](rpg.md) or [queue a party](matchmaking.md) | Package | Run either block to print the result. |
| [Move on a ramp](sdk-3d.md#character-movement), [enter terrain](sdk-3d.md#terrain-and-scene-entry) or [drive](vehicles.md) | Package | Print `next`. |
| [Define weapons](sdk-rules.md#combat) or [advance the calendar](sdk-rules.md#environment) | Package | Print `game.initial()` or `sky`. |
| [Load a level](sdk-studio.md#studio-levels) or [generate a layout](layout.md) | Package | Supply a Studio level as `level.json` or call `expedition` with its assets. |
| [Review movement](fair-play.md), [allocate matches](host.md) or [enable a plugin](plugins.md) | Package | Print `evidence`, supply a worker to `coordinator` or call `enableCount()`. |
| [Connect an MCP client](studio-mcp.md) | Package | Pass a local Studio export to the command. |

## Checkout-only examples

Use the repository revision that contains this guide. [Set up a checkout](https://github.com/danjdewhurst/simwren/blob/main/CONTRIBUTING.md#set-up-a-checkout) with development dependencies, then run one command at a time from the root. Open the reported game page in one tab per player. Close the game tabs first, then stop the host with Ctrl+C before you switch examples.

### Complete games

| Game | Goal | Players | Launch |
| --- | --- | --- | --- |
| [Seed Dash](sdk-demos.md#try-seed-dash) | Race for seeds and try movement prediction | 1 practice or 2 competitive | `npm start` |
| [Tide Call](sdk-demos.md#try-tide-call) | Win a five-round card match with private hands | 2 | `npm run start:tide-call` |
| [Burrow Run](sdk-demos.md#try-burrow-run) | Collect seeds across linked levels | 1 practice or 2 competitive | `npm run start:burrow` |
| [Burrowbound](https://github.com/danjdewhurst/simwren/blob/main/examples/burrowbound/README.md) | Escape five floors with one lantern | 2 required | `npm run start:burrowbound` |
| [Thornwall](https://github.com/danjdewhurst/simwren/blob/main/examples/thornwall/README.md) | Defend a nest and reroute beetles with thorns | 1 practice or 2 cooperative | `npm run start:thornwall` |
| [Paint the Quay](https://github.com/danjdewhurst/simwren/blob/main/examples/paint-quay/README.md) | Cover the most tiles with paint in 60 seconds | 1 practice or 2–8 competitive, join by code | `npm run start:paint-quay` |
| [Foggy Pane](https://github.com/danjdewhurst/simwren/blob/main/examples/foggy-pane/README.md) | Draw a word on a fogged-up window while your friends type guesses | 3–8 competitive, join by code | `npm run start:foggy-pane` |
| [Harbour Run](https://github.com/danjdewhurst/simwren/blob/main/examples/harbour/README.md) | Race a boat to three lit buoys | 1 practice or 2 competitive, WebGL 2 | `npm run start:harbour` |
| [Lantern Leap](https://github.com/danjdewhurst/simwren/blob/main/examples/lantern-leap/README.md) | Run and jump along a coast and light three great lanterns | 1–2 cooperative | `npm run start:lantern-leap` |
| [Wildwood](sdk-demos.md#try-wildwood) | Collect five gems with a follow camera | 1–2, WebGL 2 | `npm run start:wildwood` |
| [Echo Valley](sdk-demos.md#try-echo-valley) | Rescue two birds with directional sound cues | 1–2, WebGL 2 | `npm run start:valley` |

To play any of these games, Lantern Yard or Castle Crash with a friend by invite link, use [private rooms](rooms.md#play-locally).

### Interactive demonstrations

| Demo | Purpose | Players or tabs | Launch |
| --- | --- | --- | --- |
| [Seed Dash capture](capture.md) | Record a private trace | 1–2 | `SIMWREN_CAPTURE=1 npm start` in a POSIX shell. Close the tabs and check `.simwren/traces/` before Ctrl+C or you lose the active trace. |
| [Chat](chat.md) | Try text and optional microphone input | 2 | `npm run start:chat` |
| [Beam Yard](sdk-demos.md#try-beam-yard) | Build a bridge and remove its supports | 1–2 | `npm run start:construction` |
| [Lantern Yard](sdk-demos.md#try-lantern-yard) | Hit your rival with a ball five times | 1 against the clock or 2 competitive, WebGL 2 | `npm run start:yard` |
| [Castle Crash](https://github.com/danjdewhurst/simwren/blob/main/examples/castle-crash/README.md) | Launch projectiles and topple a rival castle | 1–2, WebGL 2 | `npm run start:castle` |
| [Studio](sdk-demos.md#try-studio) | Edit and export a level | 1 editor tab or 2 players in the hosted sample, WebGL 2 | `npm run start:studio` |
| [Terrain](https://github.com/danjdewhurst/simwren/blob/main/examples/terrain/README.md) | Paint and test a landscape | 1 | `npm run start:terrain` |
| [Trail](https://github.com/danjdewhurst/simwren/blob/main/examples/trail/README.md) | Stream terrain in a private room | 2, join by code | `npm run start:trail` |
| [Materials](https://github.com/danjdewhurst/simwren/blob/main/examples/materials/README.md) | Edit a material graph | 1 editor tab, WebGL 2 | `node dist/examples/materials/serve.js` |
| [Marketplace](https://github.com/danjdewhurst/simwren/blob/main/examples/marketplace/README.md) | Verify and install a pack | 1 tab, secure context, Web Locks and site storage | `python3 -m http.server 8080 --bind 127.0.0.1`, open `/examples/marketplace/` |

### Checkout tutorials

| Tutorial | Prerequisites and players | Launch |
| --- | --- | --- |
| [Assets](https://github.com/danjdewhurst/simwren/blob/main/examples/assets/README.md) or [audio](https://github.com/danjdewhurst/simwren/blob/main/examples/audio/README.md) | Add sprites or music to Last Light, 2 players | Run the first block in the chosen guide to generate media, install and start with `npm run dev`. |
| [Studio desktop](https://github.com/danjdewhurst/simwren/blob/main/docs/platform.md) | Package a game on Linux with GNU tar, no players | Generate the sample JSON in the first block, then run `npm run package:studio -- two-switch.json desktop linux`. |
| [Tally](release.md#upgrade-a-player-save) | Upgrade and recover a player save, no live players | Run both shell blocks in order in one shell. |
| [Shared world](rooms.md#persist-a-shared-world) | Persist a garden for two scripted visitors, no live players | `node examples/shared-world/run.ts .simwren/garden ana bo` |

### Headless demonstrations and benchmarks

These commands need no human players or open tabs. Benchmarks measure a workload. Use the same host and settings for comparisons.

| Type | Purpose | Launch |
| --- | --- | --- |
| Demo | [Inspect private inventory](sdk-rules.md#inventory) or [restore a character](rpg.md) | `node examples/inventory/run.ts` or `node examples/rpg/run.ts` |
| Demo | [Simulate combat](sdk-rules.md#combat) or [replay vehicle courses](vehicles.md) | `node examples/combat/run.ts` or `node examples/vehicles/run.ts` |
| Demo | [Match parties](matchmaking.md) or [load-test workers](host.md) on a trusted host | `npm run --silent matchmaking` or `npm run --silent demo:host` |
| Demo | [Observe a match](spectators.md) or [review movement](fair-play.md) | `node examples/spectators/demo.ts` or `node examples/fair-play/run.ts` |
| Demo | [Replay mirrored controls](plugins.md) or [locate a regression](https://github.com/danjdewhurst/simwren/blob/main/docs/regression.md) | `node --test test/plugin-game.test.ts` or `npm run --silent regression` |
| Benchmark | [Compare race strategies](balance.md) | `npm run --silent balance -- 1` |
| Benchmark | [Measure snapshot filtering](https://github.com/danjdewhurst/simwren/blob/main/docs/testing.md#player-interest-benchmark) | `npm run --silent benchmark:interest` |
| Benchmark | [Measure prediction](prediction.md) in Seed Dash or Wildwood | `npm run --silent latency` or `npm run --silent latency:wildwood` |
| Benchmark | [Time Studio edits](https://github.com/danjdewhurst/simwren/blob/main/docs/benchmark/studio.md) | Use Git and set `CHROME_PATH` to Chrome, then run `npm run --silent benchmark:studio -- rename 3`. |

See the [guide checks](https://github.com/danjdewhurst/simwren/blob/main/docs/testing.md#guide-examples) for the full block inventory and the limits of automated tests.
