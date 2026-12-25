# Last Light

The starter includes Simwren’s MIT licence in `SIMWREN-NOTICE`. Keep that notice with copies of the starter.

Two players take turns. Press 1 or 2 or tap a button to take that many lights. Take the last light to win. Either player can start a new match.

Use Node.js 24 or 26 and npm. `simwren create` links the game to the SDK copy that you ran, except for a copy from the npm registry. A registry copy gives an npm version range for `simwren` in `package.json`. A global npm install also gives the range, because npm keeps no record of its source. A git install gives its git spec. A checkout, a local directory or a local archive that npm recorded in a project gives a `file:` path to that copy. Keep that path valid. If the SDK moves, update the path and reinstall. The installed SDK's `docs/release.md` describes upgrades.

<!-- guide: starter -->
```sh
npm install
npm run --silent check
npm run --silent playtest -- --record match.json
./node_modules/.bin/simwren replay match.json --json
./node_modules/.bin/simwren inspect match.json --tick 1 --json
```

Use a new trace name each time. Keep traces private. Change the state, moves and rules in `game.ts`. Change the game ID, rules revision, bots and tick limit in `simwren.ts`. The server assigns slots 0 and 1. Each move carries the current match ID and step. The step advances across rematches. The live host assigns a new ID when the players change. Bots use a fixed ID so traces replay offline.

Edit the controls and display in `client.ts` and the page and styles in `index.html`. Run `npm run dev` from this directory for a local match. Open the printed `url` in two tabs, or open `/simwren-dev/seats` on the same port to see and play both seats on one page. To play alone, run `npm run dev -- --bots` and open one tab. The bot in `simwren.ts` then plays the other seat until a second tab joins. Each join or departure resets the match. Each saved edit rebuilds the game and reloads the tabs. Each tab keeps its seat. To go on with the same match after an edit, run `npm run dev -- --keep-match`. A compile error shows its file and line on the page. Open `/simwren-dev/debugger` on the same port to inspect a trace from `./node_modules/.bin/simwren playtest --record match.json`. Press Ctrl+C to stop.

Use `npm run rooms` for independent private matches on the same port. Create a room and open its invite link in the other tab, or enter the code there. A disconnect pauses play for up to one minute. Reload the original tab to return to your seat. Choose **Room options** to end the match for everyone. This mode serves an invitation dialog, a room client and the Simwren banner. The game keeps its existing `connect` import. Both live host methods in `simwren.ts` use fresh match IDs. To play on a phone in the same network, run `npm run rooms -- --address lan` and scan the QR code. Anyone in that network can then open the game, and the traffic is not encrypted. See "Play on a phone" in the installed SDK's `docs/rooms.md`.

If you chose `--layout responsive`, a gamepad also works. Press left or right on the directional pad to take 1 or 2 lights. Press the bottom face button for a new match. Browsers expose gamepads only over HTTPS or on `localhost`. The scoreboard shows one point for the winner of the current match. A rematch resets both scores. Replace `draw` in `client.ts` to change the canvas and its text equivalent. The canvas uses a 1440 × 360 coordinate space. CSS scales it to fit. The score, status and controls are ordinary HTML, so you can also replace the canvas with a different renderer.

Use `npm run --silent dev -- --port 0 --json` to choose a free port and print one JSON readiness line. Both `dev` and `check` compile the project and load its code with your permissions. Use trusted code only. Start the browser code in `client.ts` and keep inline styles in `index.html`. The `dev` host serves only the page, the compiled client, the game modules that `client.ts` imports, the SDK modules in the import map and the files that `assets.json` declares. Each player can read an imported module, so use `import type` for types and keep secrets out of it. Use `simwren/client` for the room connection. Import `scoreboard`, `bindControls` and `canvas2d` from `simwren/ui` as needed. The responsive layout demonstrates all three helpers. To add images, sprite sheets, fonts or audio, declare them in `assets.json` and load them with `openAssets()` from `simwren/assets`. Play music and sound effects with `createAudio()` from `simwren/audio`. The "Game assets" section of the installed SDK's `docs/sdk-media.md` describes the format, limits and errors.

For a local container, use `npm run --silent deploy -- --port 0 --json` with a local Linux Docker engine. The project supplies the page, the compiled client, game and project modules and the modules that they import, plus `assets.json` and its declared files. Other project files and dependencies stay outside the image. Keep the options parameter in `createRoomHost` so the host can enforce its access policy. Save the printed container and image IDs. See the installed SDK's `docs/deploy.md` for health checks, shutdown and rollback. For a host without Docker, `npm run --silent deploy -- --output ../my-game --json` writes a new folder that runs with Node.js.

Run `npm run --silent verify -- "$CONTAINER" --json` with the full deployed container ID. Both players enter the same private code via **Join room**. Win once each in the same room and reload both tabs in turn. If you change how players score, update `verifyScore` in `simwren.ts`. See the deployment guide for HTTPS access from a second device.

For an optional screenshot, run `npm install --save-dev playwright-core`. Set `CHROME_PATH` to your local Chrome or Chromium executable. Use `./node_modules/.bin/simwren screenshot first.png --width 390 --height 844 --json` to save a new private image from a fresh one-player room. Do not publish private state.
