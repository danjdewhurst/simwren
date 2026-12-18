# Turn a replay defect into a regression test

Run `npm run --silent regression` in the checkout. The [bonus example](../examples/regression/run.ts) uses synthetic data. The first point raises the score to 1. At tick 2 the old rules cap a two-point bonus at one point, so the score reaches 2 instead of 3. A reset at tick 3 hides the defect from a final-state check. The proposed change removes the cap.

The command prints this report and exits with status 1 if verification fails.

<!-- guide: output -->
```json
{
  "verified": true,
  "before": {"ok": false, "tick": 2, "code": "divergence"},
  "after": {"ok": true, "ticks": 3},
  "fixture": {
    "before": {"ok": false, "tick": 1, "code": "divergence"},
    "after": {"ok": true, "ticks": 1}
  },
  "controls": [{"before": {"ok": true, "ticks": 2}, "after": {"ok": true, "ticks": 2}}]
}
```

## Review a local change

Use trusted, deterministic rules for the same game. Validate decoded traces with `validateTrace` and check their game ID and state schema before use. Supply independent expected states for **every** step, including steps after the defect. A capture records what happened, which can include the bug. Tick zero uses the recorded initial state. For restored matches that state is the starting point.

<!-- guide: fragment -->
```ts
import { reviewReplayFix, replayTrace } from "simwren/testing";
import assert from "node:assert/strict";

const { report, privateReview } = reviewReplayFix({
  trace,
  expected, // expected[0] is the correct state after tick 1
  current: { rules: released, revision: "v1" },
  proposed: { rules: candidate, revision: "v2", patch: reviewedDiff },
  controls: [unaffectedMatch],
});
const failure = privateReview.reproduction;
assert(failure);
assert.equal(replayTrace(released, failure.fixture, "v1").ok, false);
assert.equal(replayTrace(candidate, failure.fixture, "v2").ok, true);
assert(report.verified);
```

Inspect `privateReview.full.before` for the first mismatch, frame, field path and expected and actual values, or the rejected slot. Compare these with the fixture's initial state. The fixture restores the actual preceding matched state and keeps just the failing frame. An initial mismatch needs zero frames. The original tick is `failure.tick`. No mismatch produces a null reproduction. Keep the fixture as a private version 1 trace and rerun it with the [regression test pattern](../test/regression.test.ts).

Verification requires the same failure category and field difference or rejected slot on the fixture, a successful candidate replay of both the fixture and full corrected trace, and at least one same-game control with at least one frame that passes both revisions. All controls must pass unchanged. The SDK clones replay data and writes no files. Review the supplied patch against the candidate separately. The SDK runs the supplied rules directly and never applies or executes patch text. Revision labels identify the rules and do not authenticate code.

Share only `report`. Keep the complete return value, patches, traces, fixtures and errors private. Invalid traces, malformed expected states and mismatched control game IDs raise `TraceValidationError`. Rule exceptions propagate. Neither exception messages nor field paths are safe public diagnostics.
