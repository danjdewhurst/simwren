# Evidence archive

These records describe specific builds. Use the [test strategy](../testing.md#current-checks) for current checks and the [roadmap](../../ROADMAP.md) for current decisions. The original reports retain their paths, protocols, patches and raw data where available. Follow each report for reproduction steps.

## Milestones

The [milestone history](milestones.md) holds the original goals, acceptance criteria and results that left the roadmap.

## Game trials

| Scope and report | Revision and environment | Result and limits |
| --- | --- | --- |
| [Post-maintenance archive](../trials/compatibility.md) | Local SDK `9e4d58a`, Linux, Node 26.15.1 | Both starters and all three games passed. Physical device and proxy checks remain separate. |
| [Beacon Link pilot](../pilot/README.md) | Private SDK `fee2688`, Node 26.15.0, Linux Chrome 156 | Two players completed three beacons and reset after disconnect. One agent, no human control group. The checked-in game includes review fixes. |
| [Emberstead upgrade](../trials/emberstead.md) | Game `a77eb12`, SDK 0.1.0 to 0.2.0-rc.1, Node 26.15.1, two Chromium profiles | The candidate restored a shared checkpoint and replayed 18 turns. The report separates the disposable upgrade from later test corrections. |
| [Switchback Race](../trials/race.md) | Game `b445470`, SDK 0.2.0-rc.1, Linux, Node 26.15.1 | Both live replays agreed. Each seat won 100 of 200 mirrored races. This comparison covers the tested bots and rules only. |
| [Rye & Hearth](../trials/bakery.md) | Game `e71483e`, SDK 0.2.0-rc.1, Linux, Node 26.15.1, headless Chromium 141 | A mid-job restore passed. See the separate [storage failure tests and images](../trials/bakery.md#save-failure-after-the-trial) for later fixes. |

## Engine trials

These reports test one engine feature each. They use two games or two synthetic variants of them.

| Scope and report | Environment | Result and limits |
| --- | --- | --- |
| [Crowd routes](../trials/distance.md) | Linux, Node 26.15.1 | Two runs with 512 agents over 300 ticks matched every frame. Tick costs are observations, not thresholds. |
| [Circle motion and tile rays](../trials/grid.md) | Node 26.15.1 | Two games matched all 1024 positions and first hits. This checks rule parity, not transport. |
| [Isometric Canvas](../trials/isometric.md) | Node 26.15.1, Chromium | 1350 centre round trips passed. The report has before and after images of two synthetic scenes in emulated views. |
| [Local point queries](../trials/spatial.md) | Linux, Node 26.15.1 | One CPU sample for 256 to 4096 points, sparse and crowded. Costs vary with load. |

## Publishing trials

| Scope and report | Environment | Result and limits |
| --- | --- | --- |
| [Staging over SSH](../trials/ssh-staging.md) | `2580978`, Ubuntu 24.04.5 VM, Docker 29.1.3, Node 26.15.1 | The image matched the local bundle and bad input returned the expected codes. No public route. |
| [Release ownership and reboot](../trials/release-recovery.md) | Linux VM, Docker 29.1.3, Node 26.15.1 | Ownership, capacity and admission survived a reboot. HTTPS routing is a separate check. |

The [deployment guide](../deploy.md) links the later publishing trials beside each command.

## Author benchmarks

The studies used fresh GPT-6.3 Astra sessions, Node 26.15.0 and Chrome 156 on Linux with a nine-minute limit per build. Times measure these tasks and hosts. They do not estimate human effort. Preserve the archive hashes and study-specific scoring rules in the linked reports.

| Report and data | SDK under test | Result and limits |
| --- | --- | --- |
| [Paired builds](../benchmark/README.md#results) | `ee6fdf9`, then combined tree `e2ea863` | SDK passes rose from 8/9 to 9/9. Neither series halved the plain median. Compare matched pairs within each series. |
| [Author time](../benchmark/effort/README.md) | `67043a1` | Interface work took the most time in nine SDK builds. The 148.12 s median missed the 88.40 s target on three briefs. |
| [Starter layouts](../benchmark/layout/README.md) | `4211f61` plus responsive changes | All 27 passed. Minimal beat responsive in seven of nine pairs. The trial predates the rematch control change. |
| [Reuse prompt](../benchmark/reuse/README.md) | Same [layout archive](../benchmark/layout/README.md#run-record) | Median interface time fell 15.1%, but median time to first pass rose from 164.62 to 169.39 s. The overlap limits apply only to that starter. |

For a new run, use the [paired protocol](../benchmark/protocol.md), [effort protocol](../benchmark/effort/protocol.md), [layout protocol](../benchmark/layout/protocol.md) or [reuse protocol](../benchmark/reuse/protocol.md). The [Studio workflow benchmark](../benchmark/studio.md) is a separate procedure.

## Browser and host evidence

The [local test records](local.md) cover [Tide Call and Seed Dash](local.md#browser-checks), [private rooms and replay](local.md#room-recovery), [Studio graphics](local.md#scene-appearance), [container admission](local.md#private-container) , [solo starter screenshots](local.md#solo-templates) and the [retired CI runners](local.md#retired-ci-runners). Report commits identify the source of the notes where the exact test build was not recorded. Screenshots remain in [the original asset directory](../assets).

## Screenshots

These images show how the main tools and games looked when they changed. Most have a matching `-before.png`. Run `git log -- docs/assets/NAME` to find the change that added any other image.

| Area | Images |
| --- | --- |
| Studio editor | [First version](../assets/studio.png) · [Models and puzzles](../assets/studio-interactive.png) · [Level projects](../assets/projects-after.png) · [Rule editor](../assets/rule-editor-after.png) · [Generated layouts](../assets/layout-after.png) · [Player panels](../assets/studio114-after.png) · [Two-player playtest](../assets/studio-two-player-playtest-after.png) |
| Development page | [Seats](../assets/dev-seats.png) · [Bots](../assets/dev-bots-after.png) · [Traffic](../assets/dev-traffic-after.png) · [Lag](../assets/dev-lag-after.png) · [Live match debugger](../assets/debugger-live-after.png) |
| Private rooms | [Invite link](../assets/invite-link-after.png) · [Waiting room](../assets/waiting-room-waits-after.png) · [Player names](../assets/player-names-start.png) · [Practice bots](../assets/practice-bots-after.png) · [Remove a player](../assets/remove-player-after.png) |
| Games | [Foggy Pane](../assets/foggy-pane.png) · [Paint the Quay](../assets/paint-quay.png) · [Lantern Yard ball game](../assets/lantern-yard-game-after.png) · [Thornwall waves](../assets/thornwall-wave-after.png) · [Landscape phones](../assets/landscape-phones-after.png) |
