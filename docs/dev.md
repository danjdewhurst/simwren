# Check and run a local game

Use Node.js 24 or 26 and npm. Run these commands from the root of a [standalone game project](sdk-projects.md#run-a-trusted-game-project) with Simwren installed locally.

<!-- guide: starter -->
```sh
./node_modules/.bin/simwren check --json
./node_modules/.bin/simwren dev --port 0 --json
```

Both commands accept `--help` and need no input. Help does not load the game.

## Project files and trust

Use a private directory and trusted code. Both commands run the project's local TypeScript compiler and import `simwren.ts` with your user permissions. The server runs the source rules directly with Node's type stripping. Use erasable syntax and explicit relative `.ts` imports. Keep stdout for the CLI. The installed CLI sends project console messages and compiler errors to stderr. Direct writes to stdout can break the JSON contract. Keep logs, reports and traces private.

- Set `"type": "module"` in `package.json`. Install the compiler with `npm install --save-dev typescript@7 @types/node`.
- Put rules in `game.ts`. In `simwren.ts`, export the result of `defineProject(game, settings)` as the default.
- Start the browser code in `client.ts`. Use `import type` for shared game types. Import `connect` from `"simwren/client"`. There is no bundler. `client.ts` can import [game modules](#game-modules-in-the-browser). [Import warnings](#check-without-a-browser) name an import that the page cannot load.
- Include the import map before the module script in `index.html`.

<!-- guide: fragment -->
```html
<script type="importmap">
  {
    "imports": {
      "simwren/client": "/simwren-client.js",
      "simwren/ui": "/simwren-ui.js",
      "simwren/level": "/simwren-level.js",
      "simwren/assets": "/simwren-assets.js",
      "simwren/audio": "/simwren-audio.js",
      "simwren/predict": "/simwren-predict.js",
      "simwren/input": "/simwren-input.js",
      "simwren/physics": "/simwren-physics.js"
    }
  }
</script>
<script type="module" src="/client.js"></script>
```

Use this `tsconfig.json` for a full build.

<!-- guide: data -->
```json
{
  "compilerOptions": {
    "target": "ES2023",
    "module": "NodeNext",
    "types": ["node"],
    "strict": true,
    "rewriteRelativeImportExtensions": true,
    "outDir": "dist"
  },
  "include": ["*.ts"]
}
```

Both commands compile in strict mode before they import the project. They require fresh output for `client.ts`, `game.ts` and `simwren.ts` in `dist`. A failed or incomplete build stops the command even if old files remain. Avoid incremental builds that skip unchanged files. Run one build at a time per game directory. Keep project sources fixed until the command finishes or reports readiness. `dev` [rebuilds after each saved edit](#reload-after-an-edit). If you save during its first build, it builds again after readiness. The host imports live source from disk after compilation. A stop signal during compilation cancels the compiler and returns a build failure. The host stops the compiler process group on Unix and uses `taskkill /T` on Windows. If Windows cannot stop the tree, the host stops the direct child. A custom wrapper that detaches its own workers must arrange their cleanup.

### Game modules in the browser

`client.ts` can import other TypeScript modules of the game with a static relative import, for example `import { game } from "./game.ts"`. Then prediction uses the same rules as the server. `dev`, `rooms`, `screenshot` and `deploy` serve the same set: each module that `client.ts` reaches through such imports, at its path in `dist`, such as `/game.js` or `/rules/motion.js`. Every other module stays without a URL.

**Each player can read a served module.** stderr lists these files after each build. Keep decks, answers and other secrets in modules that the client does not reach. `import type` never publishes a module, but `import { type State }` can.

The host refuses these modules, and a warning names the import:

- `simwren.ts`, and a module that imports a Node built-in, `ws`, `simwren/server`, `simwren/project`, `simwren/balance` or `simwren/spectators`.
- A file outside the project, a symbolic link, or a file that this build did not emit as `.js` or `.mjs`.
- A module with the URL of an SDK file, such as `rooms.ts`.

A served module can import only the SDK modules in the import map. If `game.ts` also imports another one, such as `simwren/random`, move the shared rules into a module without it. The host does not follow `import()`. A route that a custom `createHost` adds wins over a game module.

## Check without a browser

`check` runs the project's bots up to `maxTicks` and compares the initial state and every tick on replay. The tick limit does not bound execution time for trusted code. A successful check exits 0 with the same summary as `playtest`, including an optional project report. It saves no trace.

<!-- guide: output -->
```json
{"ok":true,"gameId":"consumer","ticks":1,"repeatable":true,"report":{"complete":true}}
```

`check` and `playtest` also fail with code `mutation` if a callback changes the existing state or if `accepts`, `legal` or `step` changes an input. The state comparison covers `check`, `done`, `view`, `cadence.urgent`, `accepts`, `legal`, `step` and the bots. For example, `state.score++` inside `step` changes the state that the live host still compares for saves and scores. Copy the data before you change it. `target` is `state` or `inputs`, and `path` names the first changed field. If only the order of object keys changes, `path` is the root.

<!-- guide: output -->
```json
{"ok":false,"code":"mutation","reason":"Tick 1: step changed the existing state at $.score.","nextStep":"Copy the data before you change it.","tick":1,"target":"state","path":"$.score"}
```

Both commands also check what a live room needs:

- Each slot's `view` runs for every state, including the last. A view with data that JSON drops or changes, such as a `Map` or `NaN`, fails with code `assertion`. For an object with a `toJSON` method, this applies to the value that the method returns. An undefined field is fine.
- A bot command of more than 2048 bytes of JSON text fails with code `input`.
- A live room keeps stepping after the end. After `done`, the match runs 10 more ticks without commands. A rule or view that fails there reports a `tick` after the end. The summary and the trace leave these ticks out, and `check` and `invariant` do not run.
- `done` must return false for the initial state, unless `maxTicks` is 0. Otherwise no rule runs, and the command fails with code `config`.
- The replay sees another clock, and then some steps run again out of order. A rule that reads a clock or keeps the last command in a variable fails with code `repeatability`.

If private rooms cannot host the game, for example because `tickMs` is a fraction, the result still passes and adds a `note` with the setting.

The check covers only the code that the bots reach. The comparison does not detect changes to data outside the state and inputs, such as module variables or a separate view object. It also misses an edit that leaves the same JSON text, for example `null` to `NaN`. Each comparison serializes the state, so a large state or many slots make both commands slower.

Each command that builds the project also reads the static imports of `dist/client.js` and of each game module that it reaches. If the default page cannot load one, stderr gives the import and the fix. The usual causes are an SDK module that is absent from the import map, or a module that needs the server. Without the fix the page stays at its first text. Under `dev`, a [page error](#reload-after-an-edit) also appears.

For example: `Warning: The page cannot load "simwren/ui", which client.ts imports. Add "simwren/ui": "/simwren-ui.js" to the import map in index.html.`

A warning does not change the result or the exit code, because a custom `createHost` can serve more files. The check does not read `import()`.

## Start and stop a match

`dev` binds only to IPv4 loopback. The SDK host accepts only the loopback IPv4 address or localhost with the selected port in the Host header. For HTTP port 80 the port suffix is optional. Keep the server private. Any local process can connect. The default port is 3177. Choose a decimal port from 1 to 65535 or use `--port 0` for an available port. With `--json` the CLI writes one line to stdout after the host starts. For example, the system could assign port 49152.

<!-- guide: output -->
```json
{"ok":true,"ready":true,"port":49152,"url":"http://127.0.0.1:49152/"}
```

Open the `url` in two tabs on the same computer, or in one tab with [`--bots`](#play-against-the-projects-bots). To see all players in one window, use the [seats page](#show-every-seat-on-one-page). The server owns the slots and the game state. The shared player connection uses the WebSocket endpoint `/play`. HTTP serves only these paths and the [developer routes](#developer-routes). It ignores a query string on the paths in this table.

| Request | Source |
| --- | --- |
| `/` | `index.html` with inline scripts for [page errors](#reload-after-an-edit) and the [seat of the tab](#keep-the-seat-of-a-tab), and the [developer overlay](#measure-simulation-frame-time-and-traffic) script before the last `</body>`, or at the end without one |
| `/client.js` | `dist/client.js` |
| `/simwren-client.js` | The installed SDK's `simwren/client` entry |
| `/simwren-ui.js` | The optional [browser UI](sdk-ui.md#browser-ui) module from `simwren/ui` |
| `/simwren-level.js` | The optional [level](sdk-rules.md#levels-and-scenes) module from `simwren/level` |
| `/simwren-assets.js` | The optional [asset loader](sdk-media.md#game-assets) from `simwren/assets` |
| `/simwren-audio.js` | The optional [audio player and tones](sdk-media.md#music-and-sound-effects) from `simwren/audio` |
| `/simwren-predict.js` | The optional [prediction and smoothing](prediction.md) module from `simwren/predict` |
| `/simwren-input.js` | The optional [command shapes](sdk-rules.md#command-shapes) module from `simwren/input` |
| `/simwren-physics.js` | The optional [movement and collisions](physics.md) module from `simwren/physics` |
| `/game.js`, `/rules/motion.js` and similar | Only the [game modules](#game-modules-in-the-browser) that `client.ts` imports |
| `/simwren-assets.json` | The asset list derived from `assets.json`, or an empty list |
| `/assets/NAME` | Each file that `assets.json` declares |

The host reads these files after each successful build. It reads `assets.json` and the declared files then too. Stop it with Ctrl+C or SIGTERM. The host closes the room, releases the port and exits 0. It gives connections one second to close before it forces a disconnect. If project code left a timer or socket open, the process ends about two seconds after the host closes. If the host cannot close cleanly, for example because a final save fails, stderr shows the error and the exit code is 1. There is no persistent match state.

### Play against the project's bots

Add `--bots` to try a game for several players in one tab. It is off by default.

<!-- guide: manual -->
```sh
./node_modules/.bin/simwren dev --bots
```

The first browser takes slot 0. The bots in `simwren.ts` play every seat without a browser, and the game sees those seats as connected. Another browser takes the lowest free seat from its bot. If a browser leaves, the bot returns. Each join or departure resets the match as usual. Without a browser, the room stays idle and calls no bot. The host adds the bots again after each reload.

- Each bot gets a copy of its own player view and the number of the next tick, as in `playtest`. The room checks its commands like those of a browser and ignores a rejected command.
- Use bots that choose from the view. A bot that follows a list of ticks goes off course when a person plays differently.
- If your `createHost` serves a different game from the one in `defineProject`, the bots get the views of the served game.
- If a bot throws, the [room stops](#reload-after-an-edit). Fix the bot and save to start a new room.
- `dev --bots` exits 1 with code `project` if the project has no bots or if their number differs from the slots. After a reload, the same error keeps the previous room.
- A game with one seat has no seat for a bot.

### Play with a network delay

On your own computer each message arrives at once. Add `--lag` to feel the game as a remote player does. Use it to tune [prediction and smoothing](prediction.md).

<!-- guide: manual -->
```sh
./node_modules/.bin/simwren dev --lag 100 --jitter 40
```

`--lag` holds each message between a page and its room for that time in each direction, so a command and its answer take 200 ms here. `--jitter` makes each delay up to 40 ms shorter or longer. Both are whole milliseconds from 0 to 2000, and `--jitter` cannot exceed `--lag`. Without the options there is no delay.

- Messages stay in order, as on one TCP connection. The delay loses no message and does not limit the bandwidth.
- Only the player connection `/play` is slow. Page loads, reloads and the [developer routes](#developer-routes) keep their speed.
- Each direction holds up to 16 MiB. A full queue stops its sender until messages leave, but a normal game stays far below that. Messages on the way count as sent, so the host does not see them in the `bufferedAmount` of a player.
- A tab that closes or reloads, and a page that closes its connection, free the seat at once. The host first gets the messages that the player sent before, in order and without the rest of their delay. A reload or a stop delivers the waiting messages and closes the room without the delay.
- The overlay shows `Lag 100 ms`. On a narrow screen it takes the place of the frame time, which stays in the details. The ready JSON and `status` have `lag` and `jitter`. Bots have no delay, because they have no connection.
- With a long delay, the frames of the [seats page](#show-every-seat-on-one-page) load more slowly, one after the other.

### Show every seat on one page

Open `/simwren-dev/seats` on the `dev` port. The page shows the game once for each seat, up to 8 seats, and you can play in each frame. Use it to compare the views of two players, for example to check that a private hand stays private. stderr shows the address when `dev` starts a game with more than one slot. The details of the [overlay](#measure-simulation-frame-time-and-traffic) have a link to it.

- Each frame is an ordinary player. The frame **Player 1** always has slot 0, also after a reload. An outline shows the frame that gets your keys.
- **Columns** and **Frame size** change the layout without a reload. The game gets a window of 390 × 844 or 1280 × 720 CSS pixels, and the page scales each frame to fit. A phone frame does not simulate touch.
- **Restart match** loads all frames again, one after the other. Each join resets the match as usual.
- If another tab has a seat, its frame tries for two seconds and then says **Room full: close the other tab**. Close that tab and choose **Restart match**.
- One overlay on the outer page covers all frames. It shows the page errors of the frames, but not those of other tabs.
- A [practice bot](sdk-ui.md#browser-ui) cannot join from a frame, because a frame can take only its own seat. Use an ordinary tab for it.
- The page needs its inline script to give each frame the right player. If a Content Security Policy blocks inline scripts, the frames show a message and no game. They load after the next build that allows them.
- All frames share `localStorage` and `sessionStorage`. If the client stores a player value there, the frames can mix it up. Then use separate browser profiles.
- Several 3D views on one page can be slow. Measure frame times in a single tab.

With `--no-overlay` this page does not exist, because it needs the inline scripts. A custom host that does not report its slots gets a message in place of the frames.

## Reload after an edit

`dev` watches the project directory. A change rebuilds only when it can change the build: a file that the last `tsc` run read, a new TypeScript file, `index.html`, `assets.json`, a file that `assets.json` declares, `package.json`, `tsconfig.json` or a local file that `tsconfig.json` extends. An existing TypeScript file that the last successful build did not read does not rebuild, for example a script outside the `include` patterns. After a failed build, each TypeScript file and a new file of any type also rebuild, because one can be the module that the compiler could not find, for example `levels/two.json`. Files that the last `tsc` run wrote never rebuild, for example declarations in a `declarationDir` inside the project. Other files do not rebuild, so a recorded trace such as `match.json`, a README edit or a screenshot leaves the match alone. The host ignores `node_modules`, `dist`, names that start with a dot, such as `.git` and `.simwren`, and editor swap and backup files. Any way to save works at any depth: a write in place, a rename over the file, or a directory that a tool removes and writes again. The host compares files with the last build, so an event that arrives late or twice does not start a build. After a saved change, the host waits 100 ms for more changes, then runs the same strict build. One build runs at a time. A change during a build starts one more build after it. When the compiler discovers a new dependency, the host checks the expanded file list in a fresh build before it imports the project.

- **Successful build.** The host imports a fresh copy of the project and creates a new room on the same port. It closes the previous room with WebSocket code 1012. Each open page reloads itself and joins the new room. The match starts again from `initial()`, unless you [keep the match](#keep-the-match-after-an-edit). stderr shows `Reloaded build N.`
- **Save during a build.** If a build input changes after the build starts and before the new room starts, the host does not use that build. It builds again, so the room never runs a source that the compiler did not check. If inputs change during 5 builds in a row, the host reports a failed build. It builds once more when the inputs stay unchanged for 1 second, so the last of many quick saves still runs. If inputs change during that build too, the host stops. Then stop the tool that writes sources during each build and save again.
- **Failed build.** The previous room keeps running. stderr shows the compiler messages and one line with the file, line and column of the first error. Each open page shows a banner with the same position and message. **Hide details** shortens the banner to one line. The next successful build removes the banner and reloads the page. You do not restart `dev`.
- **Failed import or room.** If `simwren.ts` throws, the default export is invalid or `assets.json` fails a check, the previous room keeps running. The banner shows the same `code`, `reason` and `nextStep` as a failed start. stderr also shows the error message and the first project file and line in its stack, for example for an `enum` that Node cannot strip. The page never shows these details. An import that does not finish within 10 seconds, such as a top-level `await` that never settles, fails the same way. That import keeps running in the background until `dev` exits. A promise that rejects without a handler or a timer that throws during the import also fails the load. A synchronous infinite loop at the top level blocks `dev` itself, so the timeout cannot fire. Stop `dev` with Ctrl+C, fix the loop and start it again.
- **Failed match.** If `step`, `legal`, `view` or another game callback throws, the room closes with WebSocket code 1011 and `dev` keeps running. stderr and the banner show the operation, the tick, the error message and the first project file and line. The message can hold game state. Fix the code and save to start a new match. With `--no-watch`, restart `dev`.
- **Project error.** If project code throws later outside a callback, for example in a timer or in a promise without a handler, the room and `dev` keep running. stderr and a **Project error** banner show the message and the first project file and line. `status` has them in `room` with `code: "project"`. The host prints each different error once, up to 20 for each build. The next successful build clears the error. If the error can belong to another build, only stderr shows it. This covers a timer of an earlier build, any CommonJS file after a reload, and a module that the game first imports after a failed reload. An error without a line of the project in its stack ends `dev`. If project code throws a new error after you stop `dev`, stderr shows it and the exit code is 1.
- **Page error.** If `client.ts` or a module that it imports throws, rejects a promise without a handler or cannot load, a **Page error** banner shows the message, the file and line in `dist`, and the text of that line. stderr shows the same details, and `status` has them in `client`. The next successful build clears the error. Each tab shows its first error and sends up to 5 different ones. The host prints each different error once, up to 20 for each build. The message can hold game state. Errors from browser extensions and other origins do not count. If your page has a Content Security Policy that blocks inline scripts, the overlay reports only errors after it loads. With `--no-overlay`, nothing reports page errors.
- **Watcher failure.** If the system refuses more file watches, for example with `ENOSPC` or `EMFILE`, stderr and the banner say so, and `status` reports `watch` with `ok: false`. Saved edits in the affected directories do not rebuild. Fix the limit and restart `dev`. On Linux, each directory needs one watch. If a later event for the directory starts its watcher, `watch` returns to `ok: true`. The banner shows a watcher failure and a build failure together. If the host cannot check one changed path, for example because `stat` fails with `EACCES`, only stderr says so and watching goes on.

The host loads project files from the game directory again on each reload. Keep all TypeScript sources inside that directory, because the build refuses a `.ts` import from outside it. A compiled JavaScript module with a `.d.ts` file can be outside, for example a shared rules package that `simwren.ts` imports with `../`. It loads once. If a reload returns the same project object, the build fails with a reason that says so. Restart `dev` after edits outside the directory. Node keeps every earlier copy of the project modules in memory until `dev` exits. Timers or sockets that project code starts at import time keep running. Restart `dev` after many reloads or if old timers misbehave. Dependencies in `node_modules`, including the SDK, load once. Restart `dev` after you update them. `rooms`, `check` and `screenshot` do not watch files.

Use `--no-watch` to build once and serve without a watcher. Use `--no-overlay` to serve `index.html` unchanged. Browser tests, for example with Playwright, see the overlay's shadow DOM and its buttons unless you start `dev` with `--no-overlay`.

### Keep the seat of a tab

Each tab keeps its seat when the host starts a new room, so two tabs do not swap players after a save. The seats of the connected tabs wait three seconds for their pages. During that time, a new tab gets a seat that does not wait, or the message for a full room. After that time, a tab gets its last seat if it is free, else the lowest free seat.

- An inline script gives each tab a random key and adds it to the `/play` address as `simwren-tab`, after the build number of the page as `simwren-build`. The host removes both before the room gets the request, so the rules never see them. The page can read it in `socket.url`, and the browser console can show it when a connection fails. The key only selects a seat on this host. It is not a password.
- A copy of a tab gets its own key and seat. Two connections with one key never share a seat.
- A [practice bot](sdk-ui.md#browser-ui) connects from the page of its player, so it has the same key with `.extra` after it. The host removes both. The page returns to its own seat. The seat of the bot does not wait, and the bot does not come back after a reload.
- If an edit removes the slot of a tab, the tab takes a free seat and stays there. Without a free seat it gets the message for a full room, and its old seat after a later edit adds the slot again.
- A restart of `dev` forgets the seats. A client without the key, such as a script, gets the lowest seat that does not wait.
- There is no seat memory with `--no-overlay`, with a page policy that blocks inline scripts, or with a custom host that does not use `createHost` or `attachRoom` from the current SDK.

### Keep the match after an edit

Add `--keep-match` to go on with the same match after a save, for example to tune a jump or a color deep in a level.

<!-- guide: manual -->
```sh
./node_modules/.bin/simwren dev --keep-match
```

The new room starts from a copy of the last state and tick, for an edit of the page, the client or the rules. It takes no step until the tab of each player is back with the page of the new build. You can save again while a page still loads. Each tab gets its own seat and only the view of that seat. stderr and the page then show `Kept the match at tick N.` Select **Restart match** there or in the details to start again.

A new match starts instead in these cases. stderr and the page show `Started a new match:` and the reason.

- The initial state has another shape, for example `$.birds[0].lives changed in the initial state`. The host compares the keys and JSON types of `initial()` from the old and the new rules, and it names the first path that differs. The length of an array is part of the shape. A new value with the same type keeps the match, and the kept state holds the old value. Only `initial()` is compared, so select **Restart match** if an edit changes the meaning of later state.
- The new rules throw on the kept state before the first step ends. The message then has the error and the project line. If the rules also throw from the start, the room stops as for a [failed match](#reload-after-an-edit).
- The last match stopped with an error, its state is not plain JSON, or the number of seats changed.
- A tab does not come back in 5 seconds, or another tab or a script joins before all players are back.
- The new rules wait for more players than the match had, because of `requireFullRoom`. The next player would start a new match in any case.
- A practice bot played, because `room.practice()` stops with its page. Use [`--bots`](#play-against-the-projects-bots) to keep a match with bots.
- A player has no tab key, for example a script. See [keep the seat of a tab](#keep-the-seat-of-a-tab).
- The project uses a custom host or an SDK copy that cannot keep a match, or a persistent host.

A match at tick 0 starts again without a message. After the first step, each join or departure starts a new match as usual. `--keep-match` needs the overlay scripts, so it does not work with `--no-overlay`. Values outside the state, such as a counter in a module, start again. A restart of `dev` keeps nothing. If your `createHost` passes a [capture](capture.md#use-a-temporary-directory), it does not record a kept match, because its file must start from `initial()`. It records the next new match. Use [Debug the current match](#debug-the-current-match) for the kept one.

## Debug a replay

Open `/simwren-dev/debugger` on the `dev` port in its own tab. Choose **Open the current match** to debug [the match that you play now](#debug-the-current-match). To debug a file, choose **Open trace** and select a trace from `playtest --record` or a room capture. The page sends the file to the local host. The host keeps the last four opened traces and matches in memory until exit and never sends them to players. Each debugger tab uses its own trace.

- The tick slider, the number field and the arrow buttons select a tick from 0 to the last step. The page shows the recorded inputs by slot and the recorded state after that tick. Tick 0 shows the initial state without inputs. A list above the state names the fields that differ from the previous tick. Their lines have a yellow mark and a `~` glyph.
- **Replay with current rules** replays the trace with the latest successful build. The result is the same JSON as `simwren replay FILE --json` in the same directory. On a difference, the page selects the first differing tick and marks the field path in red with a `≠` glyph and the value from the current rules. If the recorded state does not have the field, its parent shows an extra line with the value `absent`. Use this after each edit to find the tick where a rule change starts. If you open another trace before the result arrives, the page drops the result. Replay the new trace.
- The header shows the build that runs and the state of the current build. After a reload or a restart of `dev`, the page marks an earlier replay result as stale. After a restart, open the trace or the match again. If the latest build failed, the result says that the replay used the last successful build.

For example, a rule edit gives the first wren an extra point at tick 12 and removes it at tick 13. The final score stays the same. The debugger and the CLI both report tick 12, `$.birds[0].score`, recorded value 1 and current value 2. Agents can make the same requests without a browser. See [developer routes](#developer-routes).

### Debug the current match

`dev` records the inputs and the state of each tick while you play. **Open the current match** opens a copy up to the latest tick. The match goes on, and the copy keeps its ticks. Press the button again for a newer copy.

- Each new roster and each reload starts a new recording. If you close one of two game tabs, the match and its recording start again. When every player leaves, the last match stays available until the next player joins.
- With [`--keep-match`](#keep-the-match-after-an-edit), tick 0 of the new recording is the kept state, and the page gives its match tick. The recording can replay only the ticks after the reload. For the ticks before it, open the match before you save. That copy stays, and **Replay with current rules** shows where the new rules differ.
- If a game callback throws, the recording ends at the last complete tick, and the page shows the error. Open the match before you fix the rules, because the reload drops the recording. The open copy stays. After the fix, **Replay with current rules** runs it with the new rules. The command that caused the error is not in the recording. If `view` throws after a step, that step is complete and stays in the recording. If `initial()` throws for a new roster, there is no match to open, and the page shows the error.
- The recording holds up to 30,000 ticks and 64 MiB of text. Text outside ASCII counts twice. That covers ten minutes of a game with a 20 ms tick and a state of about 2 KB, or half a minute of a game with a 40 ms tick and a state of 84 KB. A longer match keeps its latest ticks, and the page says at which match tick the recording starts.
- Recording runs after the players receive their snapshot. If it takes more than a tenth of the tick time on average, it stops and the match goes on. An initial state over 64 MiB is not recorded. The recording also stops at a value that a trace cannot store, such as `NaN` or `-0`. The page gives the tick and the reason.
- The replay starts from the recorded state at tick 0 and does not compare it with `initial()`, because a live match can start from a random state. The replay uses the rules in `defineProject`. If your `createHost` serves other rules, the replay can differ.
- Replay runs in the `dev` process, so a long recording can hold back the match for a second or two.

Any host from `createHost` or `attachRoom` in the current SDK supports this. A persistent host, which keeps one match across roster changes, is not recorded. For such a host or another server, the page says that the host does not record matches. `rooms`, deployed hosts and hosts that you start yourself record nothing.

## Measure simulation, frame time and traffic

The page shows a small button in the lower-right corner, for example `Sim 0.04 ms · Frame 16.7 ms`. Select it to show details. Escape closes the details. The **×** button hides the overlay for this tab until you show it again. The overlay uses its own shadow DOM, so game styles do not change it. During a build the button shows `Sim Building…`.

| Measure | Where it comes from |
| --- | --- |
| **Simulation · server** | The host times each call that advances the room, including input checks and `game.step`, and the snapshot publish after it. The time of `--bots` and of the [recording](#debug-the-current-match) does not count. It keeps the last 240 steps. The panel shows the slowest step with its room tick. `status` lists the slowest five. **Tick interval** is the mean time between neighbouring ticks. A pause while the room waits for players does not count. Compare it with `tickMs`. |
| **Browser frames · last 240** | The page measures the time between animation frames while it is visible. It ignores the first second after load or **Reset frame times**. All frame numbers use the last 240 frames. A frame over 50 ms counts as slow. In Chromium, the overlay also names the script and function in the longest frame. |
| **Network · server to player** | The host counts the bytes of each snapshot that it sends to a player. The panel shows the latest size and the mean rate over 5 seconds for each player. One KB is 1000 bytes. The number is the JSON text before compression, without the few bytes of each WebSocket frame, chat or commands. A bot gets no snapshot. |

A slow step makes every player late. A slow frame affects only the tab that shows it. Each reload clears the step times. Background tabs pause frame timing.

A player who gets more than 125 KB/s, which is 1 Mbit/s, needs a good connection for the whole match. The panel then shows a note with the player and the rate. Keep fixed data such as the level out of the state, [limit a large scene to what each player can see](sdk-api.md#player-interest) or use a [snapshot cadence](rooms.md#snapshot-cadence). Each join, departure and reload starts the rates again. A custom host and an SDK copy without this measure have no data, and the panel says so.

## Developer routes

Only `dev` serves these paths. `rooms`, `screenshot`, private hosts and deployed images answer them exactly like any other unknown path: 404 for most requests and 403 where the host refuses the request first. Their pages load no overlay. The host checks the Host header as for other routes. It refuses a request whose `Origin` header differs from the host, including `Origin: null`, and a request whose `Sec-Fetch-Site` header is not `same-origin` or `none`. One exception lets a link on another site open the debugger or the seats page: a top-level `GET /simwren-dev/debugger` or `GET /simwren-dev/seats` with `Sec-Fetch-Mode: navigate` and `Sec-Fetch-Dest: document`. The page then loads its scripts and data with same-origin requests. It sends no CORS headers, so a preflight fails. Requests that open a trace or a match, restart a match, start a replay or report a page error need `Content-Type: application/json`. A browser on another site cannot read or change data through these routes. Any local process can still use them. Keep the port private.

| Request | Response |
| --- | --- |
| `GET /simwren-dev/status` | `{ ok, boot, generation, attempt, building, changed, watching, watch, build, room, client, simulation, lag, jitter, keepMatch, match, slots }`. `generation` counts the builds that ran. `attempt` counts the builds that started, including the first. `building` is true while a build runs. `changed` lists the files that started the latest attempt. `build` is `{ "ok": true }` or the last failure with `code`, `reason`, `nextStep` and, for a compiler error, `file`, `line`, `column` and `message`. `room` has the same shape, and `ok` is false after a game callback threw or, with `code: "project"`, after other project code threw. Its `message` holds the error and the project line. `client` is present only after a [page error](#reload-after-an-edit). It holds the first one of this build with `code: "client"`, `message` and, when known, `file`, `line`, `column` and `source`, the text of the line. `simulation.traffic` lists each player with a snapshot in the last 5 seconds: `slot`, `snapshotBytes`, the size of the latest one, and `bytesPerSecond`. It is absent for a host that does not report its snapshots. `lag` and `jitter` repeat the [delay options](#play-with-a-network-delay), if you gave one. `keepMatch` is true if a reload can [keep the match](#keep-the-match-after-an-edit) of the current room. `match` tells what the last reload did: `{ "kept": true, "tick": N }`, or `kept: false` with `reason` and, for an error in the rules, `message`. It is absent while the match waits for its players, after a restart and if there was no match to keep. `slots` is the number of seats, or absent for a custom host that does not report it. `boot` changes on each start of `dev`. The response holds no game state, except for text in these error messages. |
| `WebSocket /simwren-dev/events` | A JSON `status` message on connect and at the start and end of each build, and `simulation` messages at most once per second while the step times or the traffic change. The host checks the Host and Origin headers. A plain `GET` returns 426. |
| `POST /simwren-dev/trace` | Opens the trace in the body. Returns `trace`, an id from the trace content, and `gameId`, `rulesRevision`, `ticks` and `restored` when set. An invalid trace returns 400 with `code: "trace"` and the JSON `path`. The limit is 16 MiB. A failed upload keeps the earlier traces. |
| `POST /simwren-dev/live` | Opens a copy of the [current match](#debug-the-current-match). Send `{}` as the body. Returns the fields of `trace` without `restored`, plus `startTick`, the match tick of tick 0, and `keptTick`, the tick at which a reload kept this match, if one did. `stopped` gives the reason when the recording ended early. `failed` holds the `reason` and `message` of a match that a callback stopped. Without a recording, the response is `ok: false` with `code: "recording"` and status 200. If the match could not start, the code is `room` and `reason` holds the error. |
| `GET /simwren-dev/tick?trace=ID&n=N` | The same fields as `simwren inspect FILE --tick N --json`, plus `changes`: up to 200 state paths that differ from tick `N - 1`. `changesTruncated: true` marks a longer list. |
| `POST /simwren-dev/replay` | The `simwren replay FILE --json` result for the trace with the current build, plus `ran`: the `boot` and `generation` that ran it and `buildOk`, false when the latest build failed. Send `{"trace":"ID"}` as the body. |
| `POST /simwren-dev/client-error` | The overlay reports a page error here with `boot`, `generation`, `message` and the optional `file`, `line`, `column` and `source`. The limit is 4 KiB. `recorded` in the response is false for a repeat, an earlier build or an error over the limit of 20. |
| `POST /simwren-dev/restart` | Starts a new match for the same players. Send `{}` as the body. Only with `--keep-match`. A room that stopped or cannot restart returns `ok: false` with `code: "room"` and status 200. |
| `GET /simwren-dev/debugger` | The debugger page. Its scripts load from `/simwren-dev/devtools/` and `/simwren-dev/testing/`. |
| `GET /simwren-dev/seats` | The [seats page](#show-every-seat-on-one-page). Not with `--no-overlay`. |

To check an edit without a browser, first make sure that `watching` is true and `watch.ok` is true, and that the file is a build input (see [reload after an edit](#reload-after-an-edit)). Other files never start a build. Read `attempt` from `status`, save the file, then wait until `attempt` is higher and `building` is false. Use a deadline, for example 30 seconds. If `attempt` does not change by then, the save did not start a build. Then read `build`. A repeated failure has a new `attempt`. A page error appears in `client` only after a browser opens the page. Without a `trace` id, `tick` and `replay` return 400. An id that the host no longer keeps returns 409. A tick outside the trace returns 400. Traces contain full game state. Keep them private.

## Host independent matches

Run `./node_modules/.bin/simwren rooms --port 0 --json` in the same directory. The command uses the same compiler, host checks and shutdown procedure. It replaces `/simwren-client.js` with the lobby and adds `/rooms.js` and `/simwren.svg`. Readiness includes `"rooms":"private"`. The browser uses the existing import map. See the [private room guide](rooms.md) for invitations, recovery and limits.

## Failures

With `--json`, a startup or check failure writes one object with `ok: false`, `code`, `reason` and `nextStep`. Human diagnostics go to stderr. Without `--json`, failures leave stdout empty.

If project code throws and stops a command, stderr first shows the error message and the first project file and line in its stack, for example `at step (./game.ts:12:9)`. This covers `check`, `playtest`, `replay`, `retest`, `sweep`, `fuzz`, `screenshot`, the start of `dev` and `rooms`, and a replay in the debugger. If an import names `./deck.js` or `./deck` but the project has only `deck.ts`, stderr also tells you to end the import with `.ts`. The compiler accepts and suggests the `.js` name, but Node cannot find it. Control characters appear as text, for example `\u{1b}`. The message can hold private game state, so keep stderr private too. The JSON result and the browser never include it, except for a [failed match](#reload-after-an-edit) or a [page error](#reload-after-an-edit) in `dev`. `sweep` and `fuzz` report an error inside a match as a [failed match](sdk-projects.md#sweep-many-seeds) instead. Outside `dev`, a live room that fails names only the operation and tick, because its state belongs to the players.

If the import of `simwren.ts` waits on a promise that nothing can settle, the command fails with code `game`. If the project also leaves a timer or socket open, the command keeps waiting. Commands such as `check` and `playtest` exit within about two seconds of their result, even if project code left a timer or socket open.

Each command that loads the project, except `screenshot`, fails with code `game` if a timer throws or a promise rejects with no handler before the result. It fails the same way if project code calls `process.exit` before the result. A command that already failed for another reason keeps its own code, and stderr also shows the later error. A later `process.exit(0)` cannot turn a failure into exit 0. The command cannot report an error that comes later, for example from a slow request. Rules must return their result directly, so never start such work in them.

| Exit | Code | Action |
| --- | --- | --- |
| 2 | `usage` | Check the arguments with `--help`. |
| 1 | `build` | Correct the error at `file`, `line` and `column`. `message` gives the compiler text. Without a position, check the project files, compiler diagnostics on stderr, dependencies and output paths. |
| 1 | `game` | Read the error and project line on stderr. Check the default export, rules and bot callbacks. A `tick` names where a playtest threw. |
| 1 | `config`, `input`, `assertion`, `budget` | Check the bot setup and rules at the reported `tick`. From `rooms`, `config` names a game setting that [private rooms](rooms.md#use-the-sdk) refuse. |
| 1 | `mutation` | Copy the state or inputs before the change. See `reason`, `target` and `path`. |
| 1 | `repeatability` | The rules gave another result for the same inputs. Check the rules that write the field at `path` in the reported `tick`. At tick 0, check `initial()`. Look for clocks, unseeded randomness and variables outside the state. `simwren replay` uses the real clock and does not repeat steps, so it can pass for the same trace. The result never includes the values. |
| 1 | `project` | Use a project with a `createRoomHost` method for private rooms. For `dev --bots`, provide [one bot per slot](#play-against-the-projects-bots). |
| 1 | `assets` | Correct the field at `path` in `assets.json` or add the missing file. `check` and `screenshot` also report this code. See [game assets](sdk-media.md#game-assets). |
| 1 | `listen`, `host` | Try `--port 0` or check game initialization and public assets. |

## Capture a player's view

Use a trusted game. The command runs the same compiler and project as `dev`, starts its own fresh room on an ephemeral loopback port and opens one Chromium player. It takes no URL. Without `--trace`, the screenshot shows the first player's initial view, which may include a private hand. Keep images out of source control.

Install Playwright Core in the game directory and point `CHROME_PATH` at an existing Chrome or Chromium executable. This dependency is optional. The command does not download a browser. If you already installed Playwright's matching Chromium, you can omit `CHROME_PATH`.

<!-- guide: manual -->
```sh
npm install --save-dev playwright-core@^1.66
export CHROME_PATH=/path/to/chrome
./node_modules/.bin/simwren screenshot first.png --width 390 --height 844 --json
```

The default viewport is 1280 × 720 CSS pixels. Both dimensions must be whole numbers from 240 through 2560. A successful command exits 0 with `ok`, `file`, `width` and `height`. Choose a new path with a `.png` extension in an existing private directory on a file system that supports hard links. Output uses mode 0600 on Unix.

Usage errors exit 2. Build, project, asset list, browser, render and file errors exit 1. An invalid `assets.json` returns code `assets` before the host or Chromium starts. See `reason` and `nextStep` in the JSON result. If the page throws or logs an error, the command stops at once with code `screenshot`. stderr shows the message, file and line. The JSON result leaves them out, because they can hold private state. Allow 10 seconds for Chromium startup and 12 seconds for the page, its first WebSocket snapshot, fonts and capture. These limits do not sandbox or limit execution time for trusted project code. The browser blocks off-origin page requests and other WebSockets. Use local assets. A screenshot does not test a second player or prove that your controls work.

Capture uses a separate Node worker for the host. The browser permits one room connection and delivers just the first snapshot. Other local processes can still reach the host. The SDK connection emits a `simwren:draw` event on the window when your first draw callback completes. Return a promise if you need to decode assets or defer the draw. In play, [such draws can overlap](sdk-ui.md#browser-ui). For a custom connection, dispatch `window.dispatchEvent(new Event("simwren:draw"))` after the first complete draw. Do not wait for a second player or another tick. The CLI waits for the event, fonts and a paint. Client-side clocks and animations can still change the image.

### Capture a recorded tick

Add `--trace FILE` to draw a state from a recorded match instead of a new one. Use it to see a late state, the second player's view or a result screen without playing to that point.

<!-- guide: manual -->
```sh
./node_modules/.bin/simwren playtest --record match.json --json
./node_modules/.bin/simwren screenshot result.png --trace match.json --slot 1 --json
```

`--tick N` selects a tick from 0 to the last step (default the last). `--slot N` selects the player (default 0). The result adds `tick` and `slot`. The page receives one snapshot with every seat connected and only that player's view. No room starts and no rules step runs, so a trace from older rules still draws if the current client can read its state. To compare a drawing change, capture the same tick before and after the edit.

Effects that a client starts from the difference between two snapshots do not appear. The image can show a private hand. A trace for another game returns `unknown-game`. A file error returns the same codes as [`inspect`](sdk-cli.md#local-cli). A project that builds its own adapter returns `config` if `snapshot` is absent or returns another tick or player.

The starter ignores `first.png` and the `.screenshots/` directory. Choose a private location for other names.
