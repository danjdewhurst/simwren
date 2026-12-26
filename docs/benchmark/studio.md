# Studio workflow benchmark v2

Use a clean checkout with Node 24 or 26, npm, Git and Chrome. Run `npm ci`. Use a quiet host and the same browser binary, GPU configuration and machine limits on both revisions. Keep the JSON reports outside the checkout.

<!-- guide: manual -->
```sh
export CHROME_PATH=/usr/bin/google-chrome
npm run --silent benchmark:studio -- rename 3 > /tmp/rename.json
npm run --silent benchmark:studio -- fork 3 > /tmp/fork.json
```

The [protocol](../../test/study/protocol.ts) freezes the briefs, layout seeds and expected outcomes. The [runner](../../test/study/run.ts) includes the evaluator revision, OS, CPU, visible parallelism, physical RAM, Node, Playwright, browser version and SHA-256 of each generated level. Compare only matching hashes and versions of the protocol. Version 2 has new layouts for both seeds, so do not compare its results with version 1 reports. The runner refuses version 1 session files. Record any container limits separately. Rerun each revision in alternate order. Use 1–10 pairs per command.

## Tasks and scoring

- Use **rename** (seed 42) for calibration. Rename the starting level to Reed Hollow. Save the entire project.
- Reserve **fork** (seed 127) for evaluation after the procedure and tools are frozen. Preserve the original, make a copy called North Pier, set it as the start and save both. This public holdout checks transfer to another task. It is unsuitable as a secret model evaluation.

Each script trial drives Studio in a 1280 × 850 Chrome page. A cold trial starts with a fresh browser process and context. The warm trial opens a new page in the same context on the same host. Both clear local storage before navigation. The host, filesystem cache and Node process can be warm throughout. Warm denotes the second attempt even if the cold task failed. Inspect failure counts before comparisons.

The evaluator parses the download and checks the level count, start, names, absence of exits and all playable level data. It ignores internal IDs and unused editor metadata. It derives a route from the edited layout and verifies victory in the actual solo simulation. A script failure gives a nonzero exit and a stage or validation reason. A setup failure such as a missing browser aborts the run.

## Author and agent sessions

Use `node test/study/run.ts fixture rename > /tmp/scene.json` after the build. Substitute `fork` for the held-out task. Give each author only the assigned brief, project and Studio access. Start a new agent context per trial. Withhold the evaluator, other brief and reference answers. Use the same cold/warm procedure and keep each cohort, tool version, machine and model configuration separate. Store those details with the report. The automatic metadata identifies the evaluator machine.

Measure integer milliseconds from brief delivery until submission or abandonment. Stop at nine minutes. Count each unsolicited correction, hint or manual takeover as one intervention. Record every attempt, including failures. Keep commands, identities and transcripts out of the dataset. Use trusted local session files. For a submission replace the failure field below with `"project"` and the actual JSON object. The scorer determines success. Use `"abandoned"` for early exits. This synthetic example shows the timeout format.

<!-- guide: data -->
```json
{"version":2,"cohort":"agent","rows":[{"task":"rename","phase":"cold","authorMs":540000,"interventions":0,"failure":"timeout"}]}
```

Use `agent` or `human` and 1–500 rows within 4 MiB. Run `node test/study/run.ts sessions /tmp/sessions.json`. The output omits submissions. Recorded author time and intervention counts depend on the observer. Script timings and zero interventions describe automation only. Never pool them with participant results.

## Read the comparison

The JSON groups attempts by task and phase. Each metric gives the sample size, arithmetic mean and sample variance in squared units. A single observation has null variance. Missing metrics are null. Check completion counts and failure reasons first. Time and interventions cover all attempts. Performance statistics cover successful trials only.

- Script author time spans navigation through download and parse. It excludes the separate evaluation and Playtest on a successful save.
- Tick cost is mean microseconds per command in a headless replay after route discovery.
- Frame cost is mean CPU-side wall time between Three.js scene callbacks across 30 Playtest renders while player 1 walks left and right. It excludes browser idle time and cannot isolate GPU time. A measurement failure preserves the edit score and fails the script command.
- Heap bytes are a single Chrome JS heap sample after Playtest. Network bytes sum Chrome's encoded lengths for completed page requests through the sample. They exclude WebSocket traffic and transport overhead.
- Imported sessions have no automatic browser counters. The [synthetic tests](../../test/study.test.ts) check failure accounting, variance, missing measurements and the held-out edit.
