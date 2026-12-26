# Test strategy

Use the smallest test that can reproduce the problem. Add a boundary test when data passes between components. Keep a regression test for each fix.

[Fast local check](#fast-local-check) · [Current checks](#current-checks) · [Coverage by change](#choose-coverage-by-change) · [Optional browser checks](#optional-browser-checks) · [Evidence archive](archive/README.md)

## Fast local check

After `npm ci`, run `npm run check:fast` at the checkout root. It runs Biome lint, the strict TypeScript build and the game, replay and host tests. The build emits files in `dist/` so host tests can serve browser assets even on a fresh checkout. Each stage stops on failure.

To replace the default selection, pass one or more test files after `--`. For example, run `npm run check:fast -- test/hosts.test.ts test/server.test.ts`. Use explicit paths to top-level `test/*.test.ts` files with ASCII letters, digits, dots, hyphens or underscores in the filename. Each file runs separately in order until the first failure. The [runner](../test/fast.ts) rejects missing files and Node options.

Use this command between edits. It skips the format check, other tests and the standalone playtest. Run `npm run check` before every handoff.

### Find and rerun tests

From the checkout root, use `node test/ci-shard.ts --list` to get a JSON array of files and their one-based CI shard numbers. It uses the CI file list, including benchmark tests. It needs no build and runs no tests.

1. Narrow the list with `node test/ci-shard.ts --list replay`. Each entry has the form `{"file":"test/replay.test.ts","shard":8}`. Assignments can change as files and timings change.
2. Run `npm run build` after source edits to refresh compiled assets.
3. Run `node test/ci-shard.ts --match replay` to execute the same selection. Both commands use a case-sensitive literal substring of the checkout-relative path with forward slashes. An empty result gives `[]` for a list. A missing, empty or unmatched run filter exits with status 2.

For a failed run, look for the `Rerun: node --test …` line below the timings. It lists failed files once each and preserves an explicit concurrency limit. Paths with shell punctuation or spaces appear as a JSON list instead. Run it from the same checkout with the same build. The direct retry does not set the runner’s compiler limits or cache. Repeat the original command for failures that depend on its environment or scheduling.

On a busy machine, use `SIMWREN_TEST_CONCURRENCY=2 npm run check` to run at most two test files at once. This positive integer also applies to a shard or a filtered run. It does not limit processes started inside a test. The default remains 1.5 times Node’s available parallelism, rounded up.

## Current checks

See the [Studio workflow benchmark](benchmark/studio.md) for reproducible browser trials and separate human or agent results.

Run `npm ci` once per clean checkout and `npm run check` before handoff. The [CI workflow](../.github/workflows/ci.yml) runs the full suite on both Node.js 24 and 26 for pull requests and pushes to main. Each version splits the test files across parallel shards. Each shard builds the checkout with `node build.mjs --shard`, which emits the same SDK and examples without library checks or test output. Node runs the tests from source. The last shard runs the guide tests, so it also fetches the screenshots.

The **Types, lint and data** job runs everything that does not depend on the Node version: the full TypeScript check, lint, format check, standalone playtest and benchmark data checks. It installs with `npm ci`. The **Private publishing** job also uses `npm ci`. It installs a new SDK tarball and runs the [private publishing trial](trials/agent-publishing.md#repeatable-ci-trial) on a disposable Linux worker. It also checks [returning players](trials/persistent-publishing.md) after update, failed startup and republication. The remaining jobs use [a faster installer](../test/ci-install.ts) for fresh hosted runners. It downloads the packages of `package-lock.json` for the platform in parallel, checks each SHA-512 integrity and omits Biome. It runs no install scripts.

After a build, use `node test/ci-shard.ts 1` to reproduce the first job’s tests. Replace 1 with another shard number or omit it to run every file, as `npm test` does. The [shard script](../test/ci-shard.ts) holds the measured seconds of the longer files. It gives each file, longest first, to the job with the least work. New files automatically enter the suite and count as one second. Each run ends with its longest files, so copy those values when one job takes much longer than the others. The [matrix test](../test/ci.test.ts) checks that each Node version assigns each file to one shard. Synthetic socket tests scale server and client delays to one fifth, except that the Chord probe still waits 650 ms for a stale command. The study evaluator uses the original delays. Each run uses a temporary Node compile cache for child processes and limits the native TypeScript compiler to two threads. Set `GOMAXPROCS` to change the limit. Short compiler runs defer garbage collection until they approach a soft memory limit of 1 GiB per process. Set `GOMEMLIMIT` to change that limit or `GOGC=100` to restore regular collection.

A separate [browser smoke test](#browser-smoke-test) checks Last Light in Chrome. CI also runs regression tests and verifies the recorded data for the [author time](benchmark/effort/protocol.md#record-format), [starter layout](benchmark/layout/README.md) and [reuse prompt](benchmark/reuse/README.md) studies. These checks use synthetic inputs and local sockets. They need no browser or author sessions.

The PostgreSQL job runs the [save store](../test/postgres.test.ts), [room database](../test/pg-rooms.test.ts) and [persistent host](../test/persistent.test.ts) tests against PostgreSQL 17. The other jobs skip the tests that need a database. In this job a missing database is a failure. Run the same tests after a change to the PostgreSQL adapters. They create their own schemas and one role, so use a disposable database. `pg` is not a dependency of the engine, so `--no-save` keeps it out of the manifest.

<!-- guide: privileged -->
```sh
docker run -d --rm --name simwren-postgres -e POSTGRES_PASSWORD=simwren -p 127.0.0.1:5432:5432 postgres:17-alpine
npm install --no-save pg@8.23.1
SIMWREN_TEST_POSTGRES_URL=postgres://postgres:simwren@127.0.0.1:5432/postgres node --test test/postgres.test.ts test/pg-rooms.test.ts test/persistent.test.ts
docker stop simwren-postgres
```

A new PR run cancels earlier first attempts for the same PR. Retries use the run ID so a retry of an old commit cannot cancel checks for the latest commit. Pushes to main and manual runs also use the run ID. All test shards, Types, lint and data, PostgreSQL and Last Light (Chrome) must pass on the latest commit before merge. A skipped job does not count as a pass. CI uses read-only repository permissions and fetches the public repository without credentials.

### CI runners

All jobs use fresh GitHub-hosted runners: `ubuntu-24.04-arm` for the shards and static checks and `ubuntu-24.04` for the browser and PostgreSQL jobs. The shared `gh-runner` host took two to three times as long for the same shard.

Keep **Require approval for all external contributors** enabled in Actions settings. Check that `gh api repos/danjdewhurst/simwren/actions/permissions/fork-pr-contributor-approval --jq .approval_policy` returns `all_external_contributors`. A PR can change its own workflow. Review every workflow and script before approval, including new commits. Never approve a fork run that targets a self-hosted runner or copy untrusted code to a repository branch. Labels route jobs and provide no access control.

CI no longer routes jobs to the two persistent `simwren-trusted` workers on `gh-runner`, which stay registered. They have separate unprivileged accounts, private temporary directories and restricted filesystem views. Each has a 3 GiB memory limit and a three-CPU quota. The service blocks private networks, carrier-grade NAT, link-local metadata and non-loopback IPv6. Local test sockets share host loopback. Jobs can reach the public internet and retain files under their own account, including runner state. Treat repository write access as trusted code execution. See [GitHub's self-hosted runner risks](https://docs.github.com/en/actions/reference/security/secure-use#hardening-for-self-hosted-runners).

To check a run, replace `RUN_ID` below. Confirm the event, source repository, PR author, labels and every job result. For a PR, replace PR_NUMBER with its number. Subtract job start from finish for duration. Only compare job start with run creation on the first attempt. Use the latest attempt’s run_started_at for a retry.

<!-- guide: privileged -->
```sh
gh api repos/danjdewhurst/simwren/actions/runs/RUN_ID --jq '[.event, .head_repository.full_name, .run_attempt, .created_at, .run_started_at]'
gh api repos/danjdewhurst/simwren/pulls/PR_NUMBER --jq '[.head.repo.full_name, .user.login]'
gh api repos/danjdewhurst/simwren/actions/runs/RUN_ID/jobs --jq '.jobs[] | [.name, .runner_name, .labels, .started_at, .completed_at, .conclusion]'
```

To use the persistent workers again, restore the route, the self-hosted checkout step, the full install on those workers and the matching tests together from the Git history. Obtain host approval before any runner stop. If trust is in doubt, remove the affected registration in repository settings, revoke exposed credentials and rebuild from clean files. Verify service restrictions and network filters before registration, then confirm every job on a fresh run.

| Command | What it verifies |
| --- | --- |
| `npm run lint` and `npm run format:check` | Biome lint errors, warnings and format changes in TypeScript and JSON |
| `npm run build` | Strict TypeScript compilation of the engine, examples and tests |
| `npm test` | Node tests in `test/*.test.ts` and the benchmark data tests, including real WebSocket clients |
| `npm run --silent playtest` | A bounded Seed Dash bot match and a replay check at tick 0 and every step |

`npm test` also runs the [prediction tests](../test/predict.test.ts). They compare the Seed Dash display with and without prediction under three simulated network profiles against fixed targets. Run `npm run --silent latency` for the full JSON report. See [prediction and smoothing](prediction.md#measure-seed-dash).

Run a single file with `node --test test/game.test.ts`. Put new test files directly under `test/` with the `.test.ts` suffix so CI discovers them. The [Seed Dash playtest regression](../test/seed-dash-match.test.ts) checks that both the npm script and CLI detect a score error at tick 12 even if it disappears at tick 13. The [capture tests](../test/capture.test.ts) also replay a two-client match after the host stops.

Run `npm run --silent regression` for a [replay fix review](regression.md) with a temporary score defect and an unaffected match.

## Choose coverage by change

| Change | Evidence to add |
| --- | --- |
| Simulation | Use explicit initial state and ordered frames. Run the same inputs twice. Compare the states, check that inputs stay unchanged, and cover null commands, invalid bounds, ties or resets as relevant. See [game tests](../test/game.test.ts). |
| Replay and capture | Round-trip a known-good, versioned fixture through JSON. Compare the initial state and each tick. Inject a temporary error that disappears by the end. Assert the first mismatch, field path, input, expected value and actual value. Cover malformed and unsupported files. |
| SDK and CLI | Test the SDK directly. Launch each command once in a new process with a temporary directory. Assert the exit code, parse stdout and check stderr separately. Run its other cases, such as invalid arguments, in the test process with `commandHere` from [cli-process.ts](../test/cli-process.ts). Verify that inspection works without rerunning game logic. |
| Multiplayer | Use an ephemeral port and actual clients. Check the messages each receives. Exercise slot ownership, invalid commands, simultaneous inputs, disconnects and room reset. Close sockets, timers and servers on failure too. Prefer mock timers to real waits for heartbeats and expiry. Wait for every server and client to close before the next test mocks a timer. See [room tests](../test/server.test.ts). |
| Browser or controls | Run the browser smoke test below. Record viewport, browser, action and observed outcome. Add automated coverage for recurring failures when a browser harness exists. |

## Report a turn in a private match

Enable local [capture](capture.md#find-a-reported-turn) for two simultaneous Seed Dash matches. Open **Room options** during the first game and copy the reference. Reload one player, play a second move and take another reference. The room ID must stay the same. End both games. Check the saved file for each room and inspect both reported ticks in the first file. The [capture regression](../test/capture.test.ts) compares the recorded states with the actual player snapshots. Keep the files and references private.

## Self-hosted alpha checks

The [host and CLI tests](../test/deploy.test.ts) run without Docker. They check the option parser, resource limits, origin policy, health route, startup match, a save store that cannot open, and events. With a fake Docker they check the volume of `--data`, the engine, image, port and container checks and the log of a failed container. On Linux they verify that a private control socket can pause new rooms while a guest joins and a player reconnects. The [staging test](../test/stage.test.ts) writes a game with `deploy --output`, starts the folder on a free loopback port and joins two clients. It also checks that existing paths stay unchanged and that bad settings stop the start. Run `npm run test:deploy` separately with a local Docker engine for both examples, a generated Last Light container with the four example assets and their cache headers, recovery after a dropped socket, port conflicts, a game that cannot initialize, room admission changes, redacted logs, graceful shutdown and restoration from the same image. It also checks that a [player save](../test/deploy-saves.ts) survives in a volume across two containers. The generated game also imports `simwren/physics` to prove that the image stages every public entry. CI does not run `npm run test:deploy`, so the [package test](../test/package.test.ts) also imports each public entry from the staged files. See the [deployment guide](deploy.md) for prerequisites and the two-device acceptance check.

The [verification tests](../test/verify.test.ts) exercise real room connections, operator isolation, timeout, cancellation and network failures. The [Docker exercise](../test/verify-deploy.ts) runs the CLI against Seed Dash while a second match stays active. With `CHROME_PATH` set, `npm run test:deploy` opens the private card, decodes the QR image and uses desktop and touch Chromium sessions. Without that variable it uses two WebSocket clients and prints a notice that it skipped the browser decode check for the container assets. Use the [two-device procedure](deploy.md#verify-a-game-on-two-devices) for physical hardware.

## Browser smoke test

CI builds the SDK and installs Chrome in parallel before the [Last Light smoke test](../test/browser-smoke.ts) on Node 24. To repeat it after `npm ci`, leave `CHROME_PATH` and `CHROME` unset and run `./node_modules/.bin/playwright-core install --only-shell chromium`, then `npm run test:smoke`. The lockfile pins Playwright and its Chrome Headless Shell revision. For other local browsers see [executable selection](#optional-browser-checks).

Two isolated pages join the generated minimal starter. Player 1 clicks **Take 2**. The test checks the outgoing command, compares the two WebSocket states at game step 1 and verifies that both pages show nine lights and pass control to Player 2. CI allows five minutes for setup and execution, with a two-minute limit on the smoke test alone. A local Node 24 run took 3.6 seconds including the build, excluding setup.

If the check fails, use the last phase and failed selector or assertion in the job log. For a launch failure, repeat the browser install and check system libraries. For a move failure, check the starter button handler and the server rules. The job uploads no screenshots, traces or artifacts.

Use the [full browser suite](#optional-browser-checks) for responsive controls, complete matches, rematches and reconnects. Check real touch, assistive technology and [two-device access](deploy.md#verify-a-game-on-two-devices) separately.

### Manual Seed Dash check

Use `npm start` and the [example instructions](sdk-demos.md#try-seed-dash). Restart after edits.

1. Open one client. Check that solo practice draws the field and accepts a pointer or touch command. Then use only the keyboard: press Tab to focus the board, move the cursor with the arrow keys and press Enter. The bird must go to the marked tile.
2. Join with a second client. Verify distinct slots and a fresh round. Move one player to a seed. Both clients must show the same score.
3. Try a third client. Verify the full-room message. Close one active client, then rejoin and verify the reset.
4. Reload one client with `#motion=off` and then `#motion=smooth`. The line under the status must name the mode, and after a tap it must show the measured delay. Move a bird in each mode. With `off` it steps one tile per snapshot. With `smooth` and the default it glides.
5. Check desktop and phone layouts for clipped controls and console errors. Stop the server. The delay must disappear from the line under the status. Record anything you could not verify.

## Keep failures reproducible

Use bounded ticks, explicit seeds for random behaviour and event-based waits with deadlines. Avoid sleeps and external services. Keep temporary output outside the working tree. Commit only small, synthetic fixtures with their rules revision. Review fixture changes against the intended behaviour before replacing a baseline.

## Tide Call browser check

Run `npm run start:tide-call` and open the root page on port 3178.

1. Open **How to play** and close it with Escape. The first tab must show a disabled hand. Open a second tab and check that both players can choose. A third tab must report a full room.
2. Use Tab and Enter on one card. Press Enter again. Only one command should leave the first tab. Its highlighted choice must leave the second player's screen unchanged. Tap a card there.
3. Compare both cards and scores on the two screens. Each tab shows its own card on the left. The winning card gets an outline. Confirm that the tide changes and the chosen cards leave both hands.
4. Finish five rounds with mouse and touch. Confirm opposite results, then use **Play again** in one tab. The other tab must say that the rival wants a rematch, and no cards appear. Choose **Play again** there. Both tabs must show five new cards and zero scores. Finish again and use **New match** in one tab. Both scores must reset to zero. Close and replace one tab. Stop the host and check for the disconnect notice.

See the [archived browser results](archive/local.md#browser-checks).

For the keyboard regression, let the rival choose first. Hold Enter on a focused card across the reveal. The next hand must still offer every remaining card. Repeat on the last round. The final score must stay visible until a new press. At 568×320, 480×400 and 600×500, check the two player labels below the revealed cards. Each must fit without overlap. Tab to **Back to game** in the instructions and check the dark focus outline.

## Burrow Run browser check

Run `npm run start:burrow` and open the root page on port 3179 in two tabs. Move one wren with the arrow keys and the other with the on-screen buttons. The camera must follow each tab's own wren. The text above the canvas must show both scores, the other wren and the seeds left. Markers at the canvas edge must point to the other wren and to seeds outside the view. Zoom the page to 200% and check that the text grows. The **Door** button stays disabled until a wren stands on a door. Collect a seed, then take the door. Both tabs must show the new level name once, the same scores and both wrens at the arrival point. Return through the other door and confirm that the collected seed stays gone. The [example tests](../test/burrow.test.ts) cover the same transitions, the replay and the CLI without a browser.

## Private room checks

Run `node --test test/rooms.test.ts test/room-client.test.ts` for independent matches, private views, one- and four-seat configurations, interrupted credential replacement, latency across roster changes, heartbeat loss, replacement of a silent connection, expiry, limits, capture replay and failure isolation. The [CLI checks](../test/dev.test.ts) exercise the installed SDK and the checkout examples. They verify the asset allowlist and graceful shutdown. These tests use local sockets and short deadlines.

For real expiry intervals, run `npm run test:rooms` separately. One cycle uses about five minutes. To repeat, pass a count from 1 to 24, for example `npm run test:rooms -- 3`. One Tide Call choice stays locked across cycles. Each cycle plays another five-round match, abandons a third match and lets a fourth invitation expire. The [session test](../test/room-session.ts) asserts that only the original pair remains after each cycle and no rooms remain at the end. It uses actual timeouts and stays outside CI.

### Saved progress

Run `node --test test/save-*.test.ts` for all save suites or pass one file, such as `node --test test/save-seats.test.ts`. Keep Node's default process isolation. The format, storage, lock and failure suites temporarily change filesystem functions or storage deadlines.

| Suite | Coverage |
| --- | --- |
| [Format and upgrades](../test/save-format.test.ts) | Validate game, owner and progress. Interrupt an upgrade, retry it and reopen the result in a new process. |
| [Storage](../test/save-storage.test.ts) | Check permissions, file types, size limits, atomic replacement, slow shutdown and profile limits. |
| [Locks](../test/save-locks.test.ts) | Reject competing owners and unreadable locks. Race two stores to recover a stale lock. |
| [Recovery](../test/save-recovery.test.ts) | Restore identities across host restarts, flush queued writes on SIGTERM, protect rejected files and replay restored rooms. |
| [Failures](../test/save-failures.test.ts) | Observe failed writes before retry, preserve the previous save, check host-wide load limits after disconnects and timeouts, and isolate faulty game callbacks. |
| [Seats](../test/save-seats.test.ts) | Check ownership across joins, disconnects, pending writes, failed loads and verification rooms. |
| [Return](../test/save-return.test.ts) | Replace a silent or half-closed connection by profile key. Keep a responsive connection and one seat per profile. |

The [directory fixture](../test/save-fixtures.ts) removes temporary files after host shutdown. [Socket helpers](../test/save-peers.ts) use ephemeral ports. The [child host fixture](../test/save-process.ts) waits for process and stream closure. The [store observer](../test/save-store.ts) distinguishes attempted writes from completed writes.

### Local acceptance results

See the [archived room recovery results](archive/local.md#room-recovery).

## Local package check

The [package test](../test/package.test.ts) packs the build from `npm test`, verifies the archive contents, then installs the tarball in a temporary ESM project. It links dependencies from the local `npm ci` installation so the test can run offline. TypeScript checks the public declarations. It does not check the default library and the Three.js types again, because the build does that. Node runs the compiled consumer, including a rejected deep import. The test also stages the deployment files from that installed archive and checks that unrelated code, local configuration and private traces stay out. The [stage test](../test/stage.test.ts) checks that the image receives every public entry and the modules it imports. It also stages a game with several rule modules, starts the image entry point outside the project and checks that only the modules that the client imports have a URL. The [client module tests](../test/client-modules.test.ts) check the same set in `dev`, `rooms` and private hosts, reloads, refused imports, links and paths outside the project. Refused imports, links and stale files have their own cases. The repository's build excludes the [consumer](../test/consumer/game.ts) so it cannot resolve imports against an earlier build by accident.

The [SDK package inventory](../test/package-inventory.ts) pins the public paths, their JavaScript and declaration targets, and the internal SDK files in the archive. Update it deliberately when the package changes. The [symbol test](../test/sdk-inventory.test.ts) compares the declaration exports with the release guide. Keep the consumer examples independent of these lists.

The metadata test checks the release settings. The package is public, the version matches the newest [changelog](../CHANGELOG.md) heading and the lockfile, both commands name shipped files with Node shebangs, and `files` excludes repository tests, raw example checkouts, private traces, local configuration and archives. Run `npm run check` before release. The publish guard checks the date and build without another test run.

## Release check

Run `npm run --silent test:release` before each release on Node.js 24 and 26. The [release script](../test/release.ts) packs the checkout and installs the tarball in a new project outside the repository. It imports every public entry point, confirms that a deep import fails and runs `create`, `npm install`, `check`, `playtest`, `replay` and `inspect` in a new game. Add `--registry-version VERSION` after publication to repeat the check with that exact version from npm. The script reads packages from the registry or the npm cache, so it is not part of `npm run check`. The [release guide](release.md#publish-a-release) gives the full procedure.

## Optional browser checks

Use Node.js 24 or 26 and run `npm ci`. The development dependency `playwright-core` does not download browsers. Run this test from the checkout root without other builds in progress.

The [browser test helper](../test/chrome.ts) uses the first nonempty value of `CHROME_PATH`, then the legacy `CHROME`. Relative paths start at the test process working directory. With neither variable set, Playwright uses its own Chromium installation. The pose test no longer assumes a Linux path. If launch fails, check the reported path and the original Playwright error. Set `CHROME_PATH` to a working Chrome or Chromium executable. An invalid explicit path does not trigger a fallback.

Optional deployment browser checks still require a nonempty `CHROME_PATH`. The standalone screenshot CLI also uses `CHROME_PATH`. The baseline suite passes its resolved path to that CLI.

<!-- guide: manual -->
```sh
CHROME_PATH=/path/to/chrome npm run test:browser
```

The [browser test](../test/browser.ts) builds the SDK, generates both Last Light layouts and checks private PNG output, dimensions and overwrite refusal. It uses two independent Chromium contexts with desktop and touch controls for each of three games. It checks agreement after player input, disconnects and page errors. It finishes Last Light and tests a rematch in each layout. For the responsive layout it checks both player labels, the canvas and score reset, separate move and rematch targets, viewport fit and touch targets at 320×568, 568×320 and 390×844. It also verifies that shortcut cleanup works, input fields keep their keys and the Canvas helpers preserve paths and colors across sprite crops and other operations. The [input checks](../test/input-browser.ts) replace the Gamepad API with two simulated standard gamepads. One press from a key, a click, a tap or a gamepad button must run an action once, and the host must receive one command per Last Light move. The bottom face button must start one rematch. The checks hold a control, then remove the gamepad, blur the window, hide the page, dispatch `pagehide`, press Command, cancel a touch, disable the button or unbind. Each must end the hold once. Removal of one gamepad must leave the hold of the other. The checks also remove a focused frame, so the document has no focus. A gamepad press must not count then, and the button must rise before it counts after the window gets focus back. They cover two bindings of one gamepad button, a hold callback that throws, a run callback that unbinds its own controls, text fields, Enter and Space on focused buttons, a hold-only button and stacked modal dialogs. On the hold-only button, Control during an Enter hold must not keep the hold, and Enter or Space with Control or Alt must do nothing. A hold callback that disables its own focused button must still end on keyup. A toggled hold must end at the next key press after the button becomes disabled and at the next gamepad poll after it becomes hidden. With focus on the body, one open modal must accept its own controls and two open modals must block every control. In a private room, gamepad presses must send no move while **Room options** is open. A gamepad hold must end when it opens. A control with codes must work while CSS hides it, but not in a closed dialog or in the shadow root of a `hidden` or inert host. The movement check reads `bindMovement` after key and touch taps, a held key released in a dialog, typing in a field and a simulated stick, and with the touch buttons hidden by CSS. The look check drives `bindLook` with two emulated fingers, a mouse, the wheel, keys and a simulated right stick. One finger holds a button while the other looks. A pinch only zooms. A finger, a key and a drag held through a dialog or a private room pause must not turn the camera until their release. The page must not scroll, zoom or select text. No physical gamepad was tested. The [unit tests](../test/ui.test.ts) run the same hold, movement, poll and error logic against fake DOM objects, so CI covers it without a browser. The [asset check](../test/asset-browser.ts) adds the [asset example](../examples/assets/README.md) to a generated game. Through `simwren dev` and `simwren rooms` it decodes the image, sprite sheet, font and audio clip, checks pixels and the font advance, releases them and requests undeclared paths. It also loads a font family that starts with a digit and checks that the example keeps its assets on a back-forward cache `pagehide`. `npm test` type-checks the asset and [audio](../examples/audio/README.md) examples on a generated starter without a browser. The [audio check](../test/audio-browser.ts) opens the audio example in fresh contexts. Nothing may play before the player selects **Sound on**, also in a browser that allows sound at once. A move must not ask the browser for sound before that choice. The check turns sound on with the keyboard and verifies that focus moves to **Mute**. It checks that the game continues while sound is blocked, that a key press unlocks sound and that a failed clip loads again only after a retry, not at each move. Each slider must change only its channel. Mute must keep its name and the music position, and the M shortcut must ignore Ctrl. The check reloads the page to verify the saved choice, the volumes and a note that names **Sound on**. It checks 44 px sound buttons, the sound panel at 320 px wide with 200% text size and disabled controls without Web Audio. When the context closes during play, focus must move from **Sound on** to a game button. It also checks one track per scene, that a new match stops the effects and that an unload stops all sound. Chromium under Playwright starts audio without a gesture, even with `--autoplay-policy`. The check applies the gesture policy in the page: a context stays suspended until a trusted click or key press. In Beam Yard the [keyboard check](../test/construction-keys.ts) builds and removes parts with keys alone. The focus must stay on the grid after a confirmed or rejected edit, a build by the other player, a yard reset and a disconnect. In Tide Call it holds Enter across each reveal, verifies the cards and scores and checks label clearance at small viewport sizes. The [sprite check](../test/sprite-browser.ts) selects clip frames at fixed times, checks the canvas state after each helper and verifies layer order and the camera in pixels. It draws Burrow Run with a probe sheet to check the wren and seed frames, the local wren on top on one tile, the lower wren on top across rows and the circles that replace missing sprites. It then plays Burrow Run. It checks the visible text scores, an edge marker, wrens between two tiles, the eased camera and the reduced-motion camera. A second tab without the sprite sheet still joins, plays and shows a notice. A draw failure and a disconnect each stop the animation loop. The result reaches the `#status` live region once. The [phone check](../test/phone-browser.ts) turns a phone on its side in Seed Dash, Burrow Run and Burrowbound. The board, the scores and every control must fit without a scroll, and a touch must play one move. In a private room the room button must cover neither the board nor a control. With text at 200%, Burrow Run must scroll to every control. The Seed Dash chat page must keep one column. After a build, run it alone with `node test/phone-browser.ts`.

The [developer tools check](../test/devtools-browser.ts) edits a generated game under `simwren dev`. It opens the debugger before a match exists and reads the explanation. It reads both timings and the traffic of each player in the overlay, saves a type error and checks the banner with the file, line and column. Then it fixes the error and waits for both tabs to reload with the edited page. It plays one move, opens the current match in the debugger, steps back to that move and replays it. It saves rules that throw, checks the banner with the error and the project line, opens the stopped match in the debugger and fixes the rules. It breaks `client.ts` at the top level, in the draw callback, in a key handler, in a promise and with two imports that cannot load. Each time it checks the banner in both tabs, `status` and one report on stderr, and `simwren screenshot` must stop early for the draw error. It swaps in the Seed Dash rules with the tick 12 regression, opens the [baseline](../test/fixtures/seed-dash.json) in the debugger and compares the marked field, values and inputs with `simwren replay --json`. It then opens a second trace during a delayed replay. The late result must not appear, and a state field that the trace lacks gets a mark. Run it alone with `CHROME_PATH=/path/to/chrome node test/devtools-browser.ts` after `npm run build`. Set `SIMWREN_SCREENSHOTS` to a private directory to save its images. The [seat check](../test/seats-browser.ts) saves ten edits with two tabs that join in both orders and compares their players. It also reloads and copies a tab. On the seats page it plays with a click in one frame and a key in the other, changes the layout, restarts the match, breaks the client, fills the room from another tab and edits the number of slots. It also plays with `--lag`, keeps and restarts a match with `--keep-match`, lets a second seats page connect first after a save without a view of the kept match, and checks a host that sees each close late, a page policy that blocks inline scripts and an error in one frame after an error in another tab. With a private game and `--bots`, each frame must receive only its own hand. On a page with more seats than frames, a refused practice bot must not reload its player. Run it alone in the same way with `node test/seats-browser.ts`, or add `memory`, `failures` or `page` for one part. `SIMWREN_SEAT_CHECK` names one check of the `failures` part, such as `keep`. The [seat tests](../test/seat-memory.test.ts) cover the limits without a browser. The [network tests](../test/dev-network.test.ts) compare the reported size of each snapshot with the bytes that a player receives. The [delay tests](../test/dev-lag.test.ts) check the order, back-pressure, close codes, a lost client and a room that ends with a full queue. The [match tests](../test/dev-keep.test.ts) keep a match across edits of the page and the rules, check the private view of each tab and replay a kept match. The [rule tests](../test/dev-keep-rules.test.ts) check each reason to start a new one. The [dev tests](../test/dev-reload.test.ts) cover the same reload, compile error, import failure and replay without a browser. The [deploy tests](../test/deploy.test.ts) and the [package test](../test/package.test.ts) check that deployed hosts serve no developer route and that the image contains no developer tools.

The same suite starts private hosts for both games and both starter layouts. In the responsive layout it releases a held key while **Room options** or the pause dialog is open. It creates and joins by invite, uses keyboard and touch controls, reloads a locked hand, takes one browser offline, forces a socket loss and checks recovery. It finishes Tide Call, plays a rematch in the same room after a reload and an outage, tests the confirmation dialog, checks a pause on new rooms and starts another room. It opens and pastes invite links, checks that the code leaves the address and never reaches the server in a URL, and tries invalid links, a saved seat with a link, keyboard use, dialog fit and refused clipboard and share calls. With a simulated hidden tab it checks the tab title while a creator waits, across an outage, when the match starts, when a slow draw skips the start, when the guest drops or ends the match, when the room closes, when the lobby closes and when the game sets its own title. While the creator is offline before the start, it lets one guest leave by keyboard, admits the next guest with the same invite and starts the match on the creator's return. It also delays the host's messages, so one guest leaves just after the start and stays in the match, and another loses the reply. In rooms with two, four and nine seats and an eight-seat open roster it checks the player count and the names of dropped players. A join must keep the focus, the copy result and an open question, and the live text must change once for each roster change. It gives players names with markup and right-to-left text, then checks the lobby, both example games, a reload, seven long names on a small phone and denied storage. It checks the match reference with and without clipboard access, a duplicate tab, browser history, a reload before a guest joins and a reconnect without session storage. For both games it drops a player's network without a close event, reloads the page and checks that the player returns to the same seat without a click. It also checks the retry times of a returning page after mixed failures. On a Seed Dash host with saves it checks the profile key in local storage, its use on create and join but not on resume, a restored score, a second tab with the same profile, a storage outage, an invalid stored key and denied storage. The hand must clear when an offline player returns to the lobby. See the [room browser checks](../test/room-browser.ts).

To run the private example checks in other engines, also set `FIREFOX_PATH` or `WEBKIT_PATH` to the corresponding Playwright browser executable. Use builds that match the version of `playwright-core` in the lockfile. These variables add checks after Chromium. They do not change the browser used for screenshot tests.

<!-- guide: manual -->
```sh
CHROME_PATH=/path/to/chrome FIREFOX_PATH=/path/to/firefox WEBKIT_PATH=/path/to/pw_run.sh npm run test:browser
```

The suite then plays the other nine two-player examples [by invite](../test/example-rooms-browser.ts) in Chromium with software WebGL. For each game a desktop and a touch client play, start a second room in the same pages, lose one connection, resume, reload one page and play on. The room must accept the first input each time. The room button must cover no control at 390×844 and 844×390. After a build, run `node test/example-rooms-browser.ts Wildwood` for one game. An unknown name stops the command and lists the names.

The same suite [breaks the lobby connection at difficult moments](../test/lobby-browser.ts). It drops a new seat before the host confirms it, loses the request to end a match, pastes an invite link during an outage and lets an invite expire behind an open question. It checks the focus and the buttons while the lobby retries, a copied tab that comes back online, a slow draw at the end of a match and a cleanup that throws. On a host with saves it copies a progress key and restores it in another browser. After a build, run `node test/lobby-browser.ts` for these checks alone, or add a name such as `progressKey` for one check.

The same suite [plays with bots](../test/practice-browser.ts). It finishes a private Tide Call match with two reloads, an outage and a rematch, and plays the single-room game. An open roster with four seats checks the views, the limit, a removal, a reload, a bot that throws and a leave. A host with saves must offer no bot, also after a reload without the profile key. Other checks cover a closed room, a refused bot, a copied tab, a second reload while the bots return, a bot that reconnects in the same tick and reserved seats. After a build, run `node test/practice-browser.ts` for these checks alone, or add a name such as `copiedTab` for one recovery check.

The test uses separate contexts within each engine. See the [archived browser results](archive/local.md#browser-checks).

CI and `npm run check` cover argument validation, missing browser tools and build errors without a browser. Run the optional suite separately after browser or renderer changes. The tests use emulated viewports and touch. They do not assess physical devices, assistive technology or human comprehension. See [screenshot setup](dev.md#capture-a-players-view) for private output and time limits.

## Lantern Yard

Run `node --test test/lantern-yard.test.ts` for input rejection, collisions, jumps, ball reuse and JSON trace replay. It also checks hits, misses, bounces, ties, solo play and new rounds. In `test/lantern-yard-duels.test.ts` bots play 32 duels to compare the seats and the sides. In `test/lantern-yard-bots.test.ts` each courier must still cross the yard after wild rounds, and a full duel replays. The CLI test records a match in a new process and replays it in the test process. It also rejects a substituted initial physics snapshot.

Run `npm run test:yard` with Playwright Chromium installed or set `CHROME_PATH` to a Chrome executable. This separate WebGL check uses software graphics. It compares the two clients at matching ticks, exercises keyboard, emulated touch and simulated gamepad controls, switches cameras and replays the live server trace in memory. Then it plays a duel and a solo round to the result with real keys and checks the layout at four sizes. With chosen states it checks that no touch button hides a courier in a front corner, that a replay keeps the best time and that each phase is announced once. After a build, `node test/yard-browser.ts staged` runs only this part. Set `SIMWREN_SHOTS` to a directory for screenshots. It does not test physical phone GPUs.

## Harbour Run

Run `node --test test/harbour.test.ts` for the commands, speed, turn radius, contacts, buoy ties, waves, solo win and new race. Two bots finish a race that replays from JSON, and 40 fuzz runs look for a broken rule. A virtual clock compares the predicted boat with the rules at 0, 100 and 200 ms each way. The test prints the measured values.

Run `CHROME_PATH=/path/to/chrome npm run test:harbour` for the optional [browser test](../test/harbour-browser.ts). It uses software WebGL in Chromium. One player finishes a race with keys, watches the replay and sails with a simulated gamepad. A desktop and an emulated touch client race with a bump. The test checks the layout at three sizes, the marker on every picture before the win, the drawn steps on a slow link, reduced motion and a paused private room. After a build, run `node test/harbour-browser.ts solo` for one part. An unknown name stops the command and lists the names. Set `SIMWREN_SHOTS` to a directory for screenshots. The test does not assess a physical phone, a gamepad or a GPU.

## Lantern Leap

Run `node --test test/lantern-leap.test.ts` for the jump, coyote time and jump buffer to the tick, planks, mushrooms, falls, lanterns, the countdown for a late partner, the still result and the change of level. A search reaches every spark and every great lantern. In `test/lantern-leap-bots.test.ts` one bot finishes all levels alone, and two bots finish a match that replays from JSON. Random input and fuzz look for a runner inside a solid. A virtual clock measures the corrections of the predicted runner with a delay and checks that the page never shows a fall before the room. The test prints the measured values.

Run `CHROME_PATH=/path/to/chrome npm run test:lantern-leap` for the optional [browser test](../test/lantern-leap-browser.ts). The test starts each match near the end of a level, so a busy host does not cause falls. One player finishes the first level with keys and uses a simulated gamepad. An emulated touch client ends the last level, watches the replay and starts a new run. Two players finish a level together. A paused replay shows the same picture after a seek back and forth. A page without animation frames takes part and sends a stop at once. The test checks the layout at three sizes, the drawn steps on a slow link, a tap shorter than one tick, reduced motion and a paused private room. After a build, run `node test/lantern-leap-browser.ts solo` for one part. An unknown name stops the command and lists the names. Set `SIMWREN_SHOTS` to a directory for screenshots. The test does not assess a physical phone or gamepad, or the feel of a jump.

## Wildwood

Run `node --test test/character.test.ts test/model3d.test.ts test/follow3d.test.ts test/camera3d.test.ts test/wildwood.test.ts` for the controller, glTF and GLB loader, animated vertices, clip transitions and camera obstruction. The [course test](../test/wildwood.test.ts) records a solo win and restart, round-trips the trace through JSON and checks every tick. The [director tests](../test/camera3d.test.ts) cover easing, cuts, interruption, view restoration and trace replay across two local views. Separate checks cover bad commands, shared gems, tree collisions and a missed jump.

The [package test](../test/package.test.ts) installs the tarball in a separate project. Its [3D consumer](../test/consumer/scene.ts) imports the public modules, loads glTF, advances a clip and updates a camera without a WebGL context.

Run `CHROME_PATH=/path/to/chrome npm run test:wildwood` for the optional [browser test](../test/wildwood-browser.ts). The test uses software WebGL in Chromium with desktop and emulated touch clients. It changes the window size and pixel ratio, compares server snapshots, exercises movement and jumps, checks scene changes after orbit and zoom, checks that a pinch does not turn the camera, walks and looks with two thumbs, plays with a simulated gamepad and turns with a key, and closes one client to verify solo play. It reloads the touch client mid-tour while the desktop keeps its fixed view. It checks partner movement, Skip, Escape and control recovery. It does not assess a physical phone GPU. For a manual check, follow the [Wildwood guide](../examples/wildwood/README.md) and orbit near a tree. The camera should pull in as the trunk crosses the view and ease back out when it clears.

Run `npm run --silent latency:wildwood` for the [3D comparison](../examples/wildwood/README.md#latency). The [benchmark test](../test/wildwood-latency.test.ts) checks response, correction size and final agreement. The [display tests](../test/wildwood-prediction.test.ts) cover reconciliation, remote interpolation, respawn, round boundaries and the prediction limit.

## Echo Valley

Run `node --test test/world3d.test.ts test/spatial3d.test.ts test/echo-valley.test.ts`. The tests check scene validation, triangle heights, slope limits, collisions, stereo pan and distance gain. They also check simultaneous pushes, the pressure plate and gate, lift riders and triggers. A solo trace replays both rescues and the round reset. The display tests check smooth movement between ticks, a rider on a moving lift, and snaps at a new valley, a new round and a roster change.

Run `CHROME_PATH=/path/to/chrome npm run test:valley` for the optional [browser check](../test/valley-browser.ts). It opens desktop and emulated touch clients in Chromium with software WebGL. It samples the canvas, changes the window size and pixel ratio, checks walk, sprint and stop on both connections, checks both simulated gamepad sticks and Run, checks both clients at the same tick and verifies stereo pan after camera rotation. It checks the pitch and length of the bird call and footsteps. It checks that mute closes the audio context, that a start that waits too long shows **Retry sound** and that a delayed audio request cannot restart sound after disconnect. Closing the second client restores solo play. Every drawn fox must lie between two neighbouring snapshots, before and after that reset. With reduced motion, each drawn fox must match a snapshot. The test cannot assess a physical phone GPU or what a listener hears.

For a manual check, open two tabs as described in the [Echo Valley guide](../examples/echo-valley/README.md). Zoom the browser in and out. The scene must fill the window and its edges must stay sharp. Use headphones and enable sound in only one tab. Move the other fox from left to right. Its footsteps should cross the stereo field. Turn the camera around and check that the bird call changes sides. Approach the bird and check that the call grows louder. Mute the sound and complete the second rescue with the visual hints. Both tabs should change levels together and return to Pine Hollow after the countdown.

## Studio

The [panel tests](../test/studio-panels.test.ts) exercise two real WebSocket clients on the editor host and in an extracted game. They check hidden actions, forged fields, stale choices, separate inventories, seat replacement and retry. The Studio browser suite edits the dialogue sample, compares both preview widths, follows keyboard focus in Playtest and taps a reward in the export at 320×568.

Run `node --test test/studio-mcp.test.ts` after a build for local MCP session, conflict, containment and validation tests. It also runs the level example from the [MCP guide](studio-mcp.md#build-a-level). The package test starts the installed command.

Run `npm run build` and `node --test test/level3d.test.ts test/project3d.test.ts test/gltf.test.ts test/studio*.test.ts`. The [level tests](../test/level3d.test.ts) check OBJ import, JSON round trips, collider bounds and triangle budgets. The [match tests](../test/studio.test.ts) cover replay, invalid commands, file rejection and a live host with an exported level. The [display tests](../test/studio-display.test.ts) cover blending, new starts and turns.

After `npm run build`, run `CHROME_PATH=/path/to/chrome node test/pose-browser.ts` for the [skinned robot check](../test/pose-browser.ts). It samples the rendered skeleton and face in Studio and two connected players from the exported archive. It checks speed, reach, collapse and recovery.

Run `CHROME_PATH=/path/to/chrome npm run test:studio` for all thirteen [Studio browser suites](../test/studio-browser.ts).

To run one suite, use `CHROME_PATH=/path/to/chrome npm run test:studio -- drafts`. Supply several names to run a subset in the order below. After a build, `CHROME_PATH=/path/to/chrome node test/studio-browser.ts journey` skips recompilation. An unknown name stops the command before Chrome starts.

| Suite | Checks |
| --- | --- |
| [layouts](../test/studio-browser/layouts.ts) | Generate seeded layouts and compare the browser and Node results. |
| [drafts](../test/studio-browser/drafts.ts) | Recover drafts, handle conflicts across tabs and test storage failures. Undo a recovery, find the drafts of other files and free full storage. |
| [panels](../test/studio-browser/panels.ts) | Check keyboard focus, touch targets and the exported phone layout. |
| [appearance](../test/studio-browser/appearance.ts) | Change lighting, particles, seasons and reduced effects. |
| [mechanics](../test/studio-browser/mechanics.ts) | Paint terrain with a mouse and a finger, cancel and undo a stroke, and refuse a cliff at a gem. Edit NPC behaviour, joints and linked prefab instances. |
| [rules](../test/studio-browser/rules.ts) | Author custom rules and check routes for both players. Win with gems and lose to the NPC in Playtest and the exported game. Lose to the timer in Playtest. |
| [exportsAndTravel](../test/studio-browser/exportsAndTravel.ts) | Check loss conditions and travel between scenes in the editor and standalone game. |
| [rejoin](../test/studio-browser/rejoin.ts) | Finish a browser export with keyboard and touch controls, then rejoin after a dropped connection. In a private room, leave the tab while the room waits, with the room options open and during play. |
| [assets](../test/studio-browser/assets.ts) | Review, approve and undo generated models. |
| [movement](../test/studio-browser/movement.ts) | Move with short taps, another keyboard layout and a gamepad. Check that focus loss and the pause dialog stop the player. Check the pictures between two ticks, the direction of the explorer, reduced motion and a still view that draws nothing. |
| [coop](../test/studio-browser/coop.ts) | Playtest a draft with both players on one computer: keys, short taps, gamepad, on-screen buttons, panels, the tick of a fired rule and a level that needs two. Keep an Inspector change that the author did not apply, also in a download. |
| [quests](../test/studio-browser/quests.ts) | Check branches, rewards and seat replacement. |
| [journey](../test/studio-browser/journey.ts) | Edit a project, export and reopen it, play solo, replace the host and join with two clients. |

The [fixture](../test/studio-browser/fixture.ts) shares one Chrome process across the selected suites. Each suite starts a fresh Studio host on an available port. The fixture closes browser contexts and hosts after each suite, including after a failure. Tabs share storage only within the same browser context. The author journey reuses its own port to test host replacement.

The [draft tests](../test/studio-drafts.test.ts) check project identity and rejection of invalid records.

For a manual check, follow the [Studio guide](../examples/studio/README.md) and import its pyramid. Choose **＋ Level** to keep the library on flat terrain. Place two copies on adjacent cells in the same row (equal Z). Increase their width to 2 m and apply the change. Check that the editor rejects the overlap. Move one copy away and try again. Both copies should change. Export, reopen the JSON and check the models without the OBJ file. Restart the host with the export. Join in two tabs and check that both players see the same gem count after either player collects a gem.

### Standalone Studio export

After a build, run `node --test test/studio-export.test.ts`. The test uses system `tar` to extract the command output outside the checkout. It checks the selected level, model references, licence files, private routes, missing files and a simulated Node 22 runtime. The Chrome Studio test also downloads **Export game**, starts it in a fresh directory and moves right onto the same loss switch in Playtest and the exported client. Both must show **Level failed** and start again with **Play again**.

### Studio scene appearance

The [appearance tests](../test/studio-appearance.test.ts) check malformed data, linked scenes, 96 identical replay ticks, particle limits, disposal and reduced effects. The Studio browser suite edits the controls, exports, undoes and resets the scene. It checks the sky across a gate and a restart in Playtest and the exported player.

See the [archived screenshots and frame times](archive/local.md#scene-appearance).

### Studio private container

After a build, run `CHROME_PATH=/opt/google/chrome/chrome node test/studio-deploy.ts` with a local Linux Docker engine. Substitute the path to your Chrome executable. Without `CHROME_PATH` the [exercise](../test/studio-deploy.ts) skips browser actions. It builds a real export, checks the allowlist, interrupts a WebSocket after a move and compares the recovered slot and state. A malformed replacement must fail its startup check while the previous room still accepts moves. A new container from the saved image must refuse the old seat and start a fresh match.

See the [archived container results](archive/local.md#private-container).

## Player interest benchmark

Run `npm run --silent benchmark:interest` on an idle host. The [benchmark](../examples/interest/benchmark.ts) warms up both modes for ten ticks each. It drives the same match snapshot path for eight slots, 4,096 entities and 120 ticks. Both modes omit other players’ private objects and all owner fields. The filtered mode uses a six-unit radius, one of four regions and a per-slot target. Every tenth tick moves all observers to a new region.

The JSON reports total UTF-8 bytes per slot, process CPU milliseconds for host steps and snapshot serialization, and p95 recovery milliseconds per player. Each sample includes host time from the teleport step through that slot’s serialization in slot order, plus only that player’s JSON decode time. The benchmark discards prior frames and checks all 96 replacement views against an independent selection. It fails if any slot saves no bytes. These in-process measurements exclude socket overhead, network delay, tick wait and rendering. Compare CPU and latency across repeated runs on the same host. The [room tests](../test/rooms.test.ts) cover real WebSocket disconnect and resume.

## Solo game templates

After a build, run `node --test test/create*.test.ts test/package*.test.ts`. The tests check menu selection, invalid options and four projects against a copy of the packed files. All four compile with the template's own settings, win with the bot and replay every tick. Only the [package test](../test/package.test.ts) installs the tarball. The tests also check invalid actions, prior state, defeat and restart. The [export test](../test/package-export.test.ts) exports a project with SDK imports, then checks that each unsupported import fails and keeps the previous file.

Run `CHROME_PATH=/path/to/chrome npm run test:templates`. The test copies each HTML export out of its project and removes the project. Offline Chrome then plays to victory with keys, restarts by touch and taps an action at 390 × 844. This uses touch emulation. For two templates, it also imports the rules and `simwren/physics` in the client, then SDK modules in both. It checks the page from `simwren dev`, the exported file and `simwren screenshot`.

For each template, the test also checks the live page and the exported file at 844 × 390, 667 × 375 and 568 × 320, before the first move and after the win. The canvas, status and buttons must fit without a scroll, and no overlay may cover a button. At 360 × 640, at 1280 × 720 and on a page zoomed to 200% the page must keep one column.

See the [archived solo starter screenshots](archive/local.md#solo-templates).

## Guide examples

Run `node test/guides.ts` for the inventory by file, block number, language and classification. After a build, run `node --test test/guides*.test.ts`. CI and `npm run check` include these files. The [task index](examples.md) ships with the package. Add a row for each new author task and put a marker such as `<!-- guide: sdk -->` immediately before each code block.

- Use `sdk` for a standalone TypeScript module, `host` for a server with game and static files, `project` for a counter project, `counter` for its CLI commands and `balance` then `replay` for the paired race example. The compiler checks the modules against a copy of the packed files. They run one after another in one process, each in its own directory. A command block runs once if another block repeats its steps in the same order.
- Use `upgrade` and `recover` together for the Tally save rehearsal. The test verifies the shell steps against a fixed recipe and runs the conversion with temporary data.
- Use `create` for a new project, `starter` inside Last Light, `install` for the package install, `mcp` for the local Studio protocol, `export` for the extracted Studio game and `checkout` for checkout commands. The runner accepts known commands only. It checks that both SDK and MCP install commands pin the archive version, substitutes that archive for registry access, reuses CI setup and build steps, and skips recursive checks. Hosts use temporary ports. Tests request the page and stop the process. They do not test browser controls.
- Use `data` for input, `output` for results, `fragment` for incomplete code that needs the surrounding application, `manual` for external tools or operator procedures and `privileged` for credentials, publication, deployments or repository changes. These blocks never run. The check parses complete JSON and compiles Simwren imports in TypeScript fragments. Keep new executable code out of these categories.

## Instant replay

Run `npm run test:replay` with Chromium. Two clients join each of Seed Dash and Lantern Yard. One pauses, seeks and plays at half speed while the other moves. The test samples each partner on the canvas and checks live updates, pointer and keyboard input isolation, return to live play and reset after a departure. Run `node --test test/instant-replay.test.ts` for playback timing, eviction and private views without a browser.
