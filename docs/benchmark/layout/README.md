# Does a responsive starter save time?

**Keep the minimal starter as the default.** It finished sooner than the responsive starter in seven of nine matched builds. All 27 submissions passed, but neither starter met the [roadmap speed target](../../../ROADMAP.md#measure-the-benefit) of 100.784 seconds, half the plain TypeScript median. Keep private rooms and deployment on hold.

| Measure | Responsive | Minimal | Plain TypeScript |
| --- | ---: | ---: | ---: |
| Verified builds | 9/9 | 9/9 | 9/9 |
| Median seconds to first pass | 187.49 | 157.17 | 201.57 |
| Median seconds on interface | 104.69 | 87.81 | 113.39 |
| Input tokens | 2,966,039 | 2,750,293 | 2,153,211 |
| Cached inputs within that total | 2,806,535 | 2,608,251 | 2,038,676 |
| Output tokens | 68,022 | 64,816 | 81,901 |

The responsive median was 7.0% below plain TypeScript. The minimal median was 22.0% below it. Responsive beat plain in seven builds and minimal beat plain in eight. The median of the individual time ratios was 0.888 for responsive versus plain and 0.864 for minimal versus plain.

The difference between the two starter medians was 30.32 seconds. Within individual pairs the median difference was smaller, at 6.26 seconds more for responsive. The median responsive-to-minimal time ratio was 1.028. This small sample gives no reliable estimate of the effect on other games.

## Matched builds

Each row shows seconds from session start to the first successful verification. Each author saw one [brief](briefs.json) and one assigned approach.

| Pair | Game | Responsive | Minimal | Plain TypeScript |
| --- | --- | ---: | ---: | ---: |
| 11 | Market Tram | 191.06 | 210.77 | 181.78 |
| 12 | Market Tram | 166.91 | 150.65 | 201.57 |
| 13 | Market Tram | 211.86 | 206.02 | 269.35 |
| 21 | Wax Seals | 180.32 | 154.22 | 249.32 |
| 22 | Wax Seals | 187.49 | 157.17 | 179.79 |
| 23 | Wax Seals | 201.46 | 199.92 | 222.22 |
| 31 | Pottery Shift | 180.06 | 157.14 | 194.35 |
| 32 | Pottery Shift | 235.13 | 228.87 | 264.79 |
| 33 | Pottery Shift | 143.82 | 156.72 | 181.16 |

All 27 passed their first submission and a separate browser rerun, direct socket probes and source review. No build timed out or needed human help. Before submission, one minimal setup command (13) and three responsive checks (22, 23, 33) returned nonzero status. Their time stays in the results. Human players have yet to rate the controls or clarity.

## Where the time went

| Median seconds per task | Responsive | Minimal | Plain TypeScript |
| --- | ---: | ---: | ---: |
| Setup | 15.36 | 8.73 | 1.05 |
| Rules and host | 25.07 | 28.85 | 31.33 |
| Interface | 104.69 | 87.81 | 113.39 |
| Local checks | 24.61 | 17.53 | 30.72 |
| Corrections | 0.00 | 3.89 | 5.94 |
| Submission | 4.10 | 3.94 | 3.79 |
| Mixed | 0.00 | 0.00 | 0.00 |
| Other or unassigned | 11.22 | 12.04 | 15.45 |

Interface work took the most time in every build, even if the second-largest task received all mixed and unassigned time. The [clock](../effort/protocol.md#clock-and-attribution) attributes preparation time to the next command's label. Authors chose the labels. Model latency, artwork, controls and layout can all contribute to interface time. Medians need not add up to the total.

The trial tested which starter agents received. They could replace the entire interface. In an exploratory check after submission, each responsive project matched only 0–4 of the starter's 31 distinct CSS blocks and 2–17 of 60 longer client lines. Edits can hide reuse and generic styles can match by chance. A [follow-up with 18 fresh authors](../reuse/README.md) tested explicit instructions to retain the layout. Authors kept more starter code in all nine pairs. The median time to first pass did not improve.

## Run record

On 16 December 2026, 27 fresh Codex sessions used gpt-6.3-astra at high effort. Up to three ran at once on one Linux host with Node 26.15.0, npm 11.16.0, Chrome 156, a warm npm cache and a nine-minute limit per build. Start order rotated. The wrapper limited each command to 384 tasks and 2 GiB. Instructions separated the author directories without a filesystem sandbox. Execution times can vary with concurrent load and cache state. Do not pool these results with earlier briefs.

Both SDK arms used one private archive from `4211f61` plus the responsive layout changes. Its SHA-256 was `997268c4b5a80e27be6cbf0064b0895e22fff39fdb4afd820af071a3ea582703`. The guide's SHA-256 was `5a404433c0418e0e16e733e840bb21070e8b2de1ae0bb2d38f966f664a96a06a`. The [protocol](protocol.md), briefs and checks stayed fixed throughout. Each fresh session first read its assigned brief with `date -u; cat PATH`. All further commands used the wrapper. Session start times and token totals through the final reply came from local Codex counters. No reliable monetary cost was available.

The [measurements](results.json) follow the [record format](../effort/protocol.md#record-format). They exclude game sources, host paths, player packets, session IDs and transcripts. For responsive builds, `sharedStyleBlocks` counts distinct matching innermost brace contents in the inline style after removal of whitespace and trailing semicolons. `sharedClientLines` counts distinct matching lines in `client.ts` with at least 20 non-whitespace characters after removal of whitespace. Both compare the submitted files to the generated starter. Neither affects eligibility.

## Checks added after the trials

The [trial template](https://github.com/danjdewhurst/simwren/tree/caedef18f9a66b4dd361d606978c943889337637/templates/starter/responsive) predates the rematch control change. The [original checks](https://github.com/danjdewhurst/simwren/tree/4072473e7f9b6e748c3494b592ec4ea8912dfe89/docs/benchmark) observed the tram score sequence and final position without capturing both intermediate scoring positions. The private probe checked the rival's packets during a fixed interval in round one. It could miss a delayed disclosure or a second-round disclosure. Future runs check both clients' positions at each tram point and inspect rival packets until each of the first two reveals.

The earlier text comparison could miss CSS in pages with multiple style elements. The current tool collects all inline style elements. We retained only records and fingerprints, so we cannot repeat the stronger checks on the 45 submissions across both studies. The original pass counts, times and overlap measurements remain unchanged.

Run the comparison and regressions from the checkout after `npm ci`.

<!-- guide: checkout -->
```sh
node docs/benchmark/layout/analyze.mjs
node --test docs/benchmark/effort/*.test.mjs docs/benchmark/layout/*.test.mjs
```
