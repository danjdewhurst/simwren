# Author time protocol

Freeze this plan, the [briefs](briefs.json), [instructions](instructions.md) and evaluator before timing a new build. Use the [paired protocol](../protocol.md) with these changes. Use the same installed SDK from main for all SDK trials, warm npm cache, fresh directories and contexts, identical machine limits, model and effort, no human hints, nine minutes each. Alternate start order within pairs. Repeat each of three briefs three times. The old Relay Garden calibration never enters the results.

## Clock and attribution

Start at the author session timestamp. Stop at the first successful verification, or record time to exit for a failed attempt. Record attempts over 540 seconds as timeouts. Keep the final independent review outside that clock. For each invocation record only the category, UTC start and end milliseconds and exit status. Do not store the command, output or game state in the measurements. Extract token totals (including cache reads) from local session counters after exit. No transcripts or session identifiers in the dataset.

A tag describes the work that produced the command. Count the interval from the previous command's completion through this command's end under the tag. This estimates composition and execution together, including model latency. Keep the initial gap and gaps before submission unassigned. Multiple tasks in one command count as mixed. For concurrent invocations assign all overlapping command time to mixed, and assign no preparation gap to a command that began inside another. Never split or double-count mixed time. Keep execution alone as a sensitivity check. Tags can repeat in any order. Include failed commands, corrections and every verifier attempt. A failed command alone need not mean a defect.

Use the old brief to compare measured and unmeasured command time, warm and cold npm cache, a deliberate failure and retry, and a full browser check. Report measurement limits. A cold npm cache does not imply a cold OS or model cache.

## Decision

Rerun the check and desktop/touch scenario on each submitted build, inspect its source for server authority and rule compliance and use direct sockets for a valid solo move and a positive two-player control. Check private projections, a replacement and a stale round directly. No browser pass overrides a failed independent check. Keep human feedback separate.

Use the original roadmap gate (at least 8/9 SDK passes, at least as many as plain and at most half the plain median on joint successes). Require at least five matched pairs for a time comparison. Report matched medians by task and counts of the largest exclusive task in successful SDK builds. A repeated candidate must lead in a majority and appear across all three briefs. Report mixed and unassigned time separately and test whether assigning all such time to the runner-up changes the conclusion. Report uncertainties, not a causal effect. Keep private rooms and deployment on hold.
