# Playtests and replay

[Reference](reference.md) · [Install the SDK](reference.md#use-the-sdk) · [Examples by task](examples.md) · [Capture live matches](capture.md)

[Explore a level](#explore-a-level) · [Agent workflow](#agent-workflow) · [Local CLI](#local-cli)

## Explore a level

Use `explore(game, plan)` from `simwren/testing` with a deterministic public `Game`. The [Studio example](https://github.com/danjdewhurst/simwren/blob/main/examples/studio/explore.ts) supplies a typed `Exploration<State, Input>`. Run `node examples/studio/playtest.ts` from the checkout for four JSON results. No browser or server is required.

- Set `seed` to an unsigned 32-bit integer. Set `maxActions` and `timeLimitMs` to non-negative safe integers. Zero permits the initial checks only. The runner checks elapsed wall time between expansions and frame attempts. It cannot interrupt synchronous callbacks. Use an ample time limit for repeatable results.
- Supply a non-empty array of `objectives` with unique nonblank names and a `progress(state)` function for each. Return a finite number from 0 to 1. The runner expands states by frame count, then higher total progress, then seeded tie order. It checks each child immediately in candidate order. It stops when all objectives equal 1 in one state (`complete`) or the optional `check(state)` returns a defect reason instead of undefined (`defect`). Checks take precedence at each state, including the initial state.
- Return area names from `areas(state)` and an ordered array of possible simultaneous frames from `candidates(state)`. Each attempt costs one action, even a duplicate or rejected frame. Use one command or null per slot. The runner skips frames with missing or rejected commands and checks legality against the pre-step state. Invalid limits, objectives or frame widths throw. Use lossless JSON for states and commands, as for traces. Equal serialized states must have the same future behaviour. Keep callbacks pure, return fresh states and treat frames and area arrays as immutable.
- The report counts `actions` and distinct `states` by JSON serialization. `visited` lists unique areas in discovery order. `stuck` records depth and areas where no proposed legal frame changed state. A cycle need not have a stuck state. Memory grows with the explored states and retained paths.
- `frames` and `progress` describe the first terminal route or the best partial route. Replay with `simulate(game, report.frames)` from `simwren` and repeat the same check. A defect route has minimum length among the supplied choices. Only `defect` proves a violated assertion. Neither `action-limit` nor `time-limit` nor an empty frontier (`exhausted`) proves an unreachable goal in the full game.

With seed 138 the solo player toggles a switch. In co-op the second player holds a trigger while the first crosses the door. Both routes reach the checkpoint and turn toward the gem in 30 frames. The fixed bot moves right with the other slot idle for the same action count. Exploration visits 11 versus 8 rounded cells solo and 14 versus 4 in co-op. A mismatched door channel produces a six-frame defect in each mode.

## Agent workflow

1. Edit [the rules](https://github.com/danjdewhurst/simwren/blob/main/examples/seed-dash/game.ts). The browser only submits a target tile. The server assigns the slot and calculates movement and scores.
2. Run `npm run --silent playtest`. The command emits one JSON object and exits with a failure code if the match stalls or any state differs on replay.
3. Run `npm run check` to check lint and formatting, compile, test the simulation and WebSocket room, and repeat the bot match. Restart the example after edits.

The default bots produce this result. Slots start at zero.

<!-- guide: output -->
```json
{"ok":true,"repeatable":true,"ticks":51,"winner":0,"scores":[5,1]}
```

## Local CLI

Use `publish --target NAME --studio game.tar` for a [trusted Studio game](deploy.md#publish-a-studio-game). Include `--studio` with the new archive on each Studio update.

Use `publish --target NAME` to [publish a new private game](deploy.md#publish-a-new-private-game). Keep the JSON receipt private. Use [publish --update](deploy.md#update-a-private-game) with the receipt to replace an empty game at the same link. Use `status` for room counts without the link. Use [unpublish --confirm](deploy.md#remove-a-private-game) with the current receipt to remove the game. [Managed local saves](deploy.md#publish-with-player-saves) survive removal. Updates stop the writer while copying and validating progress.

Use [`logs`](deploy.md#diagnose-a-private-game) for recent startup, admission, room and shutdown events. Use `--release SHA256` to require the current digest and `--limit` to select 1 to 100 recent lines.

Use [`releases` and `rollback`](deploy.md#roll-back-a-private-game) to select a retained private image and switch an empty game at the same URL. The list omits grants. The rollback result contains a private link.

Use `target setup` to [preview or approve a dedicated host installation](deploy.md#set-up-a-publishing-target). Use `target add` and `target doctor` to [register and check a prepared publishing host](deploy.md#check-a-publishing-target) from the project directory.

After `npm ci`, run `npm run --silent simwren -- --help` from the repository root. Append `--json` for one JSON object on stdout. The npm separator passes arguments to Simwren. No global installation or build is necessary. To let a phone in the same network join `rooms`, see [Play on a phone](rooms.md#play-on-a-phone). `help` and `-h` print the same list. `version`, `--version` and `-v` print the SDK version, or `{"ok":true,"version":"…"}` with `--json`.

Record a reference match before you edit the rules. After the edit, replay the same file and inspect the first tick that differs. This example uses tick 12. Each command runs in a fresh process. Use `help COMMAND` or `COMMAND --help` for its syntax.

<!-- guide: checkout -->
```sh
npm run --silent simwren -- playtest --record match.json --json
npm run --silent simwren -- replay match.json --json
npm run --silent simwren -- inspect match.json --tick 12 --json
npm run --silent simwren -- inspect match.json --path '$.birds[0].score' --json
```

Seed Dash is the default game. `playtest` and `playtest --game seed-dash` run the bots for up to 500 ticks. The summary matches `npm run --silent playtest` above. `repeatable` checks tick 0 and every step. A mismatch exits with code 1. The npm script reports the first mismatch on stderr. The CLI returns `repeatability` with the tick and reason in JSON mode.

For [Tide Call](https://github.com/danjdewhurst/simwren/blob/main/examples/tide-call/README.md), save the trace in a private directory that Git ignores. Use a trusted parent directory that other users cannot replace. The command below does not change permissions on existing directories.

<!-- guide: checkout -->
```sh
(umask 077 && mkdir -p .simwren/traces)
npm run --silent simwren -- playtest --game tide-call --seed port --record .simwren/traces/port.json --json
npm run --silent simwren -- replay .simwren/traces/port.json --json
npm run --silent simwren -- inspect .simwren/traces/port.json --tick 2 --json
```

Tide Call bots play five rounds in five ticks. The optional `--seed` takes 1–64 case-sensitive ASCII letters, digits, underscores or hyphens. Use `--seed=-port` for a seed that starts with a dash. The default is `harbour`. The same seed reproduces the deal. The summary includes the seed, and `repeatable` checks every tick. The seed `port` gives this result.

<!-- guide: output -->
```json
{"ok":true,"repeatable":true,"seed":"port","ticks":5,"scores":[3,2],"winner":0}
```

Keep traces and command output private. Tide Call traces include both hands, pending choices and the seed.

- `playtest --record FILE` saves a successful match as a version 1 trace. Choose a new path in an existing directory. The command creates the file with Unix mode `0600` and refuses to overwrite it. Publication requires hard link support. Git ignores the example path `/match.json`.
- `playtest --record-failure FILE` saves a private version 1 trace of a failed match. This covers the codes `budget`, `assertion`, `input`, `mutation` and `repeatability`. It also covers `game` if a project made with `defineProject` threw during its match. The same file rules apply. Use a trusted directory with a stable path for all traces. If you use both options, choose distinct files. The CLI does not check for aliases. If both paths name the same new file, either outcome can create it. A match that passes or never starts leaves the failure path untouched.
- The trace contains the initial state and all completed steps. For `budget` and `assertion` they include the failure tick. If a command was refused, the rules threw or a callback changed data, the trace usually ends one tick earlier. `nextStep` names the last recorded tick. At tick 0 the trace has no steps. Keep the CLI result with the trace. Replay checks the recorded states and does not run bot assertions or enforce the tick budget.
- The command still exits 1 with the original `code`, `tick` and `reason`. With the option, a failure other than `usage` also has `traceRecorded`. It is `true` after a save. It is `false` if there was no match to save, or if the save failed. A failed save adds a nested `traceError` with code `write`.
- A refused bot command (`input`) gives its `tick`, `slot` and `command`, the first 200 characters of the command as JSON text. A value that JSON cannot store appears as `"<NaN>"` or `"<undefined>"`. If the rules, a bot or a check throws, the code stays `game` and `tick` names the tick. `check` gives the same facts.
- `replay` selects the rules by `gameId` (`seed-dash`, `tide-call`, `burrow` or `lantern-yard`) and checks the initial state and every step. For Tide Call, it reconstructs the deal from `initialState.seed`. Success returns `ticks`, `recordedRulesRevision` and the current `rulesRevision`. A revision change alone is allowed. The first state mismatch returns both revisions, `code` (`initial` or `divergence`), `tick`, `inputs`, a state-relative `path` such as `$.birds[0].score`, `expected` and `actual`. An absent field has value `null` and `missing` names the absent side. A rejected frame returns `code: "input"`, the revisions, `tick`, `inputs` and the zero-based `slot` (`null` for an incorrect frame width).
- `inspect` reads `tick`, `inputs` and `expectedState` from the trace without loading the game. Use a decimal integer from 0 through the number of steps. Tick 0 has the initial state and `inputs: null`. Tick `n` from 1 has the frame and resulting state at `steps[n - 1]`. Inputs follow slot order. A `null` slot means no new command. Trace ticks continue across round resets.
- `inspect FILE --tick N --changes` replaces the full state with `changes`, the fields that differ from tick `N - 1`. Each entry has a `path`, `before` and `after`. An absent side is `null` and `missing` names it. Tick 0 has no changes. The list stops at 200 entries and `changesTruncated: true` marks a longer one.
- `inspect FILE --path PATH` finds when one value changed. Use a path in the format of replay, such as `'$.birds[0].score'`, `'$["odd key"]'` or `'$'` for the whole state, and quote it for the shell. `points` holds the value at the first tick, then each `tick` where it changed, with the `inputs` of that tick and the new `value`. `missing: true` marks a state without the field. Add `--from N` or `--to N` for an inclusive range. The list stops at 200 points. If `truncated: true` appears, continue with `--from` and the last tick returned. A path that no state in the range has exits 2.

For a standalone project, [`fuzz`](sdk-projects.md#fuzz-the-rules) looks for rule defects that the bots do not reach. [`sweep`](sdk-projects.md#sweep-many-seeds) plays the bots on many seeds.

Trace files can contain up to 16 MiB, including the final newline. Both trace readers require a regular UTF-8 JSON file. Use the file directly instead of a symbolic link.

| Exit | Meaning | JSON fields |
| --- | --- | --- |
| 0 | Success | `ok: true` and the result, such as `help` |
| 1 | Operation failed | `ok: false`, a stable `code`, `reason` and `nextStep` |
| 2 | Invalid usage | The same error fields with `code: "usage"` |

Invalid arguments exit 2. The reason names an unknown command or option and suggests a name if one is clearly close. It escapes control characters, shortens a long word and omits the value after `=`. Other invalid arguments include an unknown `--game`, a seed for Seed Dash, an invalid `--seed` and an invalid or out-of-range tick.

A missing or invalid Tide Call seed in a trace makes replay exit 1 with code `trace` and path `$.initialState.seed`. Inspection still works. File errors (`read`, `write`), invalid JSON (`json`), malformed or unsupported traces (`trace`), unknown trace game IDs (`unknown-game`) and replay mismatches exit 1. A stalled match (`budget`), changed replay state (`repeatability`), an edit to existing state or inputs in a `defineProject` game (`mutation`) or failed game module (`game`) also exits 1.

Errors produce a human diagnostic on stderr. Without `--json`, failures leave stdout empty. Use `./` before a filename that starts with a dash.
