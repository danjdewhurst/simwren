# Seed Dash baseline

[seed-dash.json](seed-dash.json) records the two synthetic bots in
[runSeedDashMatch()](../../examples/seed-dash/match.ts) under rules revision `1`.
Tick 0 is the initial state. For tick `n`, `steps[n - 1]` contains both commands
in slot order and the state after that step. Slot 1 targets the seed at ticks
1, 4, 7 and so on. A `null` command keeps the previous target.

## Regenerate and review

Run these commands from the repository root after `npm ci`. The tests only read
the baseline. This command writes a separate candidate and shows any differences.

```sh
candidate=$(mktemp)
node --input-type=module <<'JS' | ./node_modules/.bin/biome format --stdin-file-path=test/fixtures/seed-dash.json > "$candidate"
import { runSeedDashMatch } from "./examples/seed-dash/match.ts";
const { trace, summary } = runSeedDashMatch();
if (!summary.ok) throw new Error(JSON.stringify(summary));
console.log(JSON.stringify(trace));
JS
diff -u test/fixtures/seed-dash.json "$candidate"
```

Expect no differences for unchanged bots and rules. Revision `1` ends after
51 steps with winner 0 and scores `[5, 1]`. For an intentional rules change,
update [rulesRevision](../../examples/seed-dash/revision.ts) before capture.
Review the initial field, the first changed frame or state, each score change
and the final result against the intended change. Keep the baseline if any
difference lacks an explanation. After review, copy the approved candidate to
`test/fixtures/seed-dash.json`, update the expected result if necessary and run
`npm run check`.
