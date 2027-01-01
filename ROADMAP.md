# Simwren roadmap

Simwren targets web browsers on desktop and mobile. Players join through a link without installing an app.

Simwren helps an agent build a browser game from a brief, test it with bots, diagnose a defect from a replay and publish a private match.

## What authors can use

| Source | Available capabilities |
| --- | --- |
| **npm package** | Create a two-player or solo game, run bots, replay and inspect matches, and host private rooms with reconnects. Publish, update, roll back and remove a game on a [prepared private host](docs/deploy.md#check-a-publishing-target). Version 0.4.2 has 38 entry points in the [SDK inventory](docs/release.md#sdk-inventory). The optional [Studio MCP server](docs/studio-mcp.md) lets an agent inspect a local project, preview edits and playtest a route. |
| **Repository checkout** | Run the [Studio editor](examples/studio/README.md), [browser exports](examples/studio/PLAY.md), example games and benchmark drivers. |

See the [installation guide](docs/reference.md#use-the-sdk) for exact versions and local archives. The [changelog](CHANGELOG.md) lists changes by version. See the [release guide](docs/release.md#release-notes) for how commits become release notes.

## Current priorities

Seven SDK modules that no game uses are [deprecated](docs/release.md#deprecated-modules). Version 0.6.0 can remove them.

The listed work is complete, including the [maintenance plan](https://github.com/danjdewhurst/simwren/issues/226) and private publishing. One goal below stays open and its studies are on hold. The owner will set the next priorities. The [milestone history](docs/archive/milestones.md) keeps the goals, acceptance criteria and results.

## Open goals

| Goal | Evidence still needed |
| --- | --- |
| Faster game creation | The [paired studies](#measure-the-benefit) have yet to show a 50% reduction in median time at the required pass rate. Further author studies remain on hold. The standalone trials did not compare author time against plain TypeScript. |

## Measure the benefit

- Prepare three unseen briefs with fixed acceptance tests. Cover real-time play, private turns and cooperation. Keep the solutions out of the starter.
- For each brief, compare Simwren with plain TypeScript, Canvas and WebSockets. Use the same model, tools, assets, time limit and fresh context. Run each pair three times.
- Record passes out of nine, elapsed time to the first passing two-client build, token cost, human interventions and defects. Report failures and timeouts separately. Check controls and clarity with human players.
- **Proposed target** — Pass at least eight of nine attempts, match or exceed the baseline pass count and halve median time on paired successes. If too few pairs pass to compare, report the result as inconclusive. When the study resumes, address the most frequent source of delay before the next trial.

The [paired benchmark](docs/benchmark/README.md) recorded 36 builds in two series. In the first, Simwren passed 8/9 and plain TypeScript passed 9/9. A direct command scored in a solo room despite disabled controls. After the room gained options to wait for both players and lock a command for a tick, both arms passed 9/9. The repeat median was 192.69 seconds with the SDK and 210.51 seconds without it. The target was 105.26 seconds. These small trials do not isolate the effect of either option.

The [author time study](docs/benchmark/effort/README.md) found that interface work took the most time in all nine SDK builds. Both arms passed 9/9. The SDK median of 148.12 seconds exceeded the target of 88.40 seconds.

The [layout benchmark](docs/benchmark/layout/README.md) tested the [optional responsive starter](docs/sdk-projects.md#create-a-standalone-game) against minimal HTML and plain TypeScript. All 27 builds passed. The minimal starter was faster in seven of nine comparisons with the responsive starter. The medians were 157.17 seconds for minimal, 187.49 for responsive and 201.57 for plain TypeScript. Neither starter met the 100.78 second target.

The [prompt comparison](docs/benchmark/reuse/README.md) used the same responsive starter for all 18 builds. All passed. Explicit reuse instructions reduced median interface time from 103.14 to 87.53 seconds. Median total time rose from 164.62 to 169.39 seconds. This trial had no plain TypeScript baseline. Keep the minimal default. Further trials are on hold. Human feedback on controls and clarity remains open.

The [browser UI helpers](docs/sdk-ui.md#browser-ui) share controls, a scoreboard and Canvas operations. The responsive starter uses all three. Their effect on author time remains unknown. The earlier layout trials predate these helpers.

## How we decide

Use the questions in the [project guide](AGENTS.md#how-we-make-decisions) for each feature. Keep the [package inventory](test/package-inventory.ts) and the [two-consumer rule](CONTRIBUTING.md#shared-sdk-proposals) in place as the SDK evolves.

### CLI first

The Simwren CLI is the primary interface for agents, developers and CI. Keep the operations in a shared TypeScript SDK so the CLI handles argument parsing, output and exit codes. The CLI works without an MCP server.

Each command must support `--help` and non-interactive use. With `--json`, write machine-readable results to stdout and diagnostics to stderr. Document stable exit codes and include a concrete next step in each error.

Use the [local CLI](docs/sdk-cli.md#local-cli) for playtest, replay and inspection. For local project creation, checks, browser play and screenshots, see the [agent guide](docs/agent-guide.md).

## What comes later

Use benchmark and playtest reports to decide whether to extend the engine further.

| Evidence | Candidate work |
| --- | --- |
| Snapshot size limits responsiveness after [F7](docs/archive/milestones.md#engine-roadmap) | Evaluate smaller snapshots |
| A real game needs public lobbies | Evaluate lobbies with accounts that persist across host restarts |
| Playtests show a repeated need for live event subscriptions or persistent debug sessions | Evaluate live SDK tools beyond the local Studio project operations |

The [MIT licence](LICENSE) covers Simwren. Managed hosting and public game submissions remain separate decisions.
