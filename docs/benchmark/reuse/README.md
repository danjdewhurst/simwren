# Does an explicit layout instruction save time?

**The reuse prompt increased code reuse and cut median interface time by 15.1%. It missed the primary goal of a lower median time to first pass.** Use the [extra paragraph](instruction.md) when you want to preserve the responsive starter. Keep the minimal default.

| Measure | Standard prompt | Reuse prompt |
| --- | ---: | ---: |
| Verified first submissions | 9/9 | 9/9 |
| Median seconds to first pass | 164.62 | 169.39 |
| Median seconds on interface | 103.14 | 87.53 |
| Median matching CSS blocks out of 31 | 2 | 20 |
| Median matching client lines out of 60 | 5 | 24 |
| Input tokens, including cached tokens | 2,813,421 | 3,199,824 |
| Cached input tokens | 2,663,747 | 3,045,449 |
| Output tokens | 66,903 | 60,950 |

Both groups received the same responsive starter. The [protocol](protocol.md) required a lower group median with at least as many passes. This trial did not retest the [roadmap target](../../../ROADMAP.md#measure-the-benefit) against plain TypeScript. Its results stand apart from the [earlier layout trial](../layout/README.md).

## Matched builds

Each pair used two fresh agents and one [brief](../layout/briefs.json). Times are in seconds. The ratio divides reuse time by standard time for the whole build.

| Pair | Game | Standard total | Reuse total | Ratio | Standard interface | Reuse interface |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 11 | Market Tram | 196.06 | 242.18 | 1.24 | 105.11 | 99.23 |
| 12 | Market Tram | 237.40 | 137.94 | 0.58 | 119.13 | 66.89 |
| 13 | Market Tram | 212.62 | 176.42 | 0.83 | 111.06 | 119.22 |
| 21 | Wax Seals | 159.49 | 227.28 | 1.43 | 90.01 | 103.97 |
| 22 | Wax Seals | 191.46 | 124.30 | 0.65 | 111.04 | 57.00 |
| 23 | Wax Seals | 164.62 | 155.70 | 0.95 | 80.43 | 71.77 |
| 31 | Pottery Shift | 156.63 | 148.30 | 0.95 | 103.14 | 72.17 |
| 32 | Pottery Shift | 157.57 | 169.39 | 1.08 | 95.02 | 92.53 |
| 33 | Pottery Shift | 161.58 | 180.48 | 1.12 | 84.47 | 87.53 |

The reuse prompt finished sooner in five pairs. The median within-pair saving was 8.33 seconds and the median ratio was 0.947. Individual results ranged from a 99.46 second saving to a 67.80 second delay. The two group medians came from different pairs (23 and 32), so their difference can have the opposite sign. Nine pairs give little evidence of a consistent total speed gain.

Interface time fell in six pairs, with a median within-pair saving of 5.88 seconds. It was the largest task in all 18 builds. The [clock](../effort/protocol.md#clock-and-attribution) assigns preparation time to the next command's label. Agents chose those labels. This measure includes artwork, controls and model latency. It cannot isolate time spent on layout alone.

Both [text overlap measures](protocol.md) rose in every pair. The counts can miss edited code and include coincidental matches. They do not measure visual quality or ease of play. Human feedback remains open.

## Run record

On 16 December 2026, 18 fresh Codex sessions used gpt-6.3-astra at high effort. The trial used the [same private archive and guide](../layout/README.md#run-record), Node 26.15.0, npm 11.16.0, Chrome 156 and a warm npm cache on one Linux host. Prompt order alternated. Up to three authors ran at once, each with nine minutes. The wrapper limited each command to 384 tasks and 2 GiB. Instructions kept the directories separate. Host load and cache state could affect times.

Every first submission passed independent browser checks at 1280 × 800 and 390 × 844 with touch emulation on the smaller viewport, direct socket probes and source review. No author exceeded the budget or needed human help. Nine builds had a nonzero command exit before submission, including three local check timeouts. All elapsed times include those attempts.

The [measurements](results.json) use the [author time record format](../effort/protocol.md#record-format). The standard prompt has the label `control`. Local session counters supplied start times and token counts through the final reply. No reliable price was available. The records exclude game sources, session IDs, transcripts and host paths.

The [post-trial review](../layout/README.md#checks-added-after-the-trials) explains limitations of the original browser, privacy and CSS checks. The original records predate these changes.

Run the analysis and tests from the checkout after `npm ci`.

<!-- guide: checkout -->
```sh
node docs/benchmark/reuse/analyze.mjs
node --test docs/benchmark/effort/*.test.mjs docs/benchmark/layout/*.test.mjs docs/benchmark/reuse/*.test.mjs
```

To measure overlap on a new submission, run `node docs/benchmark/reuse/overlap.mjs PATH` where PATH contains the submitted `index.html` and `client.ts`. Supply a second directory argument to use a frozen starter in place of the current template. The study limits of 31 blocks and 60 lines apply to the trial starter only.
