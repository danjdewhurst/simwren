# Capture a local Seed Dash match

Capture is off by default. After `npm ci`, start the demo from the repository root.

<!-- guide: checkout -->
```sh
SIMWREN_CAPTURE=1 npm start
```

Open the demo in two tabs and play. Close one tab to save the two-player trace. Close the other tab before you stop the server. Look in `.simwren/traces/` for `seed-dash-<uuid>.json`. Each join or departure ends the previous roster, so the first and last captures can be solo sessions with zero steps. A win and the next round stay in the same file.

The host keeps each active trace in memory as JSON text. Use short local sessions. The example limits a roster to 14,400 steps (30 minutes at the default tick rate) and a directory to 100 Seed Dash files. It discards the current capture if it exceeds either limit. Move older files to a private archive before the next session. If you stop the process before a roster change, you lose the active trace. The host writes each file synchronously at the roster change. It creates private directories and files (Unix modes `0700` and `0600`) and uses a hard link to publish the complete file without replacing any prior file. Use a local filesystem with hard link support. Git ignores this directory. The HTTP server only serves the demo assets, and WebSocket snapshots contain no trace data. Keep the full state private and delete files you no longer need.

## Private rooms

Run `npm run build`, then `SIMWREN_CAPTURE=1 npm run --silent simwren -- rooms --game seed-dash`. Each [private room](rooms.md) starts a separate capture at creation. On a host with [saves](rooms.md#save-player-progress), for example with `SIMWREN_SAVES=1`, the capture starts at the first step instead, after the host restores saved progress. A trace from such a room has `restored: true` and starts from the restored state at tick 0. `replay` then starts from that recorded state and says so in its output. A pause adds no steps. A resume preserves the trace. End the match through the room menu to save it. Expiry and orderly CLI shutdown also finish captures. A new room starts a fresh trace. Each active trace uses memory, so keep the number of simultaneous captures small. The same time and file limits apply.

With [SDK recovery](rooms.md#recover-private-matches), each restart starts a separate trace. The capture callback receives `start.recovery.tick` and a unique `start.recovery.segmentId`. Seed Dash writes `seed-dash-<roomId>-from-<tick>-<segmentId>.json` for the recovered segment. Subtract its start tick from the match tick to find the local replay tick. A crash loses any unfinished trace.

### Find a reported turn

In a private match, open **Room options** and select **Match reference**. **Copy reference** copies a JSON object with just `roomId` and `tick`. It refers to the most recent snapshot when the menu opened. Play can continue while the menu is open. Reopen it for a later tick. The reference grants no access to a room. Send it privately to the host.

After the match ends, find `.simwren/traces/seed-dash-<roomId>.json`. Set `ROOM_ID` and `TICK` to the values in the report. Use the same game revision for the replay.

<!-- guide: fragment -->
```sh
FILE=".simwren/traces/seed-dash-$ROOM_ID.json"
npm run --silent simwren -- replay "$FILE" --json
npm run --silent simwren -- inspect "$FILE" --tick "$TICK" --json
```

The file name identifies the match. The trace format stays the same. The ordinary single-room host still assigns each roster a random file name. Without capture, use the room ID and tick to correlate a report with available host events. The Docker images do not save replays.

## Trace contents and errors

The [version 1 recorder](https://github.com/danjdewhurst/simwren/blob/main/src/testing/trace.ts) stores the [rules revision](https://github.com/danjdewhurst/simwren/blob/main/examples/seed-dash/revision.ts) and the initial state at tick 0. For tick `n` from 1, `steps[n - 1]` contains the exact input frame and the result of that step. Use this index across round resets, even when the field's own tick returns to zero. Each slot contributes its last valid command by default, its first valid command with `inputPolicy: "first"`, or `null` if none was valid. A roster change clears pending commands. The trace excludes raw packets and network timing.

If capture fails, the host reports the failure on stderr and play continues. The host discards a trace if a step cannot be recorded. A trace cannot store -0. The host decodes -0 in a client command as 0, but a rule must not return it. For file errors, check directory permissions, free space and hard link support. A new roster starts a fresh attempt.

## Use a temporary directory

Use one host per capture directory. Two concurrent hosts can exceed the file limit. Use a trusted parent directory. The capture directory must be a real directory owned by the current user with no group or other permissions on Unix. If cleanup fails after publication, the final file remains valid. Remove leftover `.capture-*` directories after you stop the host.

Pass an existing temporary directory or a path under it to the same [capture factory](https://github.com/danjdewhurst/simwren/blob/main/examples/seed-dash/capture.ts) as the demo.

<!-- guide: fragment -->
```ts
attachRoom(server, game, createCapture(directory));
```

The optional third argument to [attachRoom](https://github.com/danjdewhurst/simwren/blob/main/src/server.ts) receives the initial state for each nonempty roster. It gets no match that [`dev --keep-match`](dev.md#keep-the-match-after-an-edit) goes on with after an edit. It returns synchronous `record(inputs, state)` and `finish()` methods. Treat the arguments as read-only references. The room calls `finish()` at the next roster change, including the last departure, unless a record failed. Wait for the remaining client's reset snapshot or the server-side socket close before you read the file.
