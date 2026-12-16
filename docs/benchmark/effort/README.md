# Where authors spent time

The [next study](../layout/README.md) tested a reusable interface. Interface work was the largest measured task in all nine Simwren builds across three new games. It took a median 75.24 seconds per build, about half the author time. Both arms passed every game. The SDK median of 148.12 seconds missed the 88.40 second target. Keep private rooms and deployment on hold.

## What to test

Try one optional starter layout with a responsive Canvas area, a player and score display, a match status line and a row of touch controls. Keep the renderer replaceable. Compare that starter with the current one on fresh briefs. Measure interface time and end-to-end time, check human control clarity separately and retain the [roadmap criteria](../../../ROADMAP.md#measure-the-benefit). No SDK change forms part of this study.

The gap to the target is 59.72 seconds. For scale, even a hypothetical zero-cost interface leaves a 73.02 second median after subtracting each SDK build's interface interval. A real layout still needs game-specific art and controls. The measurements cannot distinguish the time for layout, art and input code or predict the savings from a shared layout.

## Paired results

| Measure | Simwren | Plain TypeScript |
| --- | ---: | ---: |
| Passes | 9/9 | 9/9 |
| Failed builds / timeouts | 0 / 0 | 0 / 0 |
| Failed submissions / human interventions | 0 / 0 | 0 / 0 |
| Median time to first pass | 148.12 s | 176.80 s |
| Input tokens | 2,448,091 | 1,855,562 |
| Of those, cached | 2,323,979 | 1,772,249 |
| Output tokens | 53,301 | 62,415 |

Simwren was faster in seven pairs. The median within-pair time ratio was 0.910. The ratio of the two medians was 0.838. Both exceed the target of 0.5. All 18 submissions passed a separate browser rerun, source review and socket tests. One SDK author corrected a local check failure before submission. No human rated controls or clarity. No reliable price was available.

## Median seconds by task

| Task | Simwren | Plain TypeScript |
| --- | ---: | ---: |
| Setup | 10.92 | 0.97 |
| Rules and host | 20.68 | 29.24 |
| Interface | 75.24 | 90.72 |
| Local checks | 18.61 | 23.78 |
| Corrections | 0.00 | 0.00 |
| Submission | 4.14 | 3.83 |
| Mixed | 0.00 | 0.00 |
| Other or unassigned | 13.22 | 17.45 |

Each median uses nine pairs. The columns need not sum to the overall medians. The [protocol](protocol.md) assigns the time before a command to the task the author named, except for the initial wait and gaps before submission. This includes model response time. A command-only measure gives just 44 ms for the median SDK interface file writes and 4.14 s for submission. Shell durations alone miss most author work.

Interface time ranged from 70.11 to 112.34 seconds for the SDK. It led in all nine SDK builds even after assigning each build's entire mixed and unassigned time to its next largest task. It led in all nine plain builds under the original allocation and seven after that stress test. Authors may combine tasks under one label. This test cannot correct a wrong label. Three repetitions of three briefs on one machine give limited evidence about other games.

## Run record

The [measurements](results.json) cover three repetitions per game. Pair IDs start with 1 for Orbit Post, 2 for Echo Chord and 3 for Cloud Lift. The [briefs](briefs.json) and checks were fixed at `b4a0d38`. Authors used fresh contexts, Codex gpt-6.3-astra at high effort, Node 26.15.0, npm 11.16.0, Chrome 156 and the same nine-minute budget. Up to three authors shared one Linux host and a warm npm cache. The instructions separated authors. No filesystem sandbox isolated them. Token counts include the final reply. Times end at the successful submission.

Two launches failed before the author could read a brief. Fresh contexts replaced them. The original plain author in pair 11 recovered after a tool outage. The full 97.79 seconds before its first labelled command count as unassigned. The replacement SDK session started after the plain session in that pair. The host process limit rose temporarily during the Orbit Post trials. All game commands retained the same resource limits. Excluding pair 11 gives medians of 148.09 and 176.60 seconds. The conclusion holds. Do not pool this series with the [previous comparison](../README.md). The briefs, required wire format, labels and environment differ.

The SDK archive from `67043a1` had SHA-256 `cf89dade7f9af4333c2ecf40b472a1d33288a274a41aab2cbf3f74a56212a810`. The [guide](../../agent-guide.md) had SHA-256 `7941d39f8d8bfa34aec74eed22b4b872eb637cb4f957311a885a73ba71ba9f13`. The dataset excludes game source, player payloads, transcripts, credentials and host paths.

## Verification after review

The original times and classifications remain unchanged. We reran the original submissions with stricter checks after the timed study. All 18 passed the direct tests. The private probe now examines entire packets, tries another replacement after acknowledgement and requires a valid next round after a stale input. The cooperative probe requires a legal finish after a premature win attempt. Unexpected disconnects fail the probe.

One extra browser run of the plain build in pair 12 failed during concurrent reruns and passed in isolation. The exact cause is unknown. The race test now records the brief first station with a DOM observer and issues Stop on the local point before it waits for the other screen. All six race builds passed that revision. The other 12 passed their browser reruns. Neither the original authors nor their games received these changes.
