# Paired game creation protocol

The unit of comparison is one pair of independent game builds for the same brief. Keep the [pilot](../pilot/README.md) separate. Freeze all briefs and browser scenarios before the first submission. Do not change the package, requirements or pass criteria between arms or in response to a failed submission.

## Inputs

Each author gets [the same instructions](common.md), one tool description ([SDK](arm-sdk.md) or [plain TypeScript](arm-plain.md)) and one entry from [the briefs](briefs.json). Concatenate them in that order, with the game's name on its own line before its brief. The directory names in these inputs describe the trial layout. Do not give the authors an existing game solution, history from a prior attempt, feedback from the other author or access to the evaluator. Only the SDK arm gets the generated starter and SDK guide.

Use the same model, effort, npm and Node versions, time limit and browser for both arms. Start two fresh contexts for each pair. Alternate which arm starts first. Use the same local CPU set and resource limits. Give both sides separate empty directories and equal access to local tools. Provide a fresh directory and a new context for each repetition. Run three pairs for each game.

## Verification

The author writes an `attempt` directory. From that directory, run the checkout's [verify.sh](verify.sh) with one of `real-time`, `private` or `cooperation`. To expose this as `../verify`, put a wrapper in the parent directory that invokes the script by absolute path with the assigned argument. Run `npm ci` in the evaluator checkout first. Use Linux with Bash, GNU coreutils, Node 24 or later and `CHROME_PATH` set to a Chromium executable. Only run trusted local projects. The command executes their scripts with your user permissions. Keep the temporary logs private. Delete them when you finish the analysis.

The command runs the game's check script and then the [browser evaluator](evaluate.mjs). It starts a loopback server on a free port and uses two separate Chromium contexts at 1280×800 and 390×844. It checks the waiting and active phases, a solo control attempt where possible, two slot identities, visible scores, a canvas, the winner, a stable final state, reset on departure, horizontal overflow and browser errors. The scenarios add these checks.

| Trial | Inputs and expected result |
| --- | --- |
| Harbour Run | Send the first boat to 4,2. Observe every horizontal cell. Move the second to 2,0 and the first to 6,4. Slot 0 wins 2–1. |
| Lantern Pair | Choose matching, different and matching colours. Check the private choice display, an attempted change where enabled, public reveals, round numbers and the 2–1 win. |
| Relay Garden | Try the wrong slot and the wrong action where enabled. Water, shine, water and shine from slots 0, 1, 1 and 0 must produce a shared win at four. |

Review each source and independently repeat the browser test after submission. Check server ownership, solo input, private projections and stale commands directly. A disabled button cannot prove server enforcement. For a solo test, start a fresh room, join one client and use that game's command format and current match identifier. Send a legal first scoring action. Wait long enough to reach the prize or advance a stage. The score must remain zero. For a private game, inspect the outgoing view function and the other player's frames before a reveal. Do not publish private payloads.

## Measures

Allow nine minutes from session start to first successful submission. A failed run may be corrected inside the budget. Count a pass only if the independent browser check and source review agree. Keep timeouts and defects separate. Record the first automated pass even for builds later excluded from the paired analysis. Retain failed submissions and the reason for exclusion. Compare the medians on pairs where both sides passed. Also report the median of the per-pair time ratios. Never assign an arbitrary duration to a failed build.

For the [roadmap target](../../ROADMAP.md#measure-the-benefit), Simwren must pass at least eight of nine trials, match or beat the baseline pass count and halve median elapsed time. Report insufficient evidence when too few pairs qualify. Keep monetary cost unavailable unless a reliable price exists. Token counts are a separate measure. Ask human players about controls and clarity in a separate study before a product decision.
