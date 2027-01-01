# Private fair-play diagnostics

> **Deprecated from 0.4.3.** Version 0.6.0 can remove `simwren/fair-play`. See the [replacement](release.md#deprecated-modules).

Use `simwren/fair-play` in a custom server or an offline review. The stock room has no monitor. This optional observer never changes commands, scores or room access. A review flag calls for human investigation. Never use it for automatic sanctions.

<!-- guide: sdk -->
```ts
import { createFairPlay } from "simwren/fair-play";

const monitor = createFairPlay({
  maxCommandsPerTick: 3, maxDistancePerTick: 1, minActionTicks: 3, capacity: 64
});
monitor.observe({
  tick: 1, validCommands: 2, invalidCommands: 0,
  distance: 20, acted: false, exempt: { movement: true }
});
const { evidence, dropped } = monitor.snapshot();
```

Create one monitor per server-assigned slot per match. Preserve it when the same player resumes. Replace it on slot reuse or a match reset. For each step, count arrivals before the room selects the first or last valid input. Use `acceptsCommand(game, state, slot, input)` against the pre-step state. Follow the game's normalization and validation rules. Discard invalid commands as usual. After the step, submit one sample with the host's tick, counts, distance between authoritative positions and whether the tracked action occurred. Derive exemptions from server events such as a granted portal or a verified resume. Never copy sample fields from client reports.

| Rule | Observation | Decision |
| --- | --- | --- |
| command | Number of rejected commands above zero | invalid |
| command-rate | Valid arrivals above maxCommandsPerTick | review |
| movement | Distance in game units above maxDistancePerTick | review |
| action-timing | Ticks since the previous action below minActionTicks | review |

Omit any threshold to disable that check. Equality passes. Set `exempt.commandRate`, `exempt.movement` or `exempt.actionTiming` to true to skip just that check for one sample. Invalid commands always count. The first action sets the baseline. Every action updates it, even after an exemption or a flag. Track one action category per monitor. The boolean cannot distinguish multiple actions within a step.

Ticks, counts and tick or count limits must be non-negative safe integers. Ticks must strictly increase. Gaps affect action intervals, but distance and counts always describe one step. Distances and their limits must be finite and non-negative. Invalid numbers raise RangeError. A non-boolean acted value raises TypeError. Correct the sample before retry. Keep diagnostics outside game rules and handle errors separately from match outcomes.

## Delayed commands

Use `burstAllowance` with `maxCommandsPerTick` to carry unused capacity into the next observed tick. The balance starts at zero. Its cap defaults to zero, so the strict limit remains the default. Both the cap and the combined limit must be non-negative safe integers. A gap clears old credit. A command-rate exemption clears credit and earns none. The evidence limit includes the credit available for that tick. Invalid commands never consume credit and always produce evidence.

With a limit of three and an allowance of one, an idle tick permits four valid arrivals on the next tick. A second consecutive batch of four triggers review. This setting removes the one false positive across the four legal fixtures. It also tolerates a short excess after a quiet tick regardless of its cause. Compare the strict `falsePositives` and `withAllowance` lists before you select a policy.

## Retention

Each snapshot copies the most recent records in table order within each tick, oldest tick first. Each record contains only tick, rule, decision, observed and limit. Capacity defaults to 64 records per monitor (integer 1–4096). Each overwrite increments dropped. The monitor retains no player IDs, commands, positions or credentials. It writes no files and has no time expiry. Release the monitor and all copies at match end. Keep snapshots out of client views, public logs and analytics. Restrict any separate export to authorized reviewers and delete it after review.

## Replay and false positives

Run `node examples/fair-play/run.ts` from the checkout. The revision 1 synthetic fixtures replay arrival batches through game validation and a deterministic step. Ordinary match traces omit rejected and replaced commands, so they cannot reconstruct arrival rates.

One of four legal fixtures triggers review. Latency delivers four valid commands together at tick 2 against a limit of three. A three-command burst passes. A verified reconnect permits a quick action and a granted teleport permits a 20-unit jump. The other fixtures expose an injected 13-unit move, two actions one tick apart and two rejected commands. A host defect can cause an impossible move. Check the rules revision, server events and network conditions before drawing conclusions. These fixtures do not estimate live error rates.
