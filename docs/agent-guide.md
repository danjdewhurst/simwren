# Build a two-player game with Simwren

See [examples by task](examples.md) for required versions and a standalone game.

Use Node.js 24 or 26 and npm. Choose an unused game directory. Use these commands in a shell that stops on errors.

<!-- guide: create -->
```sh
set -e
npx simwren create game --json
cd game
npm install
npm run --silent check
```

If the SDK is already installed in a trusted directory, run `./node_modules/.bin/simwren create ../game --json` there instead. A checkout or a local archive links the game to that SDK with a `file:` path, so keep the SDK in place.

For a responsive canvas, player scores, match status and touch controls, add `--layout responsive` to the create command. Replace `draw` in `client.ts` for your game. The canvas scales with CSS. Keep the text equivalent in `#count` up to date and use the server snapshot for both scores. Omit the option for minimal HTML.

Both layouts support `import { scoreboard, bindControls, canvas2d } from "simwren/ui"`. Create the helpers once. Call the scoreboard on each snapshot with `{ scores, turn, winner }`. Use native buttons with one callback per action, an optional shortcut and an optional gamepad button. Mouse, touch, keyboard and gamepad presses then send the same command. The canvas helper supports text, shapes, grids, progress bars, sprite crops, animated sprite clips, layers and a 2D camera. Keep animation time and the camera in the browser. See the [browser UI example](reference.md#browser-ui).

## Change the game

- In `game.ts`, declare JSON-compatible state and inputs. Use `Game<State, Move>` for shared state or `PrivateGame<State, Move, View>` for a per-slot view. Only the view reaches that player and their bot. Never put private choices in another player's view.
- Define a repeatable `initial()`. Check each input's shape with `accepts`. Check the slot, turn and stale moves with `legal`. Each server step receives one input per slot or `null`. By default only the latest accepted command per slot enters the next tick. Return fresh state. Keep clocks, I/O and unseeded randomness outside the rules.
- In `simwren.ts`, set a new game ID, rules revision, one bot per slot, `done` and a tick budget. Return a small public result from `report`. Keep a deterministic setup for bots and replay. The default live room assigns slots and starts fresh after a join or departure. The starter uses a separate live match ID.
- In `client.ts`, render snapshots from `connect`. Each snapshot has `slot`, `connected`, `state`, `tick` and `ack`. `send` returns the command's sequence or `false`. See [prediction](prediction.md) for real-time movement. Send choices to the server. Treat every client as untrusted. Keep the runtime browser code in this file. Use type-only imports from the rules. Edit `index.html` for markup and styles. You can use Canvas, HTML or both.
- For images, sprite sheets, fonts and audio, declare each file in `assets.json` and load it by name with `openAssets()` from `simwren/assets`. Keep files out of the rules. See [game assets](reference.md#game-assets).
- For music and sound effects, pass those assets to `createAudio()` from `simwren/audio`. Keep sound off until the player turns it on, then call `unlock()` from input handlers. Change the track when the scene changes and give mute and volume controls. See [music and sound effects](reference.md#music-and-sound-effects).

## Choose the live room rules

Check the installed `Rules` declaration for these optional fields. Older private builds can lack them. Both apply to the live server only.

- Set `requireFullRoom: true` beside `slots` to ignore commands and pause steps until all players connect. Test with one real socket before the second joins. A disabled button cannot enforce the rule on the server.
- Set `inputPolicy: "first"` to keep each player's first valid command for that tick. To lock a choice for longer, store it in state and reject later attempts in `legal` until the round ends. Keep the default for movement that allows a new destination.

For several independent matches, use `./node_modules/.bin/simwren rooms --port 0 --json`. The [private host](rooms.md) always waits for every slot. If a player disconnects, it drops uncommitted moves and pauses the clock. Test a reload after a committed move. Draw the full state for that slot even if the player has no legal moves. Keep the two live host methods in sync if you customize the initial state. Forward the supplied options to `createRoomHost`.

## Prove the result

<!-- guide: starter -->
```sh
npm run --silent check
trace_dir=$(mktemp -d)
./node_modules/.bin/simwren playtest --record "$trace_dir/proof.json" --json
./node_modules/.bin/simwren replay "$trace_dir/proof.json" --json
./node_modules/.bin/simwren inspect "$trace_dir/proof.json" --tick 1 --json
npm run --silent dev -- --port 0 --json
```

Keep the temporary directory and inspection output private. Use a new file for each recording. Inspect tick 0 for the initial state. Open the root page on the reported port in two separate browser contexts. Try a wrong move. Finish a match. Check agreement on the result and reset after a disconnect. `dev` rebuilds and reloads after each saved edit. Read `/simwren-dev/status` for the current build, the first compiler error and step times. Check that `watching` and `watch.ok` are true and that the saved file is a build input. Note `attempt` before a save. Wait until `attempt` is higher and `building` is false, with a deadline such as 30 seconds, then read `build`. If the deadline passes, the save did not start a build. Stop with Ctrl+C. See [reload and debugging](dev.md#reload-after-an-edit).

For an initial player image, install `playwright-core` in the game, set `CHROME_PATH` to a local Chromium executable and run `./node_modules/.bin/simwren screenshot first.png --json`. Keep private traces and screenshots out of commits. The commands execute trusted project code with your permissions.

## Deploy a verified game

Use `./node_modules/.bin/simwren deploy --port 0 --json` for a trusted standalone game on a local Linux Docker engine. Keep the readiness result and full image ID. Test a two-player turn and a reload, then choose which container should serve players. The [deployment guide](deploy.md#deploy-a-standalone-game) lists the four supported game files, access controls and rollback procedure. A restart loses active matches.

Run `./node_modules/.bin/simwren verify "$CONTAINER" --json` on the deployment host with the full container ID. For two devices, configure a private HTTPS route first. Keep the invitation private. See [the guided test](deploy.md#verify-a-game-on-two-devices) for success criteria and the live `verifyScore` hook.
