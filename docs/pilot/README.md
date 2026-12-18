# Beacon Link pilot

A fresh agent built a cooperative game from an [unseen brief](brief.md) without changes to the SDK or human help. The two players corrected wrong choices, lit three beacons together and returned to zero after a disconnect. This pilot establishes feasibility for one brief. It cannot establish a speed benefit.

## Protocol and result

On 15 December 2026 the agent received the brief, [short guide](../agent-guide.md), a local install of the private package from `fee2688418d75d2790deb01c63c6ce667d4ceaed` and an empty game directory. The package archive had SHA-256 `ae81f706e91db192fa701fe6b22b35608b5df4688fcd34c680b2bddf6aa59cdf`. The agent had no parent conversation. The instructions limited it to its own game, generated starter and public documentation and declarations. This was an instruction boundary on a shared machine. The author could run local tools and tests but had no access by instruction to the independent test or other solutions.

The original brief and browser checks were fixed before the session. The [game files](game) include the changes from review below, TypeScript formatting and one lint change that drops an unused callback return. The [independent check](verify.mjs) extracts the pilot case from the original multi-game test. It adds stronger assertions after review. The [author's browser test](game/live.mjs) also exercises the keyboard and a replacement player. No solution, traces, game dependencies or screenshots from this directory ship in the private package.

| Measure | Result |
| --- | --- |
| Agent | Codex Personal, gpt-6.3-astra, high effort |
| Elapsed time | 208.46 s from session start to final response, 23:51:59.051–23:55:27.512 UTC |
| Local session telemetry | 584,035 input tokens including 559,580 cached, 7,487 output tokens |
| Cost | No monetary rate available. Local session data only, no OpenTelemetry. |
| Interventions | No coaching or human edits. Four tool calls failed before execution. The agent retried. |
| Corrections | The author replaced the starter client and corrected a phone layout overlap during the attempt. |
| Automated rules | Three tests passed for wrong guesses, stale commands, roster changes, single-player scoring and victory. |
| Match | Both bots completed all three stages in three ticks. A second recording matched the original byte for byte. Fresh replay passed. |
| Inspection | At tick 1, north and east advanced the score to 1. Both choices cleared and the next targets were south and west. |
| Independent browser check | Chrome 156 on Linux, separate 1280×800 and 390×844 touch contexts. Both saw 0, 1, 2, 3 and victory. The remaining player returned to waiting at 0. No page or console errors. |
| Capture | A separate CLI call produced a 390×844 initial player image. Visual inspection confirmed the instructions, shores and compass controls. |

The original agent used Node 26.15.0. Independent verification used that same package first. The commands below also passed with the later CLI from `ee6fdf9af6379b60af1242a1a4edf531629dd761` after a compiler cancellation fix. The replay trace still matched the original. No human control evaluation, physical devices or additional browsers were part of this trial. Keep this pilot separate from the [paired benchmark](../../ROADMAP.md#measure-the-benefit).

## Post-pilot review

The original game passed the frozen tests. A new test then exposed a control defect. A held Enter key could activate the focused direction again after a stage change. The browser sent this as a fresh move, so stale-packet checks could not prevent it. I reproduced it in Chromium, suppressed repeat activation and verified that the next choice stayed clear. The independent test now waits for both screens to acknowledge the wrong guesses before correction. I also changed the author's test to stop its host before browser cleanup and moved the guide's trace example to a temporary directory. These changes occurred after the timed session.

The pilot trace SHA-256 was `b1e7edf56dba718ad85fb4b76a5451d03028b135f583a426afd55cb1834aa92a`. This digest covers the deterministic bot match, not the live roster IDs.

## Repeat from the SDK checkout

Use a trusted directory, Node 24 or newer, npm and a local Chrome or Chromium executable. Set `CHROME_PATH` to that executable. The following POSIX commands create a new temporary project. The private trace and image stay there. Remove that temporary project after inspection.

<!-- guide: manual -->
```sh
(
  set -e
  npm ci
  npm run build
  repo=$PWD
  project=$(mktemp -d)/beacon-link
  npm run --silent simwren -- create "$project" --json
  cp docs/pilot/game/* "$project/"
  cd "$project"
  npm install --save-dev playwright-core@1.66.0 --no-audit --no-fund
  node --test beacon.test.ts
  npm run --silent check
  cli=./node_modules/.bin/simwren
  "$cli" playtest --record proof.json --json
  "$cli" playtest --record repeat.json --json
  cmp proof.json repeat.json
  "$cli" replay proof.json --json
  "$cli" inspect proof.json --tick 1 --json
  "$cli" screenshot first.png --width 390 --height 844 --json
  node live.mjs
  node "$repo/docs/pilot/verify.mjs"
)
```
