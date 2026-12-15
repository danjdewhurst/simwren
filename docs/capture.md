# Capture a local Seed Dash match

Capture is off by default. After `npm ci`, start the demo from the repository root.

```sh
SIMWREN_CAPTURE=1 npm start
```

Open the demo in two tabs and play. Close one tab to save the two-player trace. Close the other tab before you stop the server. Look in `.simwren/traces/` for `seed-dash-<uuid>.json`. Each join or departure ends the previous roster, so the first and last captures can be solo sessions with zero steps. A win and the next round stay in the same file.

The host keeps each active trace in memory. Use short local sessions. If you stop the process before a roster change, you lose the active trace. The host writes each file synchronously at the roster change. It creates private directories and files (Unix modes `0700` and `0600`) and uses a hard link to publish the complete file without replacing any prior file. Use a local filesystem with hard link support. Git ignores this directory. The HTTP server only serves the demo assets, and WebSocket snapshots contain no trace data. Keep the full state private and delete files you no longer need.

## Trace contents and errors

The [version 1 recorder](../src/testing/trace.ts) stores the [rules revision](../examples/seed-dash/revision.ts) and the initial state at tick 0. For tick `n` from 1, `steps[n - 1]` contains the exact input frame and the result of that step. Use this index across round resets, even when the field's own tick returns to zero. Each slot contributes its last valid command or `null`. A roster change clears pending commands. The trace excludes raw packets and network timing.

If capture fails, the host reports the failure on stderr and play continues. The host discards a trace if a step cannot be recorded. For example, the game accepts a target with a `-0` coordinate, but JSON would lose its sign. Use `0` instead. For file errors, check directory permissions, free space and hard link support. A new roster starts a fresh attempt.

## Use a temporary directory

Pass an existing temporary directory or a path under it to the same [capture factory](../examples/seed-dash/capture.ts) as the demo.

```ts
attachRoom(server, game, createCapture(directory));
```

The optional third argument to [attachRoom](../src/server.ts) receives the initial state for each nonempty roster. It returns synchronous `record(inputs, state)` and `finish()` methods. Treat the arguments as read-only references. The room calls `finish()` at the next roster change, including the last departure, unless a record failed. Wait for the remaining client's reset snapshot or the server-side socket close before you read the file.
