# Starter layout comparison

Freeze the three briefs, SDK archive, guide and checks before the first run. Follow the [author time protocol](../effort/protocol.md) with three arms per pair ID. Use nine fresh authors per arm and three repetitions per brief. Rotate start order (responsive, minimal, plain → minimal, plain, responsive → plain, responsive, minimal). Run at most three authors concurrently, on the same host with the same resource limits and a warm npm cache. No feedback between builds. Keep attempts and logs private.

Use the common prompt, arm description, effort instructions and [new brief](briefs.json), in that order. Both SDK arms receive the same archive and guide. Insert `--layout responsive` before `--json` in the responsive create command only. Keep the chosen starter as the starting point but allow any edits, including a complete rewrite. Count every attempt against its assigned arm. Record visible reuse separately from assignment. Give each author only their brief path and the same wrapper instructions. Start time is the fresh session start, with dispatch time as fallback if unavailable. Use the first successful submit exit as the stop time. Preserve failures, retries and the 540-second budget. Keep input, cached and output counts if available. Never estimate absent counters.

Use the shared evaluator with these scenarios. Independently repeat verification, run the socket probe and inspect the sources before counting a pass.

- Market Tram (tram) checks movement through stop 1, a point for each player at 2 and 6 and victory at 4. The probe tries right alone and then with both players.
- Wax Seals (seal) checks oak/ash, ash/oak and elm/oak. The probe tries oak alone, a replacement before and after acknowledgement, the rival's packets before reveal, a stale round and a valid second round.
- Pottery Shift (kiln) checks 2, 2, 1, 1, 1. The probe tries a solo action, the wrong player, an invalid amount, an impossible step from four and a legal finish.

Primary decision: compare responsive with plain TypeScript on joint successes. Require at least five matched successes, at least eight responsive passes out of nine, no fewer passes than plain, and a responsive median at most half the plain median. Report minimal versus plain separately. For the layout comparison, use responsive versus minimal joint successes and report both total and interface medians. Keep per-pair ratios separate from ratios of medians. No pooling with earlier trials or claim about human clarity.

## Post-trial verification

For future checks, sample tram positions after the next render when a score changes. In each of the first two private rounds, inspect the rival's packets up to the reveal. After the rival commits, the score change or the next round marks the reveal. If a separate snapshot reveals choices before either marker, use `state.last` with the two choices in slot order as an array or comma-separated string. See the [original limits](README.md#checks-added-after-the-trials).

Run `CHROME_PATH=/path/to/chrome node docs/benchmark/layout/tram.browser.mjs` for a synthetic browser regression. It accepts a position update one frame after a score and rejects a point at the wrong market.
