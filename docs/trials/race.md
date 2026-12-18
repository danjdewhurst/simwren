# Switchback Race on Simwren 0.2.0-rc.1

Before implementation, [#210](https://github.com/danjdewhurst/simwren/issues/210) set the pass criteria and a four-hour limit. The standalone game passed all game checks. Both clients and both live replays placed Steady first and Boost second. Each slot won 100 of 200 mirrored races.

## Reproduction

Local game revision `b44547048fe2dcc908e2565843c6a747212116b3` in `race` includes the lockfile and original CLI output in `evidence.txt`. Node 26.15.1, npm 11.16.0, Linux. The frozen protocol specified seed 17, 0 and 75 ms each way, and seeds 1–100 with both assignments. This headless CLI has no visual interface.

Save the [project patch](race.patch) in an empty directory. The patch reconstructs the complete project from an empty Git tree. Verify its tree hash before installation.

<!-- guide: manual -->
```sh
set -eu
mkdir race
cd race
git init -q
git apply --index ../race.patch
test "$(git write-tree)" = fb5975221e462fc749d61e0497e48b718f8dcdc1
npm ci --ignore-scripts
npm ls simwren
npm run check
# Individual runs
npm test
npm run --silent playtest
npm run --silent balance
```

Initial setup used `npm install --save-exact simwren@0.2.0-rc.1`. The lock points to the npm registry. Only public vehicles, server, testing and balance exports enter the game. No links, engine edits or checkout imports.

On 2026-12-18 UTC, first edit 23:45:45, commit 23:47:35. Implementation wall time 110 s of 4 h. Approximate active time by task from tool timestamps was 18 s setup and API inspection, 23 s rules and balance, 28 s live harness and handshake fix, 20 s tests and scripts, 17 s docs and evidence. Total active time about 106 s, with client runs concurrent and about 4 s idle. These figures exclude report preparation. Final check took 15.241 s wall, including 76.6 ms for unit tests.

## Evidence

Five game tests passed. The room accepts drive controls only. The server checks finite gate widths and forward crossings in order at 60 Hz. It interpolates the finish within each physics step, breaks exact ties by lower slot and freezes each finisher. Tests include a finish attempt at each incomplete gate count, reverse and wide passes, two finishes within one tick and another command after finish.

Two Node WebSockets joined a real local attachRoom server at 20 Hz. Both slots had to connect before play. Timers delayed each outbound command and each inbound snapshot by the stated amount. One command per client could await acknowledgement. Time starts at command issue and ends at the first delivered snapshot with its ack. The client projects the new control immediately from the observed state through the ack tick. Correction is the XZ distance to the authoritative position at that tick.

The table uses the post-review run in `corrected.txt`. The original client could count commands after a car finished. The corrected client excludes commands still unacknowledged at the first finish snapshot for that car. This excluded one delayed Boost command. Both delayed clients recorded their last acknowledgement on tick 142, within the 144-tick replay. Two additional tests cover this rule and shutdown with an incomplete HTTP request. The local server now returns 404 for ordinary requests and closes open connections on exit. These test fixes fall outside the timed trial.

| Delay each way (ms) | Slot | Commands | Ack mean / p95 / max (ms) | Correction mean / p95 / max (m) | Finish (s) |
|---|---|---:|---|---|---:|
| 0 | 0 Steady | 139 | 50.351 / 51.125 / 51.493 | 0 / 0 / 0 | 6.9094 |
| 0 | 1 Boost | 141 | 50.361 / 51.129 / 53.346 | 0 / 0 / 0 | 7.0378 |
| 75 | 0 Steady | 37 | 192.809 / 203.137 / 203.312 | 0.015806 / 0 / 0.584823 | 7.0594 |
| 75 | 1 Boost | 37 | 192.836 / 203.137 / 203.334 | 0.019098 / 0.084553 / 0.622073 | 7.1799 |

Each race passed replayTrace after a JSON round trip with fresh rules, including every expected state through tick 141 or 144 respectively. Both clients agreed with the recorded order. Timing varies with tick phase. Most corrections were zero because the server retains controls and these bots rarely change them. One race per condition measures this workload only.

runBalance used two workers, 100 seed pairs, a 200-tick limit and both strategy assignments. Steady won 114, Boost 86. Slot wins split 100/100. All 200 races had two finishes, no draws or timeouts, mean 140.43 ticks. Both first-seed sample traces passed replay.

## Friction and impact

- Minor — The public client helper uses browser location.href and offers no endpoint argument. The CLI used Node WebSocket directly and tracked the SDK snapshot ack field. This adds transport code and couples the harness to the wire path. The first handshake at the root failed. The SDK path /play worked for all subsequent runs.
- Minor — The registry package omits the checkout example drivers for balance and latency. Attempts to inspect those files failed. Packaged guides and public declarations supplied the contracts. No example code was required.

No major workaround, blocked game check or missing vehicle, balance or replay API. A second clean install reproduced the tree, both standings and all balance counts.

## Comparison

The [Beacon Link pilot](../pilot/README.md) corrected a held-key defect. [Lantern Crossing](https://github.com/danjdewhurst/lantern-crossing/blob/main/TEST.md) tested seat recovery after a Studio export. [Emberstead](https://github.com/danjdewhurst/simwren/issues/209) needed a wait for fresh browser snapshots after reconnect. The provisional comparison with [Rye & Hearth](https://github.com/danjdewhurst/simwren/issues/211) uses the unpublished trial report. That game wrapped a single simulation step for solo play. None of these trials needed the race’s headless transport workaround. The three prerelease trials required an exact package pin by design. No repeated workaround required a follow-up.
