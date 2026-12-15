# Simwren roadmap

**First release goal** — Give an agent a short brief and a clean checkout. It creates a 2D browser game, tests it with bots, fixes a defect from a replay and deploys a private match that two people can finish.

The first question is whether Simwren saves development time. Test that locally before investing in hosting. The milestones below are proposals in dependency order. Advance when the acceptance test passes.

## Starting point

[Seed Dash](examples/seed-dash) runs in one authoritative WebSocket room. Its two bots finish in 51 ticks with a 5–1 score. The [playtest](examples/seed-dash/playtest.ts) compares the final state after replay. It discards the input history on exit. Every client sees the full state, and each roster change resets the match.

## Build order

| Order | Milestone | What it unlocks |
| --- | --- | --- |
| 1 · Next | Reproduce a defect | An agent can locate the first wrong tick without a browser. |
| 2 | Build a second game | A different genre tests which parts of the engine are reusable. |
| 3 | Create games from a brief | A fresh agent can use the public API and CLI without help. |
| 4 | Run independent matches | Friends can join a private room and resume after a disconnect. |
| 5 | Ship a self-hosted alpha | An agent can deploy, verify and roll back a playable game. |

### 1. Reproduce a defect

The current check can miss a score error that corrects itself before the match ends. Use that case as the first regression test.

1. Save a known-good Seed Dash run as a versioned fixture. Include the rules revision, initial state, ordered input frames and expected state at each tick.
2. Extract a headless runner from the example. Let each game supply bots, end conditions and assertions. Bound the run by a tick budget.
3. Add a replay command that reads the fixture in a fresh process. Report the first mismatch as JSON with tick, input, field path, expected value and actual value. Return a nonzero exit code on failure.
4. Reuse the recorder in the server. Capture the commands the simulation actually accepted per tick. Start a new trace at each roster reset. Keep traces local to the developer.

**Pass when** the unchanged fixture replays exactly, a one-tick score defect fails at the correct tick even if the final score matches, and a recorded two-client match replays offline. Preserve the current one-line playtest summary.

### 2. Prove the API with a different game

Build a two-player simultaneous card game. Each player chooses a card in secret. The server reveals the choices together and awards the round. This tests private information, discrete turns and repeatable shuffles alongside Seed Dash's continuous movement.

- Give each player a restricted view of state. Keep full state and traces on the server. Check whether an action is legal for that player and turn.
- Add seeded randomness and turn resolution. Give bots the same view and legal actions as human players.
- Extract the browser connection, input and drawing helpers both games need. Leave genre rules in their examples.

**Pass when** both games run with the same server and replay runner. A network test must show that neither client receives the other hand or an unrevealed choice. Repeated or late actions cannot score twice.

### 3. Measure how fast an agent can build a game

Package a small TypeScript API, a minimal starter and CLI commands to create, run, check, inspect and replay a game. Include a short agent guide, structured errors and a two-browser smoke test. Allow custom renderers.

**Pass when** a fresh agent can build a third game from a held-out brief without edits to the engine or help from a human. Require a bot match, a repeatable replay and a playable two-client browser session. Run the comparison below before committing to more infrastructure.

#### Measure the benefit

- Prepare three unseen briefs with fixed acceptance tests. Cover real-time play, private turns and cooperation. Keep the solutions out of the starter.
- For each brief, compare Simwren with plain TypeScript, Canvas and WebSockets. Use the same model, tools, assets, time limit and fresh context. Run each pair three times.
- Record passes out of nine, elapsed time to the first passing two-client build, token cost, human interventions and defects. Report failures and timeouts separately. Check controls and clarity with human players.
- **Proposed target** — Pass at least eight of nine attempts, match or exceed the baseline pass count and halve median time on paired successes. If too few pairs pass to compare, report the result as inconclusive. If the target fails, fix the most frequent source of delay and repeat before phase 4.

### 4. Support private rooms and reconnection

Compare the [current adapter](src/server.ts) with [Colyseus](docs/references.md) against the same room tests. Choose based on implementation effort, recovery behaviour and replay compatibility. Keep game code independent of that choice.

Add room creation, invite codes, server-owned player identity, expiring reconnect credentials and cleanup for empty rooms. Test latency, interrupted connections and stale commands. Record room and tick identifiers for diagnosis.

**Pass when** two simultaneous matches stay isolated. A player can disconnect and reclaim the correct slot without a reset. An expired credential fails, and closing one room leaves the other playable.

### 5. Ship a self-hosted alpha

Package the browser assets and server in a container. Provide one deployment command, configuration examples, health checks, bounded resource use, logs and rollback instructions. Start with trusted game code and invite-only sessions. Document what happens to active matches on restart.

**Pass when** a fresh host can serve either example from the same deployment recipe. Two devices join by invite, finish a round and recover from a dropped connection. A failed update can roll back to a verified build.

## What comes later

Use the benchmark and playtest reports to choose the next investment.

| Evidence | Candidate work |
| --- | --- |
| Agents repeatedly recreate the same presentation code | Sprite and audio tools, asset imports, animation and touch controls |
| A real-time game misses its responsiveness target | Measure latency, then evaluate interpolation, prediction and smaller snapshots |
| Players need progress across sessions or opponents outside their group | Persistent saves, accounts, lobbies and matchmaking |
| Agents struggle to discover commands or inspect results | Expose the proven CLI operations through MCP |
| A new brief needs spatial mechanics the 2D API cannot express | Prototype a 3D renderer and physics adapter against the same replay tests |

Keep the release licence, managed hosting and public game submissions as separate decisions. The private alpha requires none of them.
