# Private rooms

Use one game host for several independent matches. The host owns the seats, state and clock for each match. The ordinary `dev`, `npm start` and `npm run start:tide-call` commands keep their single-room behaviour.

## Play locally

From a checkout with dependencies installed, build once and choose an example.

```sh
npm run build
npm run --silent simwren -- rooms --game tide-call --port 0 --json
```

Use `--game seed-dash` for the other example. Omit `--game` for Seed Dash. In a standalone game directory, use the installed CLI instead. It compiles and imports the trusted project just like `dev`.

```sh
./node_modules/.bin/simwren rooms --port 0 --json
```

Both commands bind to IPv4 loopback. The default port is 3177. Choose a decimal port up to 65535 or use 0 for an available port. A successful start prints one readiness line with the actual port.

```json
{"ok":true,"ready":true,"port":49152,"rooms":"private"}
```

1. Open the root page on that port in two separate tabs. In the first tab, choose **Create room**. Only the creator sees the invite code.
2. Copy the code. In the other tab, enter it and choose **Join room**. The form accepts lower case, spaces and hyphens. The last new player retires the invite.
3. Play a turn. Reload one tab. The player returns to the same seat with the same score and any choices the game already committed. A temporary loss of connection pauses the match. The lobby shows the time left before the host closes the room. The other player sees **Match paused**.
4. To finish, use **Room options** and **End match**. Confirm **End for everyone**. Both tabs return to the lobby. A game's own rematch control can also start another round within a room.
5. Stop the host with Ctrl+C or SIGTERM. Restart after edits. All rooms live in this process and disappear on restart. A game that opts in to [saves](#save-player-progress) keeps each player's progress across restarts.

For a problem report, open **Room options** and **Match reference**. **Copy reference** copies only the room ID and tick at menu open. The host can use them to [find a saved Seed Dash turn](capture.md#find-a-reported-turn) if capture is enabled.

To play two matches at once, repeat steps 1–2 in two new tabs with a new code. Use a fresh tab for each seat. A duplicate tab can inherit a copy of the original tab's session storage. If the host reports that the seat is occupied, choose **Return to lobby** in the new tab. The first player keeps the seat.

These commands accept `--help` without a build. Exit 2 means invalid usage. Exit 1 means a build, project, game, asset list, listen or host failure. An invalid `assets.json` or asset file returns code `assets` with the JSON `path` of the field at fault. With `--json`, inspect `code`, `reason` and `nextStep`. An older custom project without `createRoomHost` can still run `dev`. Use the current `defineProject` or add that method to enable `rooms`. A project that customizes live initial state should use the same live game in both host methods. Pass both `files` and `options` through a custom `createRoomHost` method for [deployment](deploy.md#deploy-a-standalone-game). Keep the bot setup deterministic.

## What survives a disconnect

The private host starts a simulation only when all slots have a live connection. A disconnect stops the clock and clears queued, uncommitted commands. It preserves the game state, slot ownership and trace. The game decides what a completed step commits. For example, a Tide Call card marked **sent** can still be lost. A card marked **locked** survives. A resumed player gets a complete, current projection, so the client must be able to draw it without earlier frames.

The lobby keeps the latest reconnect token in memory and in session storage for this origin, tab and page path. It retries a lost connection with increasing delays up to five seconds. After 16 automatic retries, use **Retry now**. On a fresh page, an occupied seat gets three automatic retries to allow the prior socket to close. After an outage in the same tab, the browser keeps the longer retry window while the server checks the old socket. An offline event pauses local input immediately. The browser tries again when it comes online. Browsers that deny storage can still recover in the open tab. A reload in that case, a closed tab, cleared storage or another device can lose access. The browser saves a replacement token before it confirms a resume. An interruption during this exchange leaves a retry path on the original deadline. After confirmation, the old token no longer works.

An expired invite, a missed reconnect deadline or an explicit end closes that whole match. A new player can never take over an old hand. A fully disconnected room keeps its state only until the earliest outstanding deadline. The lobby clears a rejected token and offers a fresh start.

## Use the SDK

A generated client can keep its existing `connect(draw, closed)` import from `simwren/client`. The private host serves a different implementation at the same URL. It supplies the invitation dialog, protects the game controls while the dialog is open, forwards snapshots and calls `closed` on terminal loss of an admitted seat. The dialog uses a shadow tree. Set `--simwren-room-inset` in the page CSS to position the room button away from game controls. For example, `:root { --simwren-room-inset: 6px auto auto 6px; }` moves it to the top left.

```ts
import { createRoomHost, roomClientFiles } from "simwren/server";
import { game } from "./game.ts";

const { server, sockets, rooms } = createRoomHost(game, {
  "/": ["text/html", "index.html"],
  "/client.js": ["text/javascript", "dist/client.js"],
  ...roomClientFiles(),
}, { maxRooms: 8 });

server.listen(3177, "127.0.0.1");
```

Put `"simwren/client": "/simwren-client.js"` in the page's import map and serve any other modules the game imports. `roomClientFiles(path)` maps this client URL plus sibling files `rooms.js` and `simwren.svg` to their installed assets. The default path is `/simwren-client.js`. Supply a distinct absolute JavaScript path if the game imports another URL. The helper reads no game files.

For an existing HTTP server, use `attachRooms(server, game, options)` instead of `createRoomHost`. It returns the same `sockets` and `rooms`. Attach just one transport per server. The host owner selects the bind address and controls access.

| Option | Default | Meaning |
| --- | --- | --- |
| `maxRooms` | 32 | Maximum resident matches, including waiting and paused rooms. Choose 1–1024. |
| `inviteMs` | 300000 | Time from creation to the last new player. A resume never extends this deadline. |
| `reconnectMs` | 60000 | Time from detection of a lost connection to recovery of that seat. |
| `heartbeatMs` | 15000 | Ping interval. The host drops a peer that owes a pong at the next check. |
| `allowRequest(request)` | absent | Optional synchronous policy. Return true to allow an upgrade or, with `createRoomHost`, an asset request. Errors deny access. |
| `onEvent(event)` | absent | Optional synchronous observer for roster changes and closure. Receives room metadata and either the affected slot or the close code. |
| `verifyScore(before, after, slot)` | absent | Optional predicate for a point or win in a two-seat verification room. |
| `capture(initial, roomId)` | absent | Optional server-only factory for synchronous `record(inputs, state)` and `finish()` hooks. |
| `saves` | absent | Optional [player progress](#save-player-progress) adapter. Without it, all progress stays in memory. |

Use positive integer millisecond durations up to 2147483647 for the timers and `game.tickMs`. The private host supports 1–64 player slots. It always requires the full roster, regardless of `requireFullRoom`. It uses the game's input policy, validation, normalization and per-slot projection. The host calls the capture factory once per ordinary match. Reconnects add no steps to a paused trace. A capture failure discards that capture and play continues.

- `rooms.capacity` gives the total player slots across all allowed rooms, including rooms the host has yet to create.
- `rooms.list()` returns copies of `{ roomId, phase, tick, connected }` for diagnosis. No game state, invites or credentials appear in this list.
- `rooms.close(roomId)` ends that match and returns whether it existed.
- `rooms.setDraining(true)` pauses new room creation. Existing guests and returning players can still join. Read `rooms.draining` or pass `false` to accept new rooms again. See [host updates](deploy.md#update-or-roll-back).
- `rooms.verify()` reserves one two-seat room for a [guided playtest](deploy.md#verify-a-game-on-two-devices). It needs `verifyScore(before, after, slot)` in the room options. On success it returns `{ ok: true, invite, progress, close }`. Both players join with that invite. Read `progress()` for per-slot flags and the optional close code. The caller must call `close()` after the check. Verification rooms skip capture. On refusal it returns `{ ok: false, code }` with `unsupported`, `draining` or `full`.
- `rooms.stop()` ends all matches, clears timers and refuses new seats. The owner must also close `sockets` and `server`. The CLI handles shutdown automatically.

### Save player progress

A game can keep each player's progress across rooms, browser sessions and host restarts. Supply `saves` in the room options. The host reads and writes saves outside the simulation. The rules stay pure.

```ts
import { createLocalSaveStore, createRoomHost } from "simwren/server";

interface Progress { wins: number }

const { server } = createRoomHost(game, files, {
  saves: {
    store: createLocalSaveStore(".simwren/saves"),
    gameId: "my-game",
    progress: (state, slot) => ({ wins: state.wins[slot] ?? 0 }),
    accepts: (value): value is Progress => isProgress(value),
    restore: (state, slot, saved) => ({ ...state, wins: state.wins.with(slot, saved.wins) }),
  },
});
```

Here `isProgress` belongs to the game. It must check every field of untrusted saved data.

- `progress(state, slot)` returns one player's durable JSON data. Return only what the player should keep, such as wins or unlocked levels. Return the same value for the same state.
- `accepts(value)` checks saved data before restore. Reject anything the current rules cannot use.
- `restore(state, slot, saved)` returns a fresh state with that player's progress. The host calls it once for each new seat, before the first step. A resume never restores again.
- `gameId` names the game in each save. A save for another game is unsupported.

After each step, the host compares each player's encoded progress with the previous step. It writes only a change. Writes for one profile stay in order. A write failure leaves the last complete save. The host logs the failure, continues the match and retries with the latest progress at the next change or when the seat ends. Before it reads a profile, the host finishes earlier writes for that profile.

#### How the host associates a save with a player

A profile key is a secret: 32 random bytes as unpadded base64url. The host creates one for a player who presents none and sends it once in the private `seat` message. The lobby keeps it in local storage for this origin and page path, apart from the seat token in session storage. On later `create` and `join` requests, the lobby sends the key. A resume sends only the seat token.

The host never stores the key. It uses the SHA-256 hash of the key as the profile ID. The save and its file name contain only this ID. A different key selects a different save, and the profile ID itself is not a valid key. Possession of the key grants that player's progress, so keep it out of URLs, logs and reports. Storage that the browser denies, cleared site data or another browser starts a new profile.

A profile can hold one seat on a host at a time. A second `create` or `join` with the same key closes with 4009 until the first room ends. To test two players on one machine, use two browser profiles or a private window. Verification rooms ignore profiles and never change saves.

#### Save format and storage

Each save is UTF-8 JSON of at most 1 MiB.

```json
{"format":"simwren-save","version":1,"gameId":"my-game","profile":"<64 hex characters>","progress":{"wins":3}}
```

The host restores a save only if every check passes: valid JSON, exactly these fields, version 1, the same `gameId`, the same profile ID, plain JSON progress and `accepts(progress)`. Otherwise it admits the player without progress, logs a diagnostic and never writes to that save. The file stays as it was for inspection or migration. A storage error or a read that takes more than five seconds closes the admission with 4010, so the player can retry.

`createLocalSaveStore(directory)` stores `<profile ID>.json` files. It creates the directory with Unix mode `0700` and files with mode `0600`. It refuses a directory that other users can access. Each write goes to a temporary file in the same directory, flushes it and renames it over the previous save. An interrupted write leaves the last complete save and at most a `.*.tmp` file, which reads ignore. Delete old temporary files while the host is stopped. Use a local filesystem and one host process per directory. The directory grows by one file for each profile that changes progress. Delete files you no longer need.

For other storage, implement `SaveStore`. `read(key)` returns the text or `undefined` when no save exists. `write(key, text)` must replace the text atomically and reject on failure. The key is the profile ID.

A room records its capture after restore, so the trace starts from the restored state. Pass that state to `replayTrace(game, trace, rulesRevision, initialState)`. The rules then replay the match deterministically. The CLI `replay` command starts from `game.initial()` and reports a tick-0 difference for such a trace.

A standalone project can return `createRoomHost(game, files, { ...options, saves })` from its own `createRoomHost` method for the `rooms` command. The deployment runtime does not enable saves. A container also loses its files on replacement unless you mount a volume.

### Custom clients

Import `connectRoom<View, Input>` from `simwren/rooms` for a custom lobby. Bundle the module or map it to the sibling `rooms.js` file. Supply an admission request and three callbacks. The browser opens one same-origin WebSocket per call. The caller owns retries.

```ts
import { connectRoom } from "simwren/rooms";
import type { View, Move } from "./game.ts";

const client = connectRoom<View, Move>({ type: "create" }, {
  seat(seat) {
    sessionStorage.setItem("my-game-seat", seat.token);
    if (seat.invite) showInvite(seat.invite);
  },
  draw(frame) {
    render(frame.state, frame.slot, frame.phase);
  },
  closed(reason) {
    showStatus(reason);
  },
});
```

Here `showInvite`, `render` and `showStatus` belong to the game. Save the latest token synchronously in the `seat` callback. The SDK confirms every seat after the callback returns. It serializes asynchronous draws, keeps only the latest pending snapshot and waits for an active draw before it calls `closed`. Use the optional `transportClosed(reason)` callback for immediate recovery while a draw is still in progress. The lobby orders draws across reconnects. The client rejects input until a draw completes for the current roster. Send a move with `client.send(move)`. A true result means the client sent the frame. The host can still reject a stale or illegal move. `client.close()` disconnects for a later resume. `client.leave()` requests a permanent end for everyone and returns false before the first snapshot, without a live connection or after a prior leave.

### Wire messages

Use text JSON on `/play` without a query. The host allows five seconds for admission and limits incoming messages to 2048 bytes. The first message has one of these exact shapes.

```ts
type Admission =
  | { type: "create"; profile?: string }
  | { type: "join"; invite: string; profile?: string }
  | { type: "resume"; token: string };
```

The optional `profile` is a [profile key](#how-the-host-associates-a-save-with-a-player). A host without saves ignores a valid key. A malformed key fails admission with 4008.

The host sends the holder a private `seat` message with `roomId`, zero-based `slot`, a fresh `token` and `reconnectMs`. Only the creator receives `invite`, and only while slots remain unclaimed. A host with saves adds `profile` with a new profile key when the request had none. The invite has 12 uppercase letters or digits, excluding I, O, 0 and 1. A token encodes 32 random bytes as unpadded base64url.

For every admission, store the token from `seat` and send the exact text JSON message `{"type":"ready"}` within five seconds. A resume must also meet the original deadline. If a new arrival drops before confirmation, the host frees its slot. The invite deadline starts at creation. If the creator never confirms, the host removes the room at the earlier of the two deadlines. The host waits for this confirmation before it sends any game state or accepts commands. A second connection cannot claim the same seat while confirmation is pending. A confirmed resume retires the old token.

If a resume breaks before confirmation, retry with the latest token you received. The host keeps at most the presented token and its replacement. The next attempt retires any unpresented alternative. Neither an incomplete exchange nor a failed attempt extends the original deadline. If a new seat never reached confirmation, repeat the original create or join request.

Each `snapshot` carries `roomId`, `slot`, `connected`, `state`, `phase`, `epoch` and `tick`. The phase is `waiting`, `playing` or `paused`. During a wait or pause, optional `expiresInMs` reports the time from transmission to the earliest room deadline. The countdown is approximate. The server owns the deadline. Tick 0 precedes the first step. A tick counts one simulation step even if the game resets an internal counter. Each roster change advances the epoch and clears pending inputs.

After 15 seconds without an update, the browser sends `{"type":"ping"}`. The host answers with `{"type":"pong"}`. If no reply or snapshot arrives within ten more seconds, the client reports a disconnect even if the socket still appears open. This check also covers a paused or waiting room.

Send `{ type: "input", epoch, sequence, input }` during play. Use the current epoch and a strictly increasing positive safe integer sequence per connection. The client SDK supplies both. The server rejects duplicate and out-of-order inputs. Game-specific turn or round checks still belong in `legal`. Send `{ type: "leave" }` to end the match.

| Close code | Client reason | Meaning |
| --- | --- | --- |
| 4000 | `disconnected` | Admission or confirmation timed out |
| 4001 | `unavailable` | Invite unknown, retired or full |
| 4003 | `expired` | Room or reservation expired, or token invalid |
| 4004 | `ended` | Player or host ended the match |
| 4009 | `occupied` | The seat still has a socket, or the profile holds another seat |
| 4010 | `busy` | Host at capacity or stopped, or save storage unavailable |
| 4011 | `draining` | The operator paused new rooms. Existing invitations and seats remain valid. |
| 4012 | `verification` | The operator ended the verification room. Check the CLI report for the result. |
| 1008, 1009, 1011, 4002, 4008 | `invalid` | Policy, payload, game, snapshot or admission failure |
| Other | `disconnected` | Transport loss or server shutdown |

## Trust boundary

Use trusted games and trusted host access. Anyone with access can create a room. A code grants an unclaimed seat, and an unused reconnect token grants its reserved seat. Any admitted player can end that match. Keep credentials out of URLs, logs, public reports and traces. Scripts on the same origin can access browser storage. Use separate origins for unrelated games. Local processes can connect without a browser Origin header. The host checks a supplied Origin against the Host header. If you run your own host beyond loopback, restrict access and use TLS with a trusted reverse proxy. A profile key is a bearer secret, not an account. The SDK supplies no accounts, recovery of lost profile keys, shared save storage, load balancing or discovery service.
