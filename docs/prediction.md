# Prediction and smoothing

The optional `simwren/predict` entry point makes real-time movement respond at once under network delay. It runs in the browser beside the connection. It never changes what the room decides. The room still validates every command, owns slots and scores, and records the same trace.

- **Interpolation** shows a tick slightly in the past and blends the two snapshots around it. Movement looks smooth, but each command still waits a full round trip.
- **Prediction** applies this player's commands to a local copy of the view at once, and runs a little ahead of the room. Each snapshot replaces the local base. The predictor then applies again the commands that the room has not handled yet. A rejected or changed command disappears from the display when the room acknowledges it.

Turn-based games need neither feature. A game that does not import the module keeps its previous behaviour.

## Use it in a client

```ts
import { connect } from "simwren/client";
import { createPredictor } from "simwren/predict";

const display = createPredictor<View, Move>({
  tickMs: 100,
  // This slot's view after one tick. Omit to turn prediction off.
  predict: (view, slot, move) => (move ? { ...view, x: view.x + move.dx } : view),
  // A view between two consecutive views. Omit to turn interpolation off.
  blend: (from, to, t) => ({ ...to, x: from.x + (to.x - from.x) * t }),
  // Optional. The size of a correction, for example in tiles.
  distance: (a, b) => Math.abs(a.x - b.x),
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

| Option | Default | Rule |
| --- | --- | --- |
| `tickMs` | Required | The game's tick length. A positive number. |
| `predict(view, slot, input)` | Off | Advance this slot's view by one tick. `input` is this player's new command or `null`. Other players keep their last known commands, as the rules define. |
| `blend(from, to, t)` | Off | Return a view between two consecutive views, for `t` from 0 to 1. Return `to` for a jump such as a new round. |
| `distance(a, b, slot)` | 0 | The size of a correction, for `stats()`. |
| `inputPolicy` | `"last"` | Match the game's [input policy](../ARCHITECTURE.md#how-a-match-runs-today). |
| `maxAheadMs` | 1000 | The longest look ahead of the latest snapshot. Prediction stops there during a stall. |

`stats()` returns the latest authoritative `tick`, the median `responseMs` from a command to the snapshot that handled it, the `aheadTicks` on display, the `pending` command count and `corrections`, `lastCorrection` and `maxCorrection`. A correction counts when a snapshot moves the displayed view by more than 0.01 `distance` units. `latest` holds the latest authoritative snapshot. Draw scores, results and other decisions from it, not from the prediction.

### Private views and new matches

The predictor works on the player's view, not on the full state. For a `PrivateGame`, write `predict` for the view. The room can still reject a move because of information the view hides. The display then returns to the room's position when the acknowledgement arrives.

The predictor clears all predictions when a snapshot shows a new epoch, slot or roster, or an earlier tick. These cases cover a private room reconnect or pause, a resumed seat and a new match in the single room. Call `reset()` after you leave a room. A snapshot for an earlier tick in the same match changes nothing, and `receive` returns false.

### In a generated project

Generated projects map `simwren/predict` to `/simwren-predict.js`. The `dev` and `rooms` commands and the Docker image serve it. There is no bundler, so `client.ts` cannot import `game.ts` at runtime. Write the `predict` function for the view in `client.ts`, or serve a shared rules module from a custom host. Seed Dash serves its rules as `/game.js` and its motion helpers as `/motion.js`.

## Acknowledgements on the wire

Both hosts add two counters to each snapshot.

| Field | Meaning |
| --- | --- |
| `tick` | Steps in the current match. A new match starts at 0. |
| `ack` | The sequence of this connection's latest command that the room handled: applied, replaced by a later command or rejected. 0 before the first command. |

`send` in `simwren/client` and `simwren/rooms` returns the command's sequence on the current connection, from 1, or `false`. A truthy check still works. The single room counts every message on the socket, including invalid ones. A private room uses the `sequence` field of each input and ignores an input from an earlier epoch. A new connection starts again at 1. A client from this version accepts snapshots without the counters and then shows the room's state only.

## Measure Seed Dash

Run `npm run --silent latency` for a JSON report. The script plays two scripted Seed Dash clients for 60 seconds in virtual time. The server, the network and the taps use fixed seeds. Only the display changes between the three modes: `off` shows each snapshot, `smooth` interpolates and `predict` predicts and interpolates. Half of the taps chase the room's current seed, so points and wins occur.

Each direction is an ordered link, as TCP is. A late message also holds back the next one.

| Profile | One-way delay | Jitter | Resent messages | Server tick |
| --- | --- | --- | --- | --- |
| `lan` | 5 ms | ±2 ms | None | 125 ms |
| `mobile` | 80 ms | ±40 ms | 1%, +200 ms | 125 ms |
| `skewed` | 80 ms | ±40 ms | 1%, +200 ms | 127.5 ms, a server clock 2% slower than the client |

The targets for the local bird were set before the comparison. A tile is 24 pixels and one tick of movement.

1. **Response.** 95% of taps show on screen within 50 ms, three frames at 60 Hz.
2. **Position error.** On average per frame, the shown bird stays within a quarter tile of the room's bird at the tick on display.
3. **Settled position.** Three seconds after the last tap, the display matches the room exactly.

The table shows the result for each player, as `slot 0 / slot 1`. Response counts taps that showed before a later tap replaced them. The rules ignore taps while a round ends. Command delay is the time from a tap to the snapshot that handled it.

| Profile | Mode | Response p95 | Command delay | Position error mean | Position error p95 | Targets |
| --- | --- | --- | --- | --- | --- | --- |
| `lan` | off | 133 / 139 ms | 54 / 53 ms | 0 / 0 | 0 / 0 | Missed |
| `lan` | smooth | 133 / 139 ms | 54 / 53 ms | 0 / 0 | 0 / 0 | Missed |
| `lan` | predict | 15 / 16 ms | 54 / 53 ms | 0.05 / 0.05 tile | 0.36 / 0.39 tile | Met |
| `mobile` | off | 294 / 324 ms | 246 / 223 ms | 0 / 0 | 0 / 0 | Missed |
| `mobile` | smooth | 342 / 329 ms | 246 / 223 ms | 0 / 0 | 0 / 0 | Missed |
| `mobile` | predict | 15 / 16 ms | 246 / 223 ms | 0.12 / 0.12 tile | 1 / 1 tile | Met |
| `skewed` | off | 315 / 320 ms | 225 / 257 ms | 0 / 0 | 0 / 0 | Missed |
| `skewed` | smooth | 343 / 343 ms | 225 / 257 ms | 0 / 0 | 0 / 0 | Missed |
| `skewed` | predict | 15 / 16 ms | 225 / 257 ms | 0.14 / 0.11 tile | 1.06 / 0.92 tile | Met |

Under each profile, all three modes end with the same server state, and `simulate` reproduces it from the recorded frames. The `mobile` match ends at tick 495 with scores 4 and 4 after one win for slot 0. The report also lists the largest error, the displayed jump at each snapshot, the number of corrections and how far the display runs ahead of the room.

Prediction keeps the room's command delay. It hides that delay for the local bird. A misprediction lasts about one round trip. Most come from jitter that moves a command into a neighbouring tick, or from the other player's new destination. Errors of 2 to 3 tiles occur near a turn or when the other player wins a round first. Interpolation adds about one tick of delay in exchange for smooth steps.

The [prediction tests](../test/predict.test.ts) check the report, a rejected move behind a hidden wall, stale and repeated snapshots, new epochs and matches, interpolation gaps, the look-ahead limit and resend stalls. They also check the acknowledgements from both hosts with real sockets.

## Try it in a browser

Run `npm start` and open the root page on port 3177 in two tabs. Seed Dash predicts by default. The line under the status shows the mode and the measured command delay. Add `#motion=smooth` to the address for interpolation only, or `#motion=off` for the original display. Reload the tab after a change. Scores and the seed always come from the room.
