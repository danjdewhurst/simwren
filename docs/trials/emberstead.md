# Emberstead on Simwren 0.2.0-rc.1

**Pass.** A disposable copy of [Emberstead](https://github.com/danjdewhurst/emberstead/tree/a77eb1229c555d0a2808a36a941f7e146131b9f6) needed only manifest and lockfile changes to upgrade from 0.1.0. The [trial patch](emberstead.patch) adds browser assertions and documentation. The upstream game, host, interface, rules and engine stayed unchanged.

## Protocol and outcomes

Before the first edit, the [#209 brief](https://github.com/danjdewhurst/simwren/issues/209) set a four-hour limit. The frozen pass conditions required the original private match, a shared checkpoint at dawn, the same camp and seats after a disconnect, survival through night one and a full 18-turn replay. Both runs used Node 26.15.1, npm 11.16.0 and two separate Chromium profiles at 1180 × 820 and 390 × 844 with touch emulation on the smaller page.

| Check | Locked 0.1.0 | Exact 0.2.0-rc.1 |
| --- | --- | --- |
| Game tests | 7 passed | 7 passed |
| Bots and replay | 18 ticks, win | 18 ticks, win, HP 10 and shelter 3 |
| Private match | Reload and resume | Leave until partner sees absence, then reclaim the same seat |
| Shared camp | No disk checkpoint | Reopened revision 1 matched every field |
| New room after host restart | Wins retained | One win per seat |

Rowan collected two stone and Sage collected three food. After six turns the test committed the live snapshot with `openWorld` from `simwren/server`, closed it and reopened it. The result matched an independent simulation. On day 2, turn 7, step 1, both seats saw wood 6, stone 2, food 1, fire 0, shelter 1, HP 10, attack 0 and no pending choices. Both players survived all three nights.

The live room retained its state in memory during the disconnect. The test used the restored camp to calculate expected states for the rest of the game. The checkpoint validator accepts only the initial camp and this first dawn. A production game still needs its own restore policy. The test does not restore room credentials after a host restart.

## Reproduce outside the engine

Use a fresh directory, Git, Node and Playwright-compatible Chromium. Set `CHROME` to the browser executable if necessary. Save the patch as `emberstead.patch` beside the clone. The local trial commit was `c737e98599932d1eef64e5780c9cb9ab1b5c17f7`. The post-trial test correction is local commit `6b2dc13b1e290e39d6e31649ba72f4c26e272950`. Verify the tree below because that commit was never pushed upstream.

<!-- guide: manual -->
```sh
set -eu
git clone https://github.com/danjdewhurst/emberstead.git
cd emberstead
git checkout --detach a77eb1229c555d0a2808a36a941f7e146131b9f6
verify_trial() {
  npm ci --ignore-scripts
  npm ls simwren
  npm test
  npm run check
  npm run --silent playtest -- --record "$1"
  ./node_modules/.bin/simwren replay "$1" --json
  npm run test:browser
}
verify_trial baseline.json
git apply --index --unidiff-zero ../emberstead.patch
test "$(git write-tree)" = bb2e01ea634a42eb2dc12522b78d7b6d01aa7022
verify_trial candidate.json
DELAY_SAGE=1 npm run test:browser
```

The original upgrade used `npm install --save-exact simwren@0.2.0-rc.1 --registry=https://registry.npmjs.org`. A second clean clone reproduced the candidate tree and passed the same checks. Keep traces private.

## Effort and comparison

On 18 December 2026 the baseline took 10 seconds (22:39:38–22:39:48 UTC). Implementation took 68 seconds (23:45:38–23:46:46 UTC). Approximate active times were 18 seconds for setup and API review, 18 for the test, 12 for documentation, 7 for diagnosis and correction and 5 for verification and commit. The install took 384 ms within setup. The wait for the registry package was outside the trial.

**Minor test error.** An early assertion read the previous turn. The timed trial moved the check after both prompts. In review, a 150 ms delay in Sage’s snapshot observer reproduced the stale read even after the prompts. Both turns can show the same text. The corrected test waits up to five seconds for both connected snapshots to reach the expected turn, then checks the exact state. After reconnect, both snapshots must share a newer epoch in the original room. This excludes delayed callbacks from the old connection. Both the regular and delayed runs passed. To reproduce the old failure, omit the wait loop in `checkSeats` and run the delayed command. The delay affects the observer only. No human intervention, game defect, SDK defect or SDK workaround was necessary.

This was the first completed trial of the prerelease. The earlier [Beacon Link pilot](../pilot/README.md) tested a replacement player and corrected a held-key defect. [Lantern Crossing](https://github.com/danjdewhurst/lantern-crossing/blob/main/TEST.md) recovered a seat in an exported Studio game. Emberstead also compared the shared camp on disk with the live game. Neither earlier report identified the same test race or a repeated SDK workaround.

The concurrent [race](https://github.com/danjdewhurst/simwren/issues/210) used two direct WebSocket clients to measure command latency. The [bakery](https://github.com/danjdewhurst/simwren/issues/211) restored a solo queue from local JSON. Neither needed this browser prompt fix. All three pinned the same package as required by the protocol.
