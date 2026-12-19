# Rye & Hearth on Simwren 0.2.0-rc.1

Before implementation, [#211](https://github.com/danjdewhurst/simwren/issues/211) set the pass criteria and a four-hour limit. The local trial passed at game revision `e71483ed6a95399d91f4c943c73be8ec00503761` in mill. The lockfile pins the registry release `simwren@0.2.0-rc.1`. No engine checkout, deep imports, links or engine changes. After the timed trial, review found that a malformed local save could supply markup through the job list. Revision `89f2631af6c3de6dbcf0ec7f6843d571e34ce7c6` validates saves and adds a browser regression test. Review revision `bcd0b5438e0ff82a169ecf0b8cc047d39075193b` also corrects the lockfile name, checks worker phases and resource conservation, and handles unavailable or full storage. Final revision `72f91ac106fccc2798e4b5462f345e4e4bc01e0e` applies the same checks before each write. A fresh copy passed the commands below. The original timings exclude these corrections.

## Time and setup

UTC on 2026-12-18. The brief review began at 23:45:48. First game write at 23:45:57. Commit at 23:47:58. Wall time from first edit to commit was 2 min 1 s against a four-hour cap. Approximate active time by task from command timestamps, inclusive of short tool waits and with no idle break, was 9 s for intake, 21 s for scaffold and baseline, 20 s for rules and project, 28 s for menus and saves, 28 s for tests and first measurements, 24 s for documentation, clean install, verification and commit. Final image review and report preparation took another 33 s through 23:48:31. Total wall time from intake was 2 min 43 s.

Node v26.15.1, npm 11.16.0, headless Chromium 141.0.7390.37 on Linux. The starter came from `npm exec --yes --package=simwren@0.2.0-rc.1 -- simwren create starter`. I moved the generated files to the game root and ran `npm install --save-exact simwren@0.2.0-rc.1` and `npm install -DE playwright@1.56.1`. At starter commit `40857ae4ec9df9b057269e8913a705e061506a56`, I used `npm run build` and `npm exec -- simwren screenshot ../211-before.png`. I added esbuild as a development dependency for the offline bundle.

Skip the browser install if cached, as on this host.

Save the [project patch](bakery.patch) in an empty directory. The patch reconstructs the complete project from an empty Git tree. Verify its tree hash before installation.

<!-- guide: manual -->
```sh
set -eu
mkdir bakery
cd bakery
git init -q
git apply --index ../bakery.patch
test "$(git write-tree)" = d4ce43f81929fcfd44e358c84262e47c8a3e4b9e
npm ci --ignore-scripts
npm exec -- playwright install chromium
AFTER=../211-after.png npm test
npm run --silent playtest
npm run check
npm ls simwren
```

Open index.html after the build. Both 1280×720 images contain test data only. Before shows Last Light at startup. After shows the solo bakery at tick 100 with 100 villagers. The second image uses a manual timer and a local file. No public server.

![Before](bakery-before.png)

![After](bakery-after.png)

## Evidence

Seed 17 sets a separate harvest phase for each villager. Each contributes one grain every 60 one-second ticks. Each batch reserves six grain. Cancellation returns six. After eight ticks the player can collect three loaves. The bot queues, cancels once, refills and collects. Jobs list seconds left in FIFO order.

| Population | Tick 50 grain / bread | Tick 50 jobs | Tick 100 grain / bread | Tick 100 jobs |
|---|---|---|---|---|
| 100 | 35 / 18 | [6,8,8,8] | 76 / 36 | [4,8,8,8] |
| 1000 | 776 / 18 | [6,8,8,8] | 1572 / 36 | [4,8,8,8] |

Three Node tests passed. Invalid moves failed, refunds balanced and resources stayed nonnegative. A JSON round trip at tick 50 preserved all subsequent states through tick 100, including worker phases. Full SDK simulation matched both final states. Chromium exercised Save, an extra tick and Restore at tick 50. The DOM matched the uninterrupted reference for resources, tick and job progress on all 200 samples. Both SDK CLI commands returned ok and repeatable for the 100-person project over 100 ticks.

| Population | Node simulation mean / p95 (ms) | Chromium update mean / p95 (ms) | Total simulation / update (ms) |
|---|---|---|---|
| 100 | 0.02242 / 0.03114 | 0.258 / 0.600 | 2.242 / 25.8 |
| 1000 | 0.02248 / 0.02990 | 0.216 / 0.300 | 2.248 / 21.6 |

Timed trial, 100 ticks per size. browser.mjs verifies a real timer advance first. It then invokes the one-second callback manually. Node performance.now surrounds one validated SDK step. Chromium separately times render plus forced layout over the same snapshots. The measurements exclude idle time, automation, command selection and paint. The fixed four-slot interface summarizes population. Single short runs cannot establish a speed difference.

## Interventions and impact

- Minor SDK integration friction. The starter specifies a range. An exact install met the frozen pin. The public simulate function starts from initial() each time. A one-frame wrapper supplies the current state through initial() to retain SDK validation after restore. No SDK patch required.
- Minor game-specific work. The default starter has two seats. I replaced its host and client with a solo project, DOM menus, a timer and browser-local JSON saves. Local saves offer no protection against deliberate changes to valid values. esbuild resolves package imports for offline play. Playwright drives the menus. Neither tool adds a runtime package to the game. These choices do not establish missing SDK features.
- Minor test setup. An interim SDK check failed because the old client referenced removed Last Light fields. The replacement client resolved it. npm warned about esbuild's install script. No override was necessary. ImageMagick was absent and the Python shim lacked a default. System Python with Pillow supplied inspection thumbnails. No failed checks remain.
- No major intervention or blocker. No human assistance.

## Comparison

The [Beacon Link pilot](../pilot/README.md) corrected a held-key defect. [Lantern Crossing](https://github.com/danjdewhurst/lantern-crossing/blob/main/TEST.md) tested seat recovery after a Studio export. [Emberstead](https://github.com/danjdewhurst/simwren/pull/223) needed a wait for fresh browser snapshots after reconnect. [Switchback Race](https://github.com/danjdewhurst/simwren/pull/224) used direct WebSockets for headless clients. None of these trials needed the bakery’s one-step simulation wrapper. The three prerelease trials required an exact package pin by design. No repeated workaround required a follow-up.

## Save failure after the trial

A simulated quota error at tick 1 left the previous success message on screen. The revised game reports the failed write and keeps the tick 0 save. Both images use the same 1280 × 720 viewport and test data. A separate browser test blocks storage reads at startup and verifies the queue still advances. The test uses a separate browser page because Playwright refused a second page in the original single-page context.

![Before](quota-before.png)

![After](quota-after.png)

The second pair shows tick 2 after storage access returns. The old warning persisted for one simulated read failure. The fix clears it after the next successful read. Both captures use the same test data and viewport. A separate test advances an artificial ledger past the counter limit and confirms that Save preserves the previous valid entry.

![Before](recover-before.png)

![After](recover-after.png)
