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

# Crate Drop baseline

[crate-drop/trace.json](crate-drop/trace.json) records the two bots in
[the Crate Drop project](crate-drop/simwren.ts) under rules revision `1`. It
uses [movement and collisions](../../docs/physics.md). Each crate falls under
gravity and lands on the floor. Crate 1 lands at tick 13 and crate 0 at tick 17.
Each bot then pushes its crate toward the other crate. The crates collide
between ticks 33 and 34, exchange velocities and stop at the walls after 68
steps.

## Regenerate and review

Run these commands from the repository root after `npm ci`. The
[fixture test](../crate-drop.test.ts) records a new trace with the CLI and
compares every tick with this file.

```sh
candidate=$(mktemp -u)
(cd test/fixtures/crate-drop && node ../../../src/cli/bin.ts playtest --record "$candidate" --json)
./node_modules/.bin/biome format --stdin-file-path=trace.json < "$candidate" | diff -u test/fixtures/crate-drop/trace.json -
```

Expect no differences for unchanged rules. For an intentional change, update
`rulesRevision` in [simwren.ts](crate-drop/simwren.ts). Inspect the ticks just
before and after each landing and the collision. Copy the approved candidate
over the baseline, then run `npm run check`.
