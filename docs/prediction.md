# Prediction and smoothing

The optional `simwren/predict` entry point makes real-time movement respond at once under network delay. It runs in the browser beside the connection. It never changes what the room decides. The room still validates every command, owns slots and scores, and records the same trace.

- **Interpolation** shows a tick slightly in the past and blends the two snapshots around it. It waits for the usual gap between snapshots plus their usual lateness. The gap is one tick, or `every` ticks with a [snapshot cadence](rooms.md#snapshot-cadence). After a late snapshot the display can hold for a few frames, but it never shows an earlier tick of the same match. Movement looks smooth, but each command still waits a full round trip.
- **Prediction** applies this player's commands to a local copy of the view at once, and runs a little ahead of the room. Each snapshot replaces the local base. The predictor then applies again the commands that the room has not handled yet. A rejected or changed command disappears from the display when the room acknowledges it.

Turn-based games need neither feature. A game that does not import the module keeps its previous behaviour.

## Use it in a client

<!-- guide: fragment -->
```ts
import { connect } from "simwren/client";
import { createPredictor } from "simwren/predict";

const display = createPredictor<View, Move>({
  tickMs: 100,
  // This slot's view after one tick. Omit to turn prediction off.
  predict: (view, slot, move) => (move ? { ...view, x: view.x + move.dx } : view),
  // A view between two views. Omit to turn interpolation off.
  blend: (from, to, t) => ({ ...to, x: from.x + (to.x - from.x) * t }),
});
const room = connect<View, Move>(
  snapshot => display.receive(snapshot, performance.now()),
  () => display.reset(),
);
function press(move: Move) {
  display.input(room.send(move), move, performance.now());
}
requestAnimationFrame(function frame() {
  const view = display.view(performance.now());
  if (view) render(view);
  requestAnimationFrame(frame);
});
```

Pass every snapshot to `receive`. Pass each command and the value that `send` returned to `input`. Call `view` once per frame. All times come from one monotonic clock, such as `performance.now()`. Keep `predict` and `blend` pure. Return fresh values and leave the arguments unchanged.

`predict` gets the raw command from this client. The room's `accepts`, `normalizeInput` and `legal` checks have not run on it. Check its shape, or return the view unchanged for a command that the rules would refuse. The predictor calls `predict` and `blend` only from `view`. A throw there, or in `receive`, goes through the draw path when you call them from the snapshot callback: the client logs a render error and closes the socket.

| Option | Default | Rule |
| --- | --- | --- |
| `tickMs` | Required | The game's tick length. A positive number. |
| `predict(view, slot, input)` | Off | Advance this slot's view by one tick. `input` is this player's new command or `null`. Other players keep their last known commands, as the rules define. |
| `blend(from, to, t)` | Off | Return a view between two views, for `t` from 0 to 1. The views are usually one tick apart. Interpolation blends the nearest snapshots. These are further apart with a [snapshot cadence](rooms.md#snapshot-cadence) or after a missed snapshot. Return `to` for a jump such as a new round. |
| `inputPolicy` | `"last"` | Match the game's [input policy](https://github.com/danjdewhurst/simwren/blob/main/ARCHITECTURE.md#how-a-match-runs-today). |
| `maxAheadMs` | 1000 | The longest look ahead of the latest snapshot. Prediction stops there during a stall. Without `blend`, the limit rounds down to whole ticks. |
| `predictionDelayMs` | 0 | Subtract this finite, non-negative delay in game milliseconds from the prediction lead. One tick equals `tickMs` even if the host clock runs slow. A half tick can spread movement over the full interval for commands sent on snapshot receipt. The display never falls behind the latest authoritative tick in prediction mode. This leaves command scheduling and remote interpolation unchanged. |

`stats()` returns the latest authoritative `tick`, the median `responseMs` from a command to the snapshot that handled it, the `aheadTicks` on display and the `pending` command count. `latest` holds the latest authoritative snapshot. Draw scores, results and other decisions from it, not from the prediction. To measure corrections, compare `view(now)` before and after `receive`, as the [latency report](https://github.com/danjdewhurst/simwren/blob/main/examples/seed-dash/latency.ts) does.

The predictor learns the command delay from the snapshots that handle each command. It also does this when a [snapshot cadence](rooms.md#snapshot-cadence) skips ticks. Fewer snapshots give a coarser estimate, so an unsteady link then needs slightly more corrections. A stall can hold several commands, and the estimate leaves them out. It recovers slowly only if the stall holds about half of the last 16 commands.

The predictor also measures the real tick length from the arrivals. The display then slows down with a host that takes longer than `tickMs` for each tick, for example because of [slow storage](rooms.md#save-players-and-matches-together). After such a change it needs a few seconds to settle.

The display runs ahead only while the room steps. When a snapshot has a `phase` other than `playing`, or repeats the first tick after a start or a roster change, `view` shows that snapshot as it is. A repeat after the tick advanced does not hold the display, because `attachRoom` also [repeats the last snapshot](rooms.md#single-room-failures) of a quiet connection while the match runs.

### Private views and new matches

The predictor works on the player's view, not on the full state. For a `PrivateGame`, write `predict` for the view. The room can still reject a move because of information the view hides. The display then returns to the room's position when the acknowledgement arrives.

The predictor clears all predictions when a snapshot shows a new epoch, slot or roster, or an earlier tick. These cases cover a private room reconnect or pause, a resumed seat and a new match in the single room. Snapshots arrive in order on one connection. `connectRoom` rejects an earlier private-room frame and closes with reason `invalid`. The lobby then clears the seat and returns to its start screen. So an earlier tick on an open connection always means a new match. `receive` returns `true` for each of these snapshots and for the first one. A game that fades its corrections can then start at the new position. A first snapshot at tick 0 shows no look-ahead until the next tick arrives, because a single room that waits for players repeats tick 0. Call `reset()` after you leave a room.

### Your own player and the others

One predictor shows the whole view at one time: ahead with `predict`, or slightly in the past without it. To predict your own player and interpolate the others, create two predictors and pass each snapshot to both. Give `predict` only to the first one. Draw your own slot from the first view and the other slots from the second one. [Harbour Run](https://github.com/danjdewhurst/simwren/blob/main/examples/harbour/prediction.ts) shows this with a correction that fades.

### In a generated project

Generated projects map `simwren/predict` to `/simwren-predict.js`. The `dev` and `rooms` commands and the Docker image serve it. `client.ts` can also import the rules, so the server and the prediction use one copy:

<!-- guide: fragment -->
```ts
import { createPredictor } from "simwren/predict";
import { game, type Move, type State } from "./game.ts";

const display = createPredictor<State, Move>({
  tickMs: game.tickMs,
  predict: (state, _slot, move) => game.step(state, [move]),
});
```

This call suits a game with one seat and a public state. For a private view or several seats, put the movement rule in its own module, such as `rules/motion.ts`, and import it in `game.ts` and `client.ts`. Then the rest of the rules stay on the server. Read [game modules in the browser](dev.md#game-modules-in-the-browser) before you import rules with hidden information.

## Acknowledgements on the wire

Both hosts add two counters to each snapshot.

| Field | Meaning |
| --- | --- |
| `tick` | Steps in the current match. A new match starts at 0. |
| `ack` | The sequence of this connection's latest command that the room handled: applied, replaced by a later command or rejected. 0 before the first command. |

`send` in `simwren/client` and `simwren/rooms` returns the command's sequence on the current connection, from 1, or `false`. A truthy check still works. The single room counts every message on the socket, including invalid ones. On chat-enabled hosts binary packets use the separate chat protocol and do not count towards `ack`. A private room uses the `sequence` field of each input. It ignores a ping, an input while a seat is open, an input without exactly four fields, an input from an earlier epoch and an input whose `sequence` is not newer. These leave `ack` unchanged. A new connection starts again at 1.

A client from this version accepts snapshots without the counters. Without `tick`, the predictor shows the room's state only. Without `ack`, it interpolates but does not predict, because it cannot tell which commands the room handled. The new `ack` field is a wire change for the private room: a `simwren/rooms` client from an earlier version rejects a snapshot with it. Reload tabs that were open before an upgrade.

## Measure Seed Dash

Run `npm run --silent latency` for a JSON report. The script plays two scripted Seed Dash clients for 60 seconds in virtual time. The server, the network and the taps use fixed seeds. Only the display changes between the three modes: `off` shows each snapshot, `smooth` interpolates and `predict` predicts and interpolates. Half of the taps chase the room's current seed, so points and wins occur.

Each direction is an ordered link, as TCP is. A late message also holds back the next one.

| Profile | One-way delay | Jitter | Resent messages | Server tick |
| --- | --- | --- | --- | --- |
| `lan` | 5 ms | ±2 ms | None | 125 ms |
| `mobile` | 80 ms | ±40 ms | 1%, +200 ms | 125 ms |
| `skewed` | 80 ms | ±40 ms | 1%, +200 ms | 127.5 ms, a server clock 2% slower than the client |

The first three targets for the local bird were set before the comparison. The step target came later, to show what interpolation buys. A tile is 24 pixels and one tick of movement.

1. **Response.** For 95% of taps, the displayed bird takes the tap as its destination within 50 ms, three frames at 60 Hz. A tap that never shows counts as a miss. The target leaves out taps that the rules ignore while a round ends. A run without a response in time misses the target.
2. **Position error.** On average per frame, the shown bird stays within a quarter tile of the room's bird at the tick on display.
3. **Settled position.** Three seconds after the last tap, the display matches the room exactly.
4. **Step.** In 95% of the frames where the shown bird moves, it moves at most half a tile.

The table shows the result for each player, as `slot 0 / slot 1`. The Response column covers taps that showed before a later tap replaced them. In the JSON, `counted` is the number of taps that the rules did not ignore and `onTime` is how many of those showed within 50 ms. Command delay is the time from a tap to the snapshot that handled it. Shown age is how far the displayed tick runs behind the room's current tick, on average. A negative age runs ahead.

Position error compares each frame with the room's state at the tick on display. `off` and `smooth` show only room states, so their error is 0 by construction. They pay with shown age instead. Opponent error measures the other player's bird in the same way.

| Profile | Mode | Response p95 | Command delay | Shown age | Error mean | Error p95 | Opponent error mean | Step p95 | Targets |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `lan` | off | 133 / 139 ms | 54 / 53 ms | 67 / 67 ms | 0 / 0 | 0 / 0 | 0 / 0 | 1 / 1 tile | Missed |
| `lan` | smooth | 133 / 139 ms | 54 / 53 ms | 131 / 131 ms | 0 / 0 | 0 / 0 | 0 / 0 | 0.13 / 0.13 tile | Missed |
| `lan` | predict | 15 / 16 ms | 54 / 53 ms | -6 / -8 ms | 0.05 / 0.05 tile | 0.36 / 0.39 tile | 0.15 / 0.15 tile | 0.13 / 0.13 tile | Met |
| `mobile` | off | 294 / 324 ms | 246 / 223 ms | 144 / 144 ms | 0 / 0 | 0 / 0 | 0 / 0 | 1 / 1 tile | Missed |
| `mobile` | smooth | 342 / 329 ms | 246 / 223 ms | 233 / 233 ms | 0 / 0 | 0 / 0 | 0 / 0 | 0.14 / 0.14 tile | Missed |
| `mobile` | predict | 15 / 16 ms | 246 / 223 ms | -78 / -86 ms | 0.14 / 0.11 tile | 1.02 / 0.95 tile | 0.71 / 0.76 tile | 0.15 / 0.16 tile | Met |
| `skewed` | off | 315 / 320 ms | 225 / 257 ms | 145 / 145 ms | 0 / 0 | 0 / 0 | 0 / 0 | 1 / 1 tile | Missed |
| `skewed` | smooth | 343 / 343 ms | 225 / 257 ms | 237 / 237 ms | 0 / 0 | 0 / 0 | 0 / 0 | 0.13 / 0.14 tile | Missed |
| `skewed` | predict | 15 / 16 ms | 225 / 257 ms | -83 / -81 ms | 0.13 / 0.09 tile | 1.02 / 0.68 tile | 0.64 / 0.66 tile | 0.16 / 0.16 tile | Met |

The report also lists the largest errors, the jumps when a snapshot arrives and the settled error. Two harness checks sit under `sanity`. Under each profile, all three modes end with the same server state (`sameServerState`), and `simulate` reproduces it from the recorded frames (`replayed`). These checks test the harness, not the display. The `mobile` match ends at tick 495 with scores 4 and 4 after one win for slot 0.

Prediction keeps the room's command delay. It hides that delay for the local bird. A misprediction lasts about one round trip. Most come from jitter that moves a command into a neighbouring tick, or from the other player's new destination. Errors of 2 to 3 tiles occur near a turn or when the other player wins a round first. The other bird runs ahead on its last known destination, so its error is larger: about 0.7 tile on average under `mobile`, and up to 5 tiles when that player turns or a round ends. Interpolation adds about one tick of delay in exchange for smooth steps.

The [prediction tests](https://github.com/danjdewhurst/simwren/blob/main/test/predict.test.ts) check the report, a rejected move behind a hidden wall, repeated snapshots, new epochs and matches, paused rooms, interpolation gaps, clock changes, the look-ahead limit and resend stalls. They also check the acknowledgements from both hosts with real sockets.

## Try it in a browser

In a generated project, run `./node_modules/.bin/simwren dev --lag 100 --jitter 40` to [play with a network delay](dev.md#play-with-a-network-delay). The following steps use Seed Dash in the checkout.

Run `npm start` and open the root page on port 3177 in two tabs. Seed Dash predicts by default. The line under the status shows the mode and the measured command delay. Add `#motion=smooth` to the address for interpolation only, or `#motion=off` for the original display. Reload the tab after a change. With the system setting for reduced motion, the default keeps prediction but moves birds in whole tiles. The page reads this setting when it loads, so reload the tab after a change. Add `#motion=predict` to blend them anyway. Scores and the seed always come from the room.
