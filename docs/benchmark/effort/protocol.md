# Author time protocol

Freeze this plan, the [briefs](briefs.json), [instructions](instructions.md) and evaluator before timing a new build. Use the [paired protocol](../protocol.md) with these changes. Use the same installed SDK from main for all SDK trials, warm npm cache, fresh directories and contexts, identical machine limits, model and effort, no human hints, nine minutes each. Alternate start order within pairs. Repeat each of three briefs three times. The old Relay Garden calibration never enters the results.

## Clock and attribution

Start at the author session timestamp. Stop at the first successful verification, or record time to exit for a failed attempt. Record attempts over 540 seconds as timeouts. Keep the final independent review outside that clock. For each invocation record only the category, UTC start and end milliseconds and exit status. Do not store the command, output or game state in the measurements. Extract token totals (including cache reads) from local session counters after exit. No transcripts or session identifiers in the dataset.

A tag describes the work that produced the command. Count the interval from the previous command's completion through this command's end under the tag. This estimates composition and execution together, including model latency. Keep the initial gap and gaps before submission unassigned. Multiple tasks in one command count as mixed. For concurrent invocations assign all overlapping command time to mixed, and assign no preparation gap to a command that began inside another. Never split or double-count mixed time. Keep execution alone as a sensitivity check. Tags can repeat in any order. Include failed commands, corrections and every verifier attempt. A failed command alone need not mean a defect.

Use the old brief to compare measured and unmeasured command time, warm and cold npm cache, a deliberate failure and retry, and a full browser check. Report measurement limits. A cold npm cache does not imply a cold OS or model cache.

## Decision

Rerun the check and desktop/touch scenario on each submitted build, inspect its source for server authority and rule compliance and use direct sockets for a valid solo move and a positive two-player control. Check private projections, a replacement and a stale round directly. No browser pass overrides a failed independent check. Keep human feedback separate.

Use the original roadmap gate (at least 8/9 SDK passes, at least as many as plain and at most half the plain median on joint successes). Require at least five matched pairs for a time comparison. Report matched medians by task and counts of the largest exclusive task in successful SDK builds. A repeated candidate must lead in a majority and appear across all three briefs. Report mixed and unassigned time separately and test whether assigning all such time to the runner-up changes the conclusion. Report uncertainties, not a causal effect. Keep private rooms and deployment on hold.

## Reproduction

Use Linux with Bash 5, systemd user services and Chrome. Run `npm ci` in the checkout. Create a private temporary root, copy [run](run) there and place [evaluate.mjs](../evaluate.mjs) and this `effort` directory side by side in the root. Link the checkout's `node_modules` there for Playwright. Put the current guide in `GUIDE.md` and install the SDK archive in `bench-sdk` as in the earlier protocol. Supply the same Node and npm paths to all authors. The wrapper limits each command to 384 tasks and 2 GiB. It expects Chrome at `/usr/bin/google-chrome` and a trusted local user. The author directions restrict access by instruction only. This is not a sandbox.

Give each author a fresh subdirectory and link [verify](verify) as `verify` there. Write the scenario key to `scenario`. Concatenate [common.md](../common.md), the relevant [SDK](../arm-sdk.md) or [plain](../arm-plain.md) description, [instructions.md](instructions.md), name and brief, separated by newlines. Substitute the subdirectory path for `ASSIGNED`. Give each author only the path to their own brief and directions to read it first with `date -u; cat PATH`, use the supplied wrapper for all further commands and stop on first pass. Keep one fresh context per build. Never share the prior implementation, evaluator or author transcript.

The wrapper appends rows to `events` in the assigned directory. Subtract the session start in epoch milliseconds from both times. Record a successful submission at wrapper exit. Repeat verification separately from `attempt` with `../verify`, then run `node ../../evaluate.mjs KIND --probe` with the assigned key. Redirect both streams of any direct evaluator calls to private storage or discard them. Keep trial logs outside the repository. Inspect all rules, input validation and host code. Check TypeScript strict mode and the actual check script.

| Key | Browser sequence | Independent socket control |
| --- | --- | --- |
| orbit | Advance to station 2, stop, have the rival reverse to 4 and stop, then reverse across zero to 9. Check 2–1. | Send forward alone and with two players. Require the initial positions alone and one point with the rival present. |
| chord | Low/mid, high/low, mid/high. Verify first choice privacy, last reveal and a 2–1 result. | Send low alone. With two players try to replace low with mid, inspect the rival's frames, resolve against mid for a point and retry round one. |
| lift | Alternate two, two, one, one for a shared win at six. | Send two alone. With both players try the wrong player and an invalid amount. Repeat the valid move, advance to four and reject a premature six. |

The independent checks supplement source review. The private probe checks complete packets for a new literal low note relative to the prior public frame. It retries a replacement after acknowledgement. A legal follow-up must succeed after a stale choice or a premature win attempt. Inspect the projection for alternate encodings. For the real-time game the browser must issue stop before a courier crosses the next prize. Scheduling delays can cause a missed stop. Record any retries.

## Calibration on Relay Garden

Use a copy of the old plain TypeScript submission for pair 31 with its original lockfile. The old cooperation browser scenario took 3.850 s including the project check. A cold `npm ci` with a new cache took 748 ms. An offline repeat with the populated cache took 547 ms. Each is one observation. A controlled check required a marker after the tests. A missing marker produced status 1 in 724 ms. Creating it took 16 ms. The identical check passed in 717 ms. No author trial used this marker.

On this host 30 alternating pairs of no-op shells took a median 10.76 ms without the clock and file append, and 10.95 ms with them. Both used the same systemd launcher. This estimates recorder cost only. It excludes the effect of labels on the model's work. The calibration does not estimate model cache effects. Report cached inputs separately for every build.

## Record format

Each result has a two-digit pair ID (brief number, then repetition), arm, ISO UTC session start and elapsed milliseconds. Each event lists the tag, relative start and end in milliseconds and process exit code. Read each wrapper line as four whitespace-separated fields. Keep all events through the first successful submission. The independent browser, probe and source fields record separate Boolean outcomes. Count human interventions only. Session counters give input tokens, cached input tokens included in that total, and output tokens through the brief final reply. Do not copy raw session records.

For each build, hash sorted relative paths and contents as UTF-8 path, NUL, file bytes, NUL, repeated, with SHA-256. Include .ts, .js, .mjs, .css, .html, package.json and tsconfig.json. Exclude node_modules, dist, build, out and .git. Local SDK paths affect these fingerprints. The public evidence cannot reconstruct an author's game.

Run `node docs/benchmark/effort/analyze.mjs` to validate the pairs and reproduce the report. Run `node --test docs/benchmark/effort/*.test.mjs` for synthetic interval, sample, threshold and socket regressions. Both CI jobs also run these tests and validate the recorded data separately from the SDK tests. A disposable server that permits solo points must fail the probe. One that ignores every valid command must also fail.
