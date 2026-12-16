# Game creation with and without Simwren

**Decision** — Keep private rooms on hold. The [roadmap](../../ROADMAP.md#measure-the-benefit) calls for at least eight SDK passes out of nine, at least as many passes as the baseline and half the median time on matched successes. The initial run met only the first condition. The repeat met both pass criteria but missed the speed target. In the repeat the SDK median was 8.5% below the plain TypeScript median. The median within-pair reduction was 1.2%. These results measure creation from short briefs on one host.

See the [author time study](effort/README.md) for a separate comparison on three new briefs with task-level measurements.

## Results

| Series | SDK passes | Plain passes | Matched pairs | SDK median | Plain median | Half the plain median | Median of SDK / plain by pair | SDK faster |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| [Initial](results.csv) | 8/9 | 9/9 | 8 | 224.61 s | 227.21 s | 113.60 s | 1.011 | 4/8 |
| [Repeat](repeat.csv) | 9/9 | 9/9 | 9 | 192.69 s | 210.51 s | 105.26 s | 0.988 | 6/9 |

The medians in each row use only pairs where both builds passed. The last two columns compare each SDK build with its own baseline. These measures can differ because the median of ratios and the ratio of medians use different orderings. The two series use separate authors. Do not pool their results.

| Series | Arm | Input tokens | Of those, cached | Output tokens |
| --- | --- | ---: | ---: | ---: |
| Initial | SDK | 3,489,822 | 3,312,865 | 78,088 |
| Initial | Plain | 2,380,511 | 2,253,600 | 86,857 |
| Repeat | SDK | 2,935,961 | 2,778,933 | 71,316 |
| Repeat | Plain | 2,089,278 | 1,970,736 | 80,870 |

### First series

All 18 authors passed the automated test on their first submission. All 18 builds passed a separate rerun. None timed out. The median time inside the final verifier was 5.38 seconds for the SDK and 5.16 for plain TypeScript. Even an instant final check would leave almost all the gap to the speed target.

The SDK submission for Harbour Run in pair 13 failed the direct solo check. The interface suppressed a solo move, but a valid WebSocket command reached the server and scored. The client sent the current match ID and the first prize coordinates (4, 2). The score reached one after four moves with no second player present. This excludes the pair from the timing comparison. The raw file retains its time to automated pass. All six Lantern Pair games kept unrevealed choices private, locked the first command and rejected the old command in the next round.

Six of nine SDK hosts included their own socket count or readiness check. All three SDK implementations of Lantern Pair reserved the first valid choice with extra mutable state. These were the most frequent repeated host tasks we observed. We did not time each task separately. [#43](https://github.com/danjdewhurst/simwren/pull/43) added `requireFullRoom: true`. [#45](https://github.com/danjdewhurst/simwren/pull/45) added `inputPolicy: "first"`. With the first option enabled, a separate copy of the failed game held at zero with one player and scored with two. Its original failure still counts.

### Repeat

All 18 builds passed on their first submission and passed independent browser checks and source review. None timed out. Every SDK game used the full-room option. None needed to count sockets in the host. All 18 servers kept the score at zero during the solo test. The median final verification took 5.83 seconds for the SDK and 4.96 for plain TypeScript.

All three SDK builds of Lantern Pair selected the first-command option. Each kept a choice locked after the tick through the game rules. None needed a separate mutable reservation in the host. All six private games passed the direct two-choice, privacy and stale-command checks. The SDK author in pair 21 corrected two shell quotation errors before submission. The elapsed time includes those corrections.

## Controls

Each series used three [briefs](briefs.json), three fresh pairs per brief and a nine-minute limit per attempt. Pair 23 means brief 2, repetition 3. The two authors started a few seconds apart. The SDK author went first in pair 11 of the first series. Order alternated after each pair and reversed in the repeat. Both authors used Codex Personal, gpt-6.3-astra at high effort, full local tools, Node 26.15.0, npm 11.21.3, Playwright Core 1.66.0 and Chrome 156.0.8078.47 on Linux. Each shell command had the same six logical CPUs, 2 GiB memory limit, 384-task limit and reduced thread pools. The two sides shared host load, the npm cache and service capacity.

Every context started without conversation history. Each received [the common requirements](common.md), one arm description and the assigned game. The common instructions required strict TypeScript, a server-owned game, Canvas, exact visible labels and touch controls. The [baseline](arm-plain.md) used plain TypeScript and `ws`. The [SDK arm](arm-sdk.md) could use the private package, its public types, a short guide and the generated starter. Bots and replay were optional for both. The [pilot](../pilot/README.md) tested those features separately. No human gave hints or edited submissions. Limits on access to other attempts and the evaluator were instructions on a shared host. The solution directories were separate. Reviewers knew the arm.

The briefs and browser scenarios stayed fixed during both series. The first SDK archive came from `ee6fdf9af6379b60af1242a1a4edf531629dd761` (#40). The second combined it with `2aab62b7d9148137124e89d50b48d254faa68a07` (#43 and #45) via `git merge-tree --write-tree`, then a clean build and local pack. Its tree was `e2ea863868b888b554f9565d376da20d455600e9`. This was a local test build. Neither archive went to a registry.

| Input | SHA-256 |
| --- | --- |
| Initial archive | `5d5cf54e8ee676db5048a5aaebc6482bddadf71c9110261c663e6dc624b03360` |
| Repeat archive | `a522fdce6b14f0150ea3d72f72cf0b97f69a813300e7a0f6c0a0727eb1da322a` |
| Initial guide from `253d4eb:docs/agent-guide.md` | `54f360604ce38f4007416bc4b506e26d6974e06452b1fc1f8b0274d1ab15e0c2` |
| Repeat guide | `c3f951b9c1a0a88d86c57974708d82d5c4401dd5087c9986fa30edaec86f3c89` |
| Three briefs | `39941e87f5007ff050b8beb617355d89c31e4d150312ab20a04d1a7f66e35284` |
| Original submission wrapper template | `3439c10a94a8f9dea1d2f32886459cf8f4718934dda280e57bfde0df5f560465` |
| Original browser evaluator | `d2db8ac89d8817676ccad5897f195cf724bbf39470b5f05fab5935c0fb9efe9c` |

The repeat guide added the full-room option and replaced the sentence about the latest command with the default plus the first-command option. The current [agent guide](../agent-guide.md) describes those options in a separate section and uses a temporary directory for the example trace. The published [verification command](verify.sh) uses private temporary logs. The [evaluator](evaluate.mjs) omits private frame samples and screen text from the original diagnostic output. The published tools include post-trial fixes. They limit the launch command, stop the server group, keep raw diagnostics private, restrict traffic on the game pages, click through the normal mouse path on a solo screen and re-read replaced position labels. The game objectives and score sequences remain the same. The tables use the frozen evaluator. The published tools did not determine the historical times or pass counts. Use the [protocol](protocol.md) to run fresh attempts.

## Data definitions

Run `node docs/benchmark/summary.mjs` from the repository root to check the tables and calculate both series. Each CSV contains one row per author. The UTC start comes from local session telemetry. For the first successful submission, the verifier records `submitUTC` before the project check and `passUTC` after the browser scenario. The median verification time uses all automated passes, including any that failed the later source review. Elapsed seconds include installation, coding, local checks, mistakes and submission. A browser pass still needs independent verification and source review. A failed submission is a verifier invocation that returned a failure. It does not count private test runs or edits before submission.

Input tokens include cache reads. Output and input counts cover the whole author session, including the short final report. They exclude independent review. No reliable monetary price was available. No OpenTelemetry data was used. The SHA-256 source digest covers sorted relative file names and contents separated and terminated by NUL bytes. It includes TypeScript, JavaScript, MJS, CJS, HTML, CSS, `package.json` and `tsconfig.json`. It excludes `node_modules`, `dist`, `build` and `.git`. Local dependency paths can change a digest. These identifiers distinguish submissions. They cannot reconstruct a game. The repository excludes the solutions, transcripts, private frames and machine paths.

## Limits

The briefs sampled three small games. Each pair had the same target behaviour and very specific interface requirements. The checks cover one match path, departure, selected invalid commands and the source-level rules. They cannot prove every layout, simultaneous edge case or game state. For example, Harbour Run did not specify whether a boat already on a newly spawned prize should score on the next tick. Some implementations require another move. We did not score that distinction. Device emulation cannot establish how easy a game is to learn or play. Human feedback on controls and clarity is still absent.

The repeat reuses the briefs with fresh authors. It tests the revised workflow on these tasks. It cannot separate the effects of the package changes, guide edits, host load and model variation. A future comparison should reserve new briefs and measure how much time goes to the interface, rules, integration and tests.
