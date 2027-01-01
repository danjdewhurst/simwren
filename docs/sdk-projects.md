# Standalone games

[Reference](reference.md) · [Install the SDK](reference.md#use-the-sdk) · [Examples by task](examples.md) · [Local development](dev.md)

[Create a standalone game](#create-a-standalone-game) · [Solo game templates](#solo-game-templates) · [Run a trusted game project](#run-a-trusted-game-project) · [Publish from a project](#publish-from-a-project) · [Sweep many seeds](#sweep-many-seeds) · [Fuzz the rules](#fuzz-the-rules)

## Create a standalone game

Use Node.js 24 or 26 and npm. Run these commands in the directory that will contain the new game. No Simwren checkout or global installation is necessary.

<!-- guide: create -->
```sh
(
  set -e
  npx simwren create last-light --json
  cd last-light
  npm install
  npm run --silent check
  npm run --silent playtest -- --record match.json
  ./node_modules/.bin/simwren replay match.json --json
  ./node_modules/.bin/simwren inspect match.json --tick 1 --json
)
```

`npx simwren` can reuse a local or global executable. Replace `VERSION` in `npx simwren@VERSION create last-light --json` with the exact CLI version you want. An SDK from the npm registry writes a `simwren` dependency of `^VERSION` in the new `package.json`. An SDK from git writes its git spec. To keep the exact registry version in the generated game, run `npm install --save-exact simwren@VERSION` inside it with the same version in place of `VERSION`. For local archives, preserve the generated file dependency. npm also installs TypeScript 7 and Node types. With an SDK installed in a project, use `./node_modules/.bin/simwren create ../last-light --json`.

A global npm install also writes `^VERSION`, because npm keeps no record of the source of a global package. A global install of a local archive thus needs that version in the registry. Any other SDK copy, such as a checkout, a local directory or a local archive installed in a project, gives an absolute `file:` dependency on the copy you ran. `npx` with a local archive or directory fails, because npm can remove its temporary copy. Install the archive in a project first. For source builds, [set up a checkout](https://github.com/danjdewhurst/simwren/blob/main/CONTRIBUTING.md#set-up-a-checkout), then run `npm run --silent simwren -- create ../last-light --json`. Keep that checkout or installation in place. If it moves, update the path in the new project's `package.json` and run `npm install` again.

`create DIRECTORY [--layout responsive | --template NAME] [--json]` only writes files. Use a trusted, writable parent directory. Keep exclusive access until the command finishes. An existing directory, file or symbolic link fails with exit 1 and code `create`. Missing or extra arguments, an unknown layout or a repeated option exit 2. Success returns `ok`, the absolute `directory` and a `nextStep`. Use `create --help` for syntax.

The default starter uses a minimal HTML page. For a responsive canvas, two player labels, match scores, live status and touch controls, use `simwren create ../last-light --layout responsive`. This replaces only `index.html` and `client.ts`. Both layouts use the same rules, bots, dependencies and trace format.

In [Last Light](../templates/starter/README.md), take one or two lights per turn. The player who takes the last light wins. The two bots finish in seven ticks. Edit `game.ts` for rules, `simwren.ts` for bots and replay identity, and `client.ts` and `index.html` for controls and appearance.

From the new directory, run `npm run dev` and open the root page on port 3177 in two tabs. With `npm run dev -- --bots`, one tab is enough, because [your bots play the other seats](dev.md#play-against-the-projects-bots). Each saved edit rebuilds the game and reloads both tabs. A compile error names the file on the page until the next successful build. Open `/simwren-dev/debugger` to step through a trace and replay it with the current rules. Stop with Ctrl+C. Use `npm run --silent dev -- --port 0 --json` for a free port. See [local builds and matches](dev.md) for asset paths, compiler requirements and exit codes.

For [a private screenshot](dev.md#capture-a-players-view), install `playwright-core` in the new project and set `CHROME_PATH` to a local Chromium executable. Run `./node_modules/.bin/simwren screenshot first.png --json` there. From the SDK checkout, [test all three games in two browser contexts](https://github.com/danjdewhurst/simwren/blob/main/docs/testing.md#optional-browser-checks) with `npm run test:browser`.

## Solo game templates

With the [published SDK](reference.md#use-the-sdk) installed, run `./node_modules/.bin/simwren create ../my-game --template pick`. From a Simwren checkout, run `npm ci` and `npm run build` first. Then run `npm run simwren -- create ../my-game --template pick` and enter a menu number or genre. The picker writes prompts to stderr. For scripts, pass the genre directly. An unknown choice or a combination with `--layout` exits with code 2 before directory creation.

<!-- guide: checkout -->
```sh
npm run simwren -- create ../my-game --template platformer
cd ../my-game
npm install
npm run check
npm run playtest
npm run export
```

| Genre | Game | Objective | Keys |
| --- | --- | --- | --- |
| `platformer` | Sunset Skip | Cross three gaps to reach the flag. Jump from each edge. | A/D step left/right, W jumps three tiles forward |
| `rpg` | Vault of Thorns | Defeat two guardians. Guard against 6 damage and gain a level after the first fight. | A strikes, S guards, D drinks your tonic |
| `shooter` | Orbit Patrol | Clear all five lanes before the drones land. Each action uses one of 14 moves. | A/D move left/right, F fires |
| `survival` | Frostwatch | Keep food and heat above zero for 12 hours. Every third hour costs two heat. | F catches fish, C chops wood, S feeds the fire |

Tap the buttons or use the keys. R resets the game. Each tick lasts 100 ms and uses the last valid action. Wait for a jump to finish before the next step. The other games wait for each choice.

Use `npm run dev` for live edits with one local player. Open the reported page in one tab only. The SDK runs the rules on the server and checks the bot route against a replay. Each game imports only the core types, project helper and browser connection. The original Canvas art ships under the SDK's MIT licence.

Change the rules and solution in `game.ts`, increment the rules revision in `simwren.ts` and edit the pixel patterns in `client.ts`. The generated README explains how to add an action. After each change, run `npm run check` and `npm run export`. The export replaces `dist/play.html`. Copy that file alone and open it directly in a modern browser with import map support. It embeds the game, art, controls, local tick loop and licence. No SDK, network or server is necessary for play. The offline file has no shared scores or multiplayer authority.

The import map of each game includes the same browser modules as [`simwren dev`](dev.md) serves, so `client.ts` can import `tone` from `simwren/audio` or `findRoute` from `simwren/level`. The export embeds each SDK module and each module of your own that `client.ts` or `game.ts` imports, such as `simwren/random` or `rules/motion.ts`. It exits with code 1 and names the file and the import if it cannot embed one. The previous `dist/play.html` stays. These imports cannot go in the file:

- Another package, a Node built-in, `simwren.ts`, or a module of your own that only `import()` names.
- An SDK module that loads other modules, such as the 3D level modules.
- An SDK module that needs a server: `simwren/assets`, `simwren/rooms` and `simwren/voice`. Without `simwren/assets`, use `tone()` for sound and draw the art in code.

A project from an earlier SDK keeps its own `index.html` and `export.mjs`. To get this behaviour, create a new project with the same template and copy both files. Then repeat your edits to `index.html`.

## Run a trusted game project

In the directory that contains your ESM `package.json`, create `simwren.ts`. Export a single project as the default. This counter example expects a public game with two slots, numeric state and commands of 1. See the [private game example](https://github.com/danjdewhurst/simwren/blob/main/test/consumer/simwren.ts) for a different bot view type.

<!-- guide: project -->
```ts
import { defineProject } from "simwren/project";
import { game } from "./game.ts";

export default defineProject(game, {
  gameId: "counter",
  rulesRevision: "1",
  bots: [() => 1, () => 1],
  maxTicks: 20,
  done: score => score >= 10,
  report: score => ({ score }),
});
```

Use the locally installed executable from the game directory. These commands take the game from the project. The checkout's separate example CLI still accepts `--game` and `--seed`.

<!-- guide: counter -->
```sh
./node_modules/.bin/simwren --help
./node_modules/.bin/simwren playtest --record match.json --json
./node_modules/.bin/simwren replay match.json --json
./node_modules/.bin/simwren inspect match.json --tick 1 --json
```

Use only trusted projects. Playtest, replay, retest, sweep and fuzz import `simwren.ts` with your user permissions. Node strips types, so use erasable syntax and explicit `.ts` imports. Help and inspection do not load the project. The CLI never selects a module path from trace contents. The entry point sends console output from project code to stderr. If project code throws, stderr also shows [the message and project line](dev.md#failures). Reserve stdout for the CLI. Keep reports, logs and traces private.

Create a private directory outside the repository with `trace_dir=$(mktemp -d)`. To diagnose a failed match, run `./node_modules/.bin/simwren playtest --record-failure "$trace_dir/failure.json" --json` with a fresh path. The command still exits 1 on failure. If `traceRecorded` is true, use `./node_modules/.bin/simwren inspect "$trace_dir/failure.json" --tick N --json` with the tick from `nextStep`. If the rules threw or refused a command, the trace ends before that tick, so `retest` cannot repeat the failure. Run a fresh playtest after the fix. Keep the trace and CLI output private. See [failure capture and replay](sdk-cli.md#local-cli) for file limits and error fields.

To verify an assertion fix, run `./node_modules/.bin/simwren retest "$trace_dir/failure.json" --json` before and after the edit. First confirm the original assertion fails at the expected tick. The trace does not store the failure message. Keep the same assertion in place while you change the rules.

`project.retest(trace)` starts from the current initial state and runs the current `invariant` and `check` at tick zero and after each recorded frame. It validates commands against the current state and ignores recorded state differences, bots, `done` and the tick budget. A pass (`ok: true` and `ticks`) covers only this input sequence. Run a fresh playtest to check for stalls.

For a stalled playtest, run `./node_modules/.bin/simwren retest "$trace_dir/failure.json" --require-done --json` before and after the fix. This mode calls `project.retestCompletion(trace)`. At tick zero and after each legal frame, it runs any project assertion before `done`. It stops at the first completion and returns `ok: true` with that tick in `ticks`. If the match still has no result after the last frame, the CLI exits 1 with `code: "incomplete"` and the last `tick`.

The recorded inputs set the limit. The current bots and tick budget have no effect. This mode needs no `check` callback. Run a fresh playtest as well to verify the current bots and budget.

Add `--invariant` to run the `invariant` but not the `check`. Use it for a trace from [`fuzz`](#fuzz-the-rules), because that match leaves the route of the bots. A `check` for that route can fail even after a correct fix. The trace can go on after `done` returns true. Retest plays those steps too, but does not run the `invariant` there. The SDK call is `project.retestInvariant(trace)`. You can combine the flag with `--require-done`, or pass `{ requireDone: true }` to the SDK call. A project from an SDK without this call fails with `config`.

The CLI exits 1 on the first failed assertion (`assertion`, `tick`, `reason`) or rejected frame (`input`, `tick`, `slot`, with `null` for a width mismatch). A correct fix can cause `input`: if the new rules refuse the recorded command on purpose, for example through `legal`, retest stops at that frame. Check such a fix with a fresh playtest or fuzz run instead. Use a trace from the same game. Default retest requires a project `check` or `invariant` callback. With `--invariant`, retest requires an `invariant` and fails with `config` without one. Retest rejects restored saves because their initial state comes from the trace.

The SDK returns `result`, `trace` and `summary` from `project.playtest()`. The CLI returns the summary with `ok`, `gameId`, `ticks`, `repeatable` and optional JSON `report`. Supply one bot per slot. An optional `check(state, tick)` returns an assertion failure message or undefined. A callback that changes the existing state or a command fails with code `mutation`, a `target` and a `path`. A playtest also checks what a live room needs. See [check without a browser](dev.md#check-without-a-browser). `runBots` from `simwren/testing` skips these checks. All of them pass a command through `accepts`, `normalizeInput` and `legal` as a live room does, and the trace stores the normalized command. The tick budget limits simulation steps, not the execution time of trusted code. Use a deterministic initial state. The SDK checks every replay step. A different game's trace fails with `unknown-game` in the CLI or `RangeError` in `project.replay(trace)`.

### Publish from a project

Run these commands of the installed CLI from the project directory. Add `--json` for one result on stdout. Keep each receipt private, because it contains the private link.

| Command | Use |
| --- | --- |
| `target add` and `target doctor` | [Register and check a prepared host](deploy.md#check-a-publishing-target). |
| `target setup` | [Preview or approve a dedicated host installation](deploy.md#set-up-a-publishing-target). |
| `target stage` | [Build an inactive image over SSH](deploy.md#stage-a-standalone-candidate). |
| `publish --target NAME` | [Publish a new private game](deploy.md#publish-a-new-private-game). Add `--update RECEIPT` to [replace an empty game](deploy.md#update-a-private-game) at the same link. |
| `publish --target NAME --studio game.tar` | [Publish a trusted Studio game](deploy.md#publish-a-studio-game). Include `--studio` with the new archive on each update. |
| `status` | Show the current release and room counts without the link. |
| `logs` | [Show recent game events](deploy.md#diagnose-a-private-game). Use `--release SHA256` to require the current digest and `--limit` for 1 to 100 lines. |
| `releases` and `rollback --target NAME --to SHA256 --confirm RECEIPT` | [Select a retained image](deploy.md#roll-back-a-private-game) and switch an empty game at the same link. The list omits grants. The rollback result is a new receipt. |
| `unpublish --target NAME --confirm RECEIPT` | [Remove an empty game](deploy.md#remove-a-private-game). [Managed local saves](deploy.md#publish-with-player-saves) survive removal. |

## Sweep many seeds

A project plays one fixed start. If your game deals cards or places tiles at random, add `start(seed)` to the project settings. Return the initial state for an unsigned 32-bit seed. The same seed must always give the same state.

<!-- guide: fragment -->
```ts
export default defineProject(game, {
  // ...the settings above
  start: seed => ({ ...game.initial(), random: seed }),
});
```

This setting does not change `dev`, `rooms` or a deployment. Their matches still start from `initial()`, so every room gets the same deal. To deal each room at random, [replace `initial()` for the live hosts](agent-guide.md#give-each-live-match-a-random-start).

`simwren sweep [--runs N] [--seed N] [--json]` then plays the project's bots on consecutive seeds. The defaults are 100 runs from seed 1. Use 1–10000 runs. Each match uses the normal playtest with its `invariant`, `check`, tick budget and replay.

| Field | Content |
| --- | --- |
| `seed`, `runs`, `passed` | The first seed, the number of matches and the number that passed. |
| `ticks` | `min`, `mean` and `max` length of the passed matches, or `null` if none passed. |
| `report` | A summary of each field of the project's `report` over the passed matches. A field that is always a number gives `min`, `mean` and `max`. Other fields give a count for each value, such as `{ "won": 98, "lost": 2 }`. The sweep omits a field with an object, a list, a text longer than 64 characters or more than 20 different values. It reads the first 50 fields. |
| `failures` | The first 20 failures with `seed`, `code`, `tick` and `reason`. The code `input` adds the `slot` and short `command` of the refused command. `exception` means that the project threw. Its tick is `null` if that was before or after the match. `repeatability` means that the replay or a repeated step differed. Its `tick` and `reason` name the first tick and field that changed. |

Any failure exits 1 with the `code` of the first one. `nextStep` names the command that repeats it, such as `playtest --seed 7 --record-failure FILE`. That command saves the trace of the failed match. The sweep itself keeps no traces, so its memory does not grow with the number of runs.

`playtest`, `replay` and `retest` accept the same `--seed N`. The local CLI saves the seed in `projectSeed` on both `--record` and `--record-failure` traces. `replay` and `retest` use it automatically and reject a conflicting `--seed`. For older traces without this field, repeat the original `--seed`. If the starting state differs, `replay` fails at tick 0 with code `initial`. `retest` then checks another match and adds a `note`, or a hint in `nextStep` if it fails. A project without `start` rejects `sweep` and `--seed` with code `config`.

In the SDK, use the same seeded project for replay and retest. `project.sweep({ seed, runs })` returns the report. `project.seeded(seed)` returns the same project with that start for all its calls, including `fuzz`. Its `createHost` and `createRoomHost` start every round and room from that seed, so use them to look at one deal and not for public play. Rules that start the next round themselves keep the seed if they call `this.initial()` in a plain game object. A class instance, a game made with `Object.create(rules)`, or a call such as `game.initial()`, uses the original start. Both methods are absent without `start`. All other commands and calls still use the game's `initial`.

Keep bots pure. One process plays all seeds, so a bot with module state can carry it from one match to the next. A sweep measures one set of bots. To compare two strategies in both seats, use [balance](balance.md). See [Thornwall](https://github.com/danjdewhurst/simwren/blob/main/examples/thornwall/match.ts) and [Burrowbound](https://github.com/danjdewhurst/simwren/blob/main/examples/burrowbound/match.ts).

## Fuzz the rules

A playtest covers only what the bots do. `fuzz` plays the same bots in many disturbed matches and looks for a defect in the rules. It lets some players go idle, drops commands, repeats earlier commands, sends one player's command from another slot and changes single values as a modified client could. It then removes frames and commands from the failing match while the same defect remains. Two failures with the same callback and message, apart from numbers, count as the same defect.

<!-- guide: counter -->
```sh
./node_modules/.bin/simwren fuzz --json
```

Add an `invariant(state, tick)` to the project settings to state what must hold in every legal match. Return a failure message or undefined. For example, no score is negative or the deck always has 52 cards. `playtest`, `check` and `retest` run it before the project's `check`. `fuzz` runs `invariant` but not `check`, because a check can describe the route of the bots.

Fuzz only finds commands that resemble those of the bots. Add `commands(view, slot)` to the settings to list other commands that a player could send from that view, such as `commands: () => ["ready", { sell: 3 }]`. See [Thornwall](https://github.com/danjdewhurst/simwren/blob/main/examples/thornwall/match.ts) for a list that depends on the view.

The list can include commands that `legal` refuses. Fuzz reads the first 1000 items and takes one third of its altered commands from them. A success then adds `commands`, with `accepted` and `refused` counts for each label. The label of a string command is its first 64 characters. An object uses its sorted keys, such as `sell`, and any other value uses its JSON type. Look for a listed label with `accepted: 0`. The rules never carried out that action. A label is absent if fuzz never read the list while it was there, so use more runs. The report keeps 50 labels and sets `commandsTruncated: true` if there are more. Without this setting, the report has no counts.

| Code | Defect |
| --- | --- |
| `assertion` | `invariant` returned a message, or `done` returned true before the first step. |
| `exception` | `initial`, `accepts`, `legal`, `normalizeInput`, `view`, `step`, `cadence.urgent`, `done`, `invariant` or `commands` threw. In a live room, one player could end the match this way, except through `invariant` or `commands`. |
| `mutation` | A callback changed the existing state or a command. |
| `repeatability` | `step` gave two results for the same state and inputs. The second call sees another clock. After each match, fuzz also repeats some earlier steps, so a variable that keeps the last command fails here. The trace then holds the whole match. |
| `state` | `step`, `initial` or `normalizeInput` returned a value that JSON cannot store, such as `NaN`. Also `view` returned data that JSON drops or changes, or `commands` returned such an item or no array. Also a command that the rules accept is [too large for a live room](agent-guide.md#change-the-game), or the state holds one object in two places and `step` edits it. |

A failure exits 1 with `reason`, the failing `tick` and `inputs` of the short match, the `run` and the tick where fuzz first found it (`foundAt`). Add `--record-failure FILE` to save the short match as a private trace. For a failed `invariant`, use `retest FILE --invariant` before and after the fix. The flag skips the `check`, as `fuzz` does. If the fix makes the rules refuse the command, `retest` fails with code `input`, so rely on the repeated fuzz run. A failure in `view`, `done` or `invariant` also keeps the failing state in the trace. For a failure in `accepts`, `legal`, `normalizeInput`, `step` or `commands` the trace stops before the failing tick, so read `inputs` in the report. Fuzz does not shorten a match that failed in `commands`. Without a valid initial state there is no trace, so the CLI reports `traceRecorded: false` and the SDK returns `trace: null`. The output and trace can contain hidden state.

The defaults are `--runs 100 --seed 1`. The same rules, bots, seed and runs give the same report. Fuzz calls `initial` once and starts every match from a fresh copy of that state. Its seed changes the disturbance and never the deal. After a fix, repeat the seed with at least the same number of runs. Try other seeds for more coverage. Success returns `runs`, total `ticks` and the number of `finished` matches. Each run ends when `done` returns true or at `maxTicks`. A live room keeps stepping after the end, so fuzz then plays 10 more ticks without the `invariant`. If `commands` fails there, fuzz uses an empty list. The totals leave these ticks out, but the command counts and a failing `tick` can include them. An unfinished match, a bot that throws and a refused command are not defects.

`project.fuzz({ runs, seed })` returns the same report with the `trace`. A pass does not prove that the rules are correct. It does not test disconnects, saves, command batches, later rounds that start more than 10 ticks after `done` or a rule that never returns. Fuzz calls `initial` once, so only a playtest finds a start that changes. Neither finds a clock function that a module copied when it loaded, such as `const { now } = Date`.
