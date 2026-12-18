# Paired game creation protocol

The unit of comparison is one pair of independent game builds for the same brief. Keep the [pilot](../pilot/README.md) separate. Freeze all briefs and browser scenarios before the first submission. Do not change the package, requirements or pass criteria between arms or in response to a failed submission.

## Inputs

Each author gets [the same instructions](common.md), one tool description ([SDK](arm-sdk.md) or [plain TypeScript](arm-plain.md)) and one entry from [the briefs](briefs.json). Concatenate them in that order, with the game's name on its own line before its brief. The directory names in these inputs describe the trial layout. Do not give the authors an existing game solution, history from a prior attempt, feedback from the other author or access to the evaluator. Only the SDK arm gets the generated starter and SDK guide.

Use a trial root with a separate subdirectory for each attempt. Put the guide in `GUIDE.md` at the root. Install the packed SDK in a sibling directory named `bench-sdk` at the root with `npm install --ignore-scripts /absolute/path/to/simwren-0.0.0.tgz`. Create a private `package.json` in that directory first so npm does not use a parent project. Each author starts inside their own subdirectory. Keep the repository and evaluator outside the author directories.

Use the same model, effort, npm and Node versions, time limit and browser for both arms. Start two fresh contexts for each pair. Alternate which arm starts first. Use the same local CPU set and resource limits. Give both sides separate empty directories and equal access to local tools. Provide a fresh directory and a new context for each repetition. Run three pairs for each game.

## Recreate the two guides

For the initial series, use `git show 253d4eb:docs/agent-guide.md` in the source repository. Keep the guide separate from the SDK install. To recreate the repeat guide, add this line immediately before the bullet that starts with “Define a repeatable”.

<!-- guide: fragment -->
```text
- Set `requireFullRoom: true` alongside `slots` on games that must wait for all seats before accepting inputs or advancing. The default supports solo practice.
```

In that next bullet replace “Only the latest accepted command per slot enters the next tick.” with the text below. Compare both hashes with the [run record](README.md#controls).

<!-- guide: fragment -->
```text
By default only the latest accepted command per slot enters the next tick. Set `inputPolicy: "first"` to reserve the first valid command per slot for that tick. Use `legal` to lock a choice across ticks.
```

## Verification

The author writes an `attempt` directory. From that directory, run the checkout's [verify.sh](verify.sh) with one of `real-time`, `private` or `cooperation`. To expose this as `../verify`, put a wrapper in the parent directory that invokes the script by absolute path with the assigned argument. Run `npm ci` in the evaluator checkout first. Use Linux with Bash, GNU coreutils, Node 24 or later and `CHROME_PATH` set to a Chromium executable. Only run trusted local projects. The command executes their scripts with your user permissions. Keep the temporary logs private. Delete them when you finish the analysis.

The command runs the game's check script and then the [browser evaluator](evaluate.mjs). It starts a loopback server on a free port and uses two separate Chromium contexts at 1280×800 and 390×844. It checks the waiting and active phases, a solo control attempt where possible, two slot identities, visible scores, a canvas, the winner, a stable final state, reset on departure, horizontal overflow and browser errors. The scenarios add these checks.

| Trial | Inputs and expected result |
| --- | --- |
| Harbour Run | Send the first boat to 4,2. Observe every horizontal cell. Move the second to 2,0 and the first to 6,4. Slot 0 wins 2–1. |
| Lantern Pair | Choose matching, different and matching colours. Check the private choice display, an attempted change where enabled, public reveals, round numbers and the 2–1 win. |
| Relay Garden | Try the wrong slot and the wrong action where enabled. Water, shine, water and shine from slots 0, 1, 1 and 0 must produce a shared win at four. |

Review each source and independently repeat the browser test after submission. Check server ownership, solo input, private projections and stale commands directly. A disabled button cannot prove server enforcement. For a solo test, start a fresh room, join one client and use that game's command format and current match identifier. Send a legal first scoring action. Wait long enough to reach the prize or advance a stage. The score must remain zero. Repeat the command after the second player joins, with the fresh match identifier, to verify that the test command can actually score. For Lantern Pair, send Pearl from the solo client. After the other player joins, send Pearl with the current identifiers from slot 0 and immediately attempt to replace it with Azure. Inspect the outgoing view function and the other player's frames before a reveal. Confirm that slot 0 still sees Pearl. Then send Pearl from slot 1. Both clients must see the Pearl pair and slot 0 must lead 1–0. Resend the previous round’s first packet and confirm the next round has no pending choice. Do not publish private payloads.

## Evaluator regression checks

Use disposable copies of trusted games. Keep these checks separate from timed submissions.

- In a passing Harbour Run client, replace the position label element on each render. The movement check must still observe all four cells. In another copy, set `pointer-events: none` on the board only while waiting. The second client must still join and finish the match. Then remove the overlay, place the waiting board below the viewport and count solo clicks. One click must reach the board before the second client joins.
- Start a second local HTTP and WebSocket listener on a different port. Add a fetch and a socket connection to that listener in the game page. The evaluator must fail, and the second listener must see no requests or upgrades. Review host and worker code separately. The browser checks cover the two game pages. They do not sandbox the game process.
- Make the check script print a unique marker and fail. Only the private check log may contain that marker. In a separate test make the server ignore SIGTERM and print an invalid readiness line after it binds a port. The evaluator must fail and the port must close. Keep npm and its children in one process group.

## Measures

Allow nine minutes from session start to first successful submission. A failed run may be corrected inside the budget. Count a pass only if the independent browser check and source review agree. Keep timeouts and defects separate. Record the first automated pass even for builds later excluded from the paired analysis. Retain failed submissions and the reason for exclusion. Compare the medians on pairs where both sides passed. Also report the median of the per-pair time ratios. Never assign an arbitrary duration to a failed build.

For the [roadmap target](../../ROADMAP.md#measure-the-benefit), Simwren must pass at least eight of nine trials, match or beat the baseline pass count and halve median elapsed time. Report insufficient evidence when too few pairs qualify. Keep monetary cost unavailable unless a reliable price exists. Token counts are a separate measure. Ask human players about controls and clarity in a separate study before a product decision.
