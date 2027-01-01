# Private rooms

Use one game host for several independent matches. The host owns the seats, state and clock for each match. The ordinary `dev`, `npm start` and `npm run start:tide-call` commands keep their single-room behaviour.

## Single-room failures

If a game callback throws during play, `attachRoom` stops the timer, clears queued commands and closes the room with WebSocket code 1011 and reason `Game failed`. New connections to that room receive the same error. Other hosts in the process can continue. Fix the game and restart the affected host, or save a correction in `dev` and wait for a successful reload. A reconnect alone cannot restore the failed match. Errors during initial host construction still reach the caller.

`attachRoom` pings each player every 15 seconds. A player who has not answered by the next check loses the connection and the seat, as with a normal disconnect. A lost network connection therefore frees the seat within about 30 seconds. A player who starts to close the connection loses the seat at the next tick, even if the network never confirms the end. Browsers and the `ws` package answer pings automatically. A custom client must answer them too.

The page finds a lost connection too. `attachRoom` repeats the last snapshot of a connection that got none for 15 to 30 seconds, for example in a room that waits or has a long tick. After 45 seconds without a snapshot, `connect()` closes the connection and calls `closed("disconnected")`. This limit applies only if the latest snapshot has the optional `ack` field, which `attachRoom` always sends. A custom host for the `simwren/client` page that sends `ack` must therefore send each player a snapshot at least every 30 seconds. A custom host without `ack` can stay silent for longer, but its page cannot find a lost connection.

## Play locally

From a checkout with dependencies installed, build once and choose an example.

<!-- guide: checkout -->
```sh
npm run build
npm run --silent simwren -- rooms --game tide-call --port 0 --json
```

Choose a game with `--game NAME`. Omit `--game` for Seed Dash.

| Name | Game |
| --- | --- |
| `seed-dash`, `tide-call` | [Seed Dash and Tide Call](sdk-demos.md) |
| `thornwall`, `burrow`, `burrowbound` | Thornwall, Burrow Run and Burrowbound |
| `castle-crash`, `echo-valley`, `wildwood`, `lantern-yard` | Castle Crash, Echo Valley, Wildwood and Lantern Yard. These need WebGL 2. |
| `harbour-run` | [Harbour Run](https://github.com/danjdewhurst/simwren/blob/main/examples/harbour/README.md), a boat race. It needs WebGL 2. |
| `lantern-leap` | [Lantern Leap](https://github.com/danjdewhurst/simwren/blob/main/examples/lantern-leap/README.md), a platform game for two players who work together |
| `paint-quay` | [Paint the Quay](https://github.com/danjdewhurst/simwren/blob/main/examples/paint-quay/README.md), a party game for up to eight players on an [open roster](#open-co-op-roster) |
| `foggy-pane` | [Foggy Pane](https://github.com/danjdewhurst/simwren/blob/main/examples/foggy-pane/README.md), a drawing and guessing game for three to eight players with an open roster and [partial snapshots](#partial-entity-snapshots) |

A private room for two players starts when both players are present and pauses when one leaves, so it has no solo practice. Use the game's own `npm run start:…` command for that. In Tide Call, Castle Crash and Paint the Quay you can [play with a bot](#play-with-a-bot) instead. The [example list](examples.md#checkout-only-examples) links each game.

In a standalone game directory, use the installed CLI instead. It compiles and imports the trusted project just like `dev`.

<!-- guide: starter -->
```sh
./node_modules/.bin/simwren rooms --port 0 --json
```

Both commands bind to IPv4 loopback, so only this computer can open the game. See [Play on a phone](#play-on-a-phone) for other devices. The default port is 3177. Choose a decimal port up to 65535 or use 0 for an available port. A successful start prints one readiness line with the actual port and the local address.

<!-- guide: output -->
```json
{"ok":true,"ready":true,"port":49152,"rooms":"private","url":"http://127.0.0.1:49152/"}
```

1. Open the `url` in two separate tabs on the same computer. In the first tab, choose **Create room**. Only the creator sees the invite code.
2. Choose **Copy link** and open the link in the other tab. The code is ready in the form. Choose **Join room**. You can also use **Copy code** and enter the code, or paste the link into the form. The form accepts lower case, spaces and hyphens. The invite retires when all players are connected together.
3. Play a turn. Reload one tab. The player returns to the same seat with the same score and any choices the game already committed. A temporary loss of connection pauses the match. The lobby shows the time left before the host closes the room. The other player sees **Match paused**.
4. To finish, use **Room options** and **End match**. Confirm **End for everyone**. Both tabs return to the lobby. A game's own rematch control can also start another round within a room.
5. Stop the host with Ctrl+C or SIGTERM. Restart after edits. The CLI keeps rooms in memory. A custom SDK host can [recover full matches](#recover-private-matches). A game that opts in to [saves](#save-player-progress) keeps each player's progress across restarts. To try this with Seed Dash, set `SIMWREN_SAVES=1` before the `rooms` command. The host then keeps each player's round score in `.simwren/saves`.

### Play on a phone

Add `--address lan` to `rooms` to play on devices in the same network.

<!-- guide: privileged -->
```sh
./node_modules/.bin/simwren rooms --address lan
```

In a checkout, use `npm run --silent simwren -- rooms --game tide-call --address lan`. The `url` then has the network address. In a terminal, the command also prints a QR code of this URL. Scan it, or open the URL on each device. Create a room on one device and join with the code or the link on the others.

- `--address lan` selects the private IPv4 address of this computer (`10.0.0.0/8`, `172.16.0.0/12` or `192.168.0.0/16`). If there is none or more than one, the command fails with code `usage` and lists the addresses with their interface names. Docker bridges have private addresses too.
- `--address IP` selects one IPv4 address of this computer, for example the address of a VPN. The command refuses `0.0.0.0` and every address that this computer does not have.
- The host listens only on the selected address. `127.0.0.1` and `localhost` do not work, so use the same URL on this computer. The host refuses a request with another name in its Host header.
- Anyone who can reach the address can open the game and create a room, and the traffic is not encrypted. Use a network that you trust. Stop the host after the game.
- Browsers permit the microphone, gamepads and the share sheet only over HTTPS or on `localhost`. The lobby still copies the link or selects it for you. For HTTPS, use a [private proxy](deploy.md#private-proxy-configuration).
- If the phone cannot open the URL, check that both devices use the same network. A firewall on this computer can block the port, and some guest networks keep devices apart.

`dev` has no such option, because it also serves the debugger and source errors.

### Invite links

The link is the page address with `#invite=CODE`. It keeps the query string of the page and leaves out other fragment values. Send it only if friends can open that address. A loopback link works only on the same computer. Where the browser has a share sheet, the button is **Share link**. If the browser refuses to share or copy, the lobby selects the text for you to copy.

The lobby reads a valid code when the client module loads, removes it from the address and keeps the other fragment values. Your game can still read its own options there. The page never joins by itself, so a link preview cannot use the invite. A saved seat wins over a link. The lobby drops the code when that seat resumes, and offers it if the host refuses the seat or the player returns to the lobby. A link that you open during a lost connection works in the same way. An invalid code changes nothing. Only private hosts read the link.

### Who is here

In a room with more than two seats, the waiting dialog and **Room options** show how many players are connected, for example **2 of 4 players are here.** The waiting dialog also gives the player's own number. The count goes down when a player drops. With an [open co-op roster](#open-co-op-roster) there is no waiting dialog, so only **Room options** shows the count.

A pause names the players who dropped, for example **Player 3 lost connection.** If more than seven players drop, it gives only their number. A two-seat room says **The other player lost connection.** A player who gave a [name](#player-names) appears by name, for example **Ana and player 4 lost connection.**

A change updates the text and the time in the open dialog. The buttons, the focus and the copy result stay. A screen reader hears each change once.

### Player names

The start screen has an optional field **Your name (optional)**. The browser keeps the text in local storage for this page path and sends it with **Create room** or **Join room**. The waiting dialog and **Room options** show the player's own name, and a pause shows the names of players who dropped. Burrow Run, Castle Crash, Foggy Pane, Harbour Run, Lantern Yard, Paint the Quay, Seed Dash and Tide Call show the names in the game.

In your game, read the optional `names` from the snapshot. It has one entry per slot, a string or `null`. It is absent if no player gave a name, on a single-room host and after a [restored match](#recover-private-matches), so always keep a default. The [scoreboard](sdk-ui.md#browser-ui) takes the list directly.

<!-- guide: fragment -->
```ts
const name = (slot: number) => snapshot.names?.[slot] ?? `Player ${slot + 1}`;
label.textContent = name(snapshot.slot);
```

A name is text from another player. Draw it only as text, never as HTML, and limit its width. The host removes control, invisible and direction characters, limits stacked accents, joins spaces and keeps the first 20 characters. It adds a number to a name that another seat has, without regard to case. It does the same for **You**, a name that ends in **(you)** and the default **Player N** of another seat. A name is not proof of identity. It can still look like another name, for example with letters from another alphabet.

The name belongs to the seat. A resume keeps it. When the seat becomes free, the name goes. In an [open co-op roster](#open-co-op-roster), the end of a named player's reservation therefore advances the epoch. A player who takes over a free seat brings a new name or none. The host keeps names only in memory. They never enter the rules, state, events, traces, captures, saves or room records.

### Play with a bot

A client can give its bots to `room.practice(bots)` once, directly after `connect()`. The list has one function per slot, as in `defineProject`. The waiting screen of the creator then shows **Play with a bot**. In an open roster, **Room options** and **Players** also show **Add a bot** while the invite is valid and a seat is free. No bot starts on its own.

<!-- guide: fragment -->
```ts
import { connect } from "simwren/client";
import { bots } from "./bot.js";

const room = connect(draw, closed);
room.practice(bots);
```

- The bot runs in the creator's page and joins as a normal guest with the name Bot. It uses one seat and one connection. The invite retires as usual when the bot fills a room with fixed seats.
- The bot function gets only the view of its own slot, and the server checks its commands. Its page belongs to the creator, so do not use a bot where that person must not learn a secret of the bot's slot.
- The bot gets the view and the tick of the next step, which is 1 for the first step, as in `playtest` and `dev --bots`. It answers at most once for each tick. The command can arrive a step later, because it travels like that of any player. Return `null` to wait. A game that wants a slower bot keeps the time in its own function.
- The bot comes back after a reload or a lost connection, but only when its player has their own seat back. It stops when the player ends the match, leaves an open roster or closes the page.
- A bot that throws stops alone, and the page reports the error. In a room with fixed seats, the match then pauses as for any lost player.
- A host with [saves](#save-player-progress) offers no bot, because it would store progress for the bot. The page also offers none if it cannot tell, for example when it still holds a profile key from an earlier host.
- A seat that is reserved for an absent player is not free. The page sees that reservation only by the [name](#player-names) of the player. For an absent player without a name, the button stays on, the host refuses the bot and the page shows **The bot could not join.**

Serve the bot module as a browser file too. See the [client reference](sdk-ui.md#browser-ui) for the returned object and for a game with a single room.

### Browser tab title

While a player waits for others, the lobby changes the tab title to **Waiting · NAME**. If the match starts while that tab is hidden, the title becomes **Your match started · NAME**. The lobby restores your title when the player returns to a started match, the match starts in a visible tab, the room closes or the player leaves. A lost connection keeps the label. If your game sets `document.title` after the lobby adds a label, your title stays and the lobby adds no more labels for that wait. A mobile browser can suspend a hidden tab, so the title can change late there. The lobby asks for no notification permission.

For a problem report, open **Room options** and **Match reference**. **Copy reference** copies only the room ID and tick at menu open. The host can use them to [find a saved Seed Dash turn](capture.md#find-a-reported-turn) if capture is enabled.

To play two matches at once, repeat steps 1–2 in two new tabs with a new code. Use a fresh tab for each seat. A duplicate tab can inherit a copy of the original tab's session storage. If the host reports that the seat is occupied, choose **Return to lobby** in the new tab. The first player keeps the seat. A tab that never held the seat does not ask for it again when the computer comes back online. There the player can use **Retry now**.

These commands accept `--help` without a build. Exit 2 means invalid usage. Exit 1 means a build, project, game, asset list, listen or host failure. An invalid `assets.json` or asset file returns code `assets` with the JSON `path` of the field at fault. With `--json`, inspect `code`, `reason` and `nextStep`. An older custom project without `createRoomHost` can still run `dev`. Use the current `defineProject` or add that method to enable `rooms`. A project that customizes live initial state should use the same live game in both host methods. Pass both `files` and `options` through a custom `createRoomHost` method for [deployment](deploy.md#deploy-a-standalone-game). Keep the bot setup deterministic.

## What survives a disconnect

### Before the match starts

A room with fixed seats waits until every seat has a live connection at the same time. Until then its phase is `waiting` and an absence does not end it.

- The creator can be away until the invite deadline, for example to send the invite from another app. The seat and the invite stay.
- An absent guest keeps the seat for `reconnectMs`. After that the host retires the token and the next guest can take the seat.
- A guest can choose **Leave room**. This gives up only that seat. If the match starts before the request arrives, the guest stays in the match. If the creator chooses **Close room**, the room closes for everyone.
- The invite deadline still closes the room for everyone, even if a guest joined a moment before.

An abandoned waiting room therefore counts toward `maxRooms` for up to `inviteMs`, five minutes by default. A smaller `inviteMs` frees it sooner.

A waiting guest already sees the first state for that seat. The next guest in the seat gets the same state. If a game with three or more seats deals secret hands in `initial()`, a guest who leaves and joins another seat still knows the first hand. Deal in the first step if that matters.

On a host with `saves` or `recovery`, a guest who leaves or misses the reconnect deadline closes the room. On a host with `saves`, the state already holds that guest. A host with `recovery` follows the same rule. The rules for the creator and the invite are the same as above. The lobby then shows **Close room** to a guest who has a saved profile. It cannot detect a host with only `recovery` or a browser that blocks storage, so there **Leave room** also closes the room. An [open co-op roster](#open-co-op-roster) and a verification room have no such wait and keep their own rules.

### After the match starts

By default the private host starts a simulation only when all slots have a live connection. A disconnect stops the clock and clears queued, uncommitted commands. It preserves the game state, slot ownership and trace. The game decides what a completed step commits. For example, a Tide Call card marked **sent** can still be lost. A card marked **locked** survives. A resumed player gets a complete, current projection, so the client must be able to draw it without earlier frames.

The lobby keeps the latest reconnect token in memory and in session storage for this origin, tab and page path. It retries a lost connection with increasing delays up to five seconds. **Retry now** and **Return to lobby** stay in view during the retries. After 16 automatic retries, use **Retry now**. On a fresh page, an occupied seat gets four automatic retries over about 4.5 seconds, to allow the host to [replace a lost connection](#replace-a-lost-connection). Earlier network failures do not use up these retries. A `create` or `join` that the host refuses never resumes an older seat. The lobby returns to its start screen with the reason. After an outage in the same tab, the browser keeps the longer retry window. An offline event pauses local input immediately. The browser tries again when it comes online. Browsers that deny storage can still recover in the open tab. A reload in that case, a closed tab, cleared storage or another device can lose access. The browser saves a replacement token before it confirms a resume. An interruption during this exchange leaves a retry path on the original deadline. After confirmation, the old token no longer works.

With fixed seats, a missed reconnect deadline or an explicit end closes that whole match. A new player can never take over an old hand. A fully disconnected room keeps its state only until the earliest outstanding deadline. The lobby clears a rejected token and offers a fresh start. **End for everyone** keeps the token until the host closes the room. If the connection drops first, the lobby reconnects and asks again.

### Replace a lost connection

A network can fail without closing the old connection. When a client presents the current token for a connected seat, the host refuses it with code 4009 and pings the existing connection. If no pong arrives within two seconds, the host drops that connection. The match pauses, the reconnect deadline starts and the next retry can take the seat. A connection that answers in time keeps the seat, so a duplicate tab cannot take it from a live player. A player whose round trip exceeds two seconds can lose the connection to a duplicate tab and must then reconnect. An unknown or retired token starts no check. A [saved profile key](#how-the-host-associates-a-save-with-a-player) starts the same check. After the host drops the old connection, the key can start or join another match, as described there. Only the seat token returns to the same match. With [persistent matches](#save-players-and-matches-together), the profile stays reserved until that seat expires.

## Use the SDK

A generated client can keep its existing `connect(draw, closed)` import from `simwren/client`. The private host serves a different implementation at the same URL. It supplies the invitation dialog, protects the game controls while the dialog is open, forwards snapshots and calls `closed` on terminal loss of an admitted seat. If `closed` throws, the error goes to `reportError()` and the next room still works. The dialog uses a shadow tree. Set `--simwren-room-inset` in the page CSS to position the room button away from game controls. For example, `:root { --simwren-room-inset: 6px auto auto 6px; }` moves it to the top left.

<!-- guide: host -->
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

Two values in a client need care in a private room. After a reconnect, `ack` counts from 0 again. Each change of players also drops the unhandled commands of both players. If your client waits for an `ack`, forget the wait when `epoch` changes and when `closed` runs. If your rules ignore repeated press IDs, a reloaded page must continue after the last ID in the state. The [press counter](https://github.com/danjdewhurst/simwren/blob/main/examples/press-counter.ts) in Wildwood and Lantern Yard shows this.

For an existing HTTP server, use `attachRooms(server, game, options)` instead of `createRoomHost`. It returns the same `sockets` and `rooms`. Attach just one transport per server. The host owner selects the bind address and controls access.

| Option | Default | Meaning |
| --- | --- | --- |
| `maxRooms` | 32 | Maximum resident matches, including waiting and paused rooms. Choose 1–1024. |
| `inviteMs` | 300000 | Time from creation until all players are connected together. A resume never extends this deadline. |
| `reconnectMs` | 60000 | Time from detection of a lost connection to recovery of that seat. The creator has [until the invite deadline](#before-the-match-starts) before the start. |
| `heartbeatMs` | 15000 | Ping interval. The host drops a peer that owes a pong at the next check. The check also frees the seat of a player whose connection began to close but never ended. A returning player [does not wait for it](#replace-a-lost-connection). |
| `allowRequest(request)` | absent | Optional synchronous policy. Return true to allow an upgrade or, with `createRoomHost`, an asset request. `request.url` includes any query string. If the host ignores the query to find an asset, it asks again with only the path, and both answers must be true. Errors deny access. |
| `onEvent(event)` | absent | Optional synchronous observer for roster changes and closure. Receives room metadata and either the affected slot or the close code. |
| `verifyScore(before, after, slot)` | absent | Optional predicate for a point or win in a two-seat verification room. |
| `capture(initial, roomId, start)` | absent | Optional server-only factory for synchronous `record(inputs, state)` and `finish()` hooks. `start.restored` is true when `initial` holds restored saved progress. |
| `saves` | absent | Optional [player progress](#save-player-progress) adapter. |
| `recovery` | absent | Optional [SQLite room recovery](#recover-private-matches). Choose either this or `saves`. See [what to keep](#choose-what-to-keep). |

Use positive integer millisecond durations up to 2147483647 for the timers and `game.tickMs`. The optional [snapshot cadence](#snapshot-cadence) also permits fractional tick durations. The private host supports 1–64 player slots. Unless you opt into an [open co-op roster](#open-co-op-roster), it requires the full roster, regardless of `requireFullRoom`. It uses the game's input policy, validation, normalization and per-slot projection. The host calls the capture factory once per ordinary match. Reconnects add no steps to a paused trace. A capture failure discards that capture and play continues.

- `rooms.capacity` gives the total player slots across all allowed rooms, including rooms the host has yet to create.
- `rooms.list()` returns copies of `{ roomId, phase, tick, connected }` for diagnosis. No game state, invites or credentials appear in this list.
- `rooms.close(roomId)` ends that match and returns whether it existed.
- `rooms.setDraining(true)` pauses new room creation. Existing guests and returning players can still join. Read `rooms.draining` or pass `false` to accept new rooms again. See [host updates](deploy.md#update-or-roll-back).
- `rooms.verify()` reserves one two-seat room for a [guided playtest](deploy.md#verify-a-game-on-two-devices). It needs `verifyScore(before, after, slot)` in the room options. On success it returns `{ ok: true, invite, progress, close }`. Both players join with that invite. Read `progress()` for per-slot flags and the optional close code. The caller must call `close()` after the check. Verification rooms skip capture and saves. They call your `roster` callback and send partial snapshots as other rooms do, but they always wait for both seats. On refusal it returns `{ ok: false, code }` with `unsupported`, `draining` or `full`.
- `rooms.stop()` ends all matches, clears timers and refuses new seats. The host waits for final writes to finish or time out, then allows another five seconds for the optional save store close. With standalone player saves, the promise resolves even if the close fails or times out. A persistent room host waits for all database transactions and rejects if database cleanup fails. It waits at most 15 seconds for each PostgreSQL reply. The store may still hold its lock. Repeated calls, including calls from a `closed` event handler, return the same promise. Await it before the process exits. The owner must also close `sockets` and `server`. The CLI handles shutdown automatically.

### Persist a shared world

Use `openWorld(directory, worldId, rules)` from `simwren/server` for a world that outlives a match. This optional server API leaves room resets and player saves unchanged. The host owns the world. Keep player secrets, sockets, slots and invite codes out of it. Authorize each action on the server and bind it to a stable identity before a commit. Give each entity a durable ID in state. For generated IDs, save the allocator with the entities or record a unique ID in the accepted change.

Try the [headless garden](https://github.com/danjdewhurst/simwren/blob/main/examples/shared-world/run.ts) from a checkout. Each test name represents one trusted session and one harvest. The second invocation reads without a harvest. The third gives Ana a second fruit on the same `plot/ana` and leaves Bo's plot intact.

<!-- guide: checkout -->
```sh
node examples/shared-world/run.ts .simwren/garden ana bo
node examples/shared-world/run.ts .simwren/garden
node examples/shared-world/run.ts .simwren/garden ana
```

Use a dedicated private local directory per world, on one host in one PID namespace. Keep the same world ID across restarts. It follows the save game ID rules. A new ID starts a new world. The local save lock excludes other writers until `await world.close()`. Await active writes before close. The store flushes files before atomic rename and attempts directory sync where available. Use a filesystem with atomic rename and hard links. Power loss guarantees depend on the filesystem.

Supply `WorldRules<State, Change>` with a positive integer `schema`, an `initial()` factory, `acceptsState` and `acceptsChange` predicates and a pure `apply(state, change)` that returns fresh state. Use deterministic plain JSON values. Predicates and rules receive JSON copies. Object identity, custom prototypes and non-enumerable properties do not survive storage. Allow at most 126 nested containers in state and 125 in a change to leave space for the journal. Throw on illegal actions. No clock runs inside the API. Commit simulation ticks only while players are present. The garden advances one tick per accepted harvest and never catches up after downtime.

- `world.snapshot()` returns a detached `{revision, state, undoDepth}`. Revision starts at zero. Send only the authorized view to a player on join or rejoin.
- `await world.commit(expectedRevision, change)` returns the new snapshot after durable publication. Serialize requests. Preserve the original revision on a retry after interruption. A stale revision cannot apply twice. On `WorldConflict`, inspect `code` (`busy`, `closed` or `stale`). Refresh state before a new action. Never retry an uncertain action with an updated revision. Keep external effects out of replay.
- `await world.rollback(expectedRevision)` removes the last change if `undoDepth` is positive. It advances the revision so old requests stay stale. After 32 changes the next commit takes the current state as a new base and starts a new history. This also happens earlier if the journal with the new change would exceed 1 MiB, so large changes leave a smaller `undoDepth`. Rollback stops at that base or a migration. Rollback applies the remaining changes again and lets the host run its matches between them.

#### World backup and recovery

The world folder holds format 1 JSON files with 64-digit stems. The all-zero journal holds the base, up to 32 changes and a SHA-256 digest of the committed checkpoint. The journal has its own checksum. Even revisions use the all-one checkpoint and odd revisions use the all-two checkpoint. Each file must fit in 1 MiB. A journal that would grow past this limit starts a new history. A write fails only if the state or the state with one change does not fit. Checksums detect damage but cannot authenticate data from an untrusted source.

1. Stop admissions, await writes and close the world. Copy the entire private directory and record the host build, schema and revision. Keep a private backup before every upgrade. Verify the copy in isolation with the same build and check its snapshot.
2. After a process crash, restart with the same rules. The journal rename commits the revision. A stray newer checkpoint has no effect. If the current checkpoint is missing or damaged, the host replays from the journal and repairs it only after the digest matches. A dead PID permits lock recovery. Inspect ambiguous locks only after all hosts stop.
3. For changed rules, raise `schema` and supply a pure `migrate(oldSchema, oldState)`. Validate the old shape and throw for unknown schemas. The host checks the result and publishes a new revision with empty history. Repair a damaged checkpoint with the old build first. Downgrades and unknown journal versions fail closed.
4. For journal damage, an older rollback or a failed upgrade, stop all hosts. Preserve the damaged directory separately. Restore the complete verified backup with its matching build and private permissions. Discard queued requests and require fresh sessions before reopening admissions because a restored backup can reuse revisions. Changes since that backup are lost. Never combine files from different backups.

### Choose what to keep

A room keeps everything in memory by default. Most games need no storage, because a player can reconnect to a running host without it. Choose a storage mode by what a restart of the host must not lose.

| Keep after a restart | Use | Storage |
| --- | --- | --- |
| Nothing | `createRoomHost` | Memory |
| Each player's progress, but not the match | [`saves`](#save-player-progress) | Files, SQLite, PostgreSQL or your own store |
| The match, but no player progress | [`recovery`](#recover-private-matches) | One SQLite file. Each write blocks the host until it ends. |
| The match and each player's progress | [`createPersistentRoomHost`](#save-players-and-matches-together) | One SQLite file or one PostgreSQL schema. The room waits for each write. |

Do not combine these modes. `createRoomHost` rejects `saves` together with `recovery`. With [`simwren deploy --data`](deploy.md#keep-player-saves), use only `saves`. An [open co-op roster](#open-co-op-roster) supports none of these modes.

### Recover private matches

Use `createRoomHost` or `attachRooms` with a dedicated SQLite file in an existing private local directory. For a game with a nonnegative integer state, add this option to the host:

<!-- guide: fragment -->
```ts
const recovery = {
  path: "./private/rooms.sqlite",
  gameId: "counter-v1",
  acceptsState: (value: unknown): value is number =>
    typeof value === "number" && Number.isSafeInteger(value) && value >= 0,
};
const host = createRoomHost(game, files, { recovery, reconnectMs: 120_000 });
```

Use a pure validator for the full game state. Include the rules revision in the game ID. One host holds the file exclusively until stop. SQLite commits the room ID, state, tick, epoch, seat hashes and deadlines before each full-room snapshot. Writes block the event loop. Measure tick latency on your disk and keep the whole record under 1 MiB. Keep the file private. It contains hidden game state.

Recovery starts when all players are connected together for the first time. Unused invites, incomplete rosters, verification rooms and queued commands stay in memory. A graceful stop saves full matches. After a crash the last committed tick survives. Restart with the same file, ID, slot count and compatible rules. Damaged records or insufficient capacity prevent startup. So does a match that a player can still resume if it has another ID, slot count or a state that `acceptsState` rejects, or if it comes from the other kind of host, with or without [combined player saves](#save-players-and-matches-together). The error names its row and what to do. The host removes an expired match without these checks. The host restores each match paused with a new epoch and starts a new capture. Clients resume with their usual tokens. A confirmed replacement invalidates its predecessor. Play resumes when all seats reconnect.

Downtime counts toward each deadline. For connected players the window starts at the last checkpoint, so choose `reconnectMs` well above the tick interval and expected restart time. Keep the system clock accurate. Leave, operator closure, expiry and a game failure (code 1011) remove the record. A stored match could fail in the same way after each restart. The host reserves space for token rotation within the record limit. A failed checkpoint closes the affected sockets with 1012, pauses new rooms and retains the last committed tick. The host log names the room, the tick and the cause. Fix the cause and restart the host. During a storage outage, clients with saved seats receive retryable responses until the saved deadline. A failed deletion can leave an old record on disk. Inspect the database before restart after an error. Never restore an old backup with live seats. It could revive retired tokens.

Use the [following host](#save-players-and-matches-together) when a game needs both features. The synchronous `createRoomHost` and `attachRooms` APIs still reject two independent stores.

### Save players and matches together

Use `await createPersistentRoomHost(game, files, options)` from `simwren/server`. It opens a single database for the room and all its player saves. A SQLite file needs an existing private directory. For a two-player game with one nonnegative integer score per slot, use these options.

<!-- guide: fragment -->
```ts
import { createPersistentRoomHost } from "simwren/server";

const score = (x: unknown): x is number =>
  typeof x === "number" && Number.isSafeInteger(x) && x >= 0;
const host = await createPersistentRoomHost(game, files, {
  database: { path: "./private/game.sqlite" },
  recovery: {
    gameId: "counter-v1",
    acceptsState: (value: unknown): value is number[] =>
      Array.isArray(value) && value.length === 2 && value.every(score),
  },
  saves: {
    gameId: "counter",
    progress: (state, slot) => state[slot] ?? 0,
    accepts: score,
    restore: (state, slot, saved) => state.map((n, i) => i === slot ? saved : n),
  },
});
```

This host never plays with a save that it cannot use, because each checkpoint must match the player saves:

- If a save does not pass every [check](#save-format-and-storage), for example because `accepts` rejects it, the player cannot create or join a room with that profile. Each try closes with 4013 until you fix the save or `accepts`. A refused guest does not end the room.
- If `restore` throws, the room closes for everyone with 4013.
- If `progress` throws, returns data that is not JSON or exceeds 1 MiB, or returns a value that `accepts` rejects, the transaction fails. The match closes with 1012, and the host pauses new rooms. The last committed checkpoint stays.

For PostgreSQL, replace `database` with `{ client }`. Supply a dedicated connected `pg.Client` in autocommit mode with a fixed trusted schema. Disable client query timeouts and automatic reconnect. Set `keepAlive: true` so the system can detect a dead idle connection. Do not share the connection with other operations or use a pool. The host creates `simwren_rooms` and `simwren_saves`. It holds a session advisory lock on the schema. Handle client errors, await `host.rooms.stop()` before shutdown and end the client in a `finally` block even if startup or shutdown fails. The host waits for outstanding transactions. Set database-side statement and lock timeouts below 15 seconds for your deployment. The database then confirms the failure, and other matches continue. If PostgreSQL does not answer a query within 15 seconds after startup, the host logs it, pauses new rooms and closes its matches with 1012. `rooms.stop()` then rejects, because the host cannot release its lock. End the client and restart the host. Clients can resume until their saved deadline.

Use one host per private SQLite file or PostgreSQL schema. Keep other writers out, including standalone profile stores. Existing player saves work with the same game ID and compatible rules. Each player keeps their save version. New players use version 1. Keep `maxRooms` at least as large as the number of stored checkpoints at startup, including expired rows. Use a database without active standalone room records. The host removes expired ones. Back up both tables together with the [revision sequence](#save-format-and-storage). Change the recovery ID when rules change and drain active matches before incompatible upgrades. After a crash you cannot drain a match. Start the new build after its reconnect time ends, or start the old build again to finish it.

The first transaction starts when all players are connected together for the first time. Each tick, disconnect and seat rotation commits the checkpoint, hashed seat credentials, profile IDs and all players’ validated progress together. It skips a save that has not changed since the last commit. The host waits for commit before it sends the result or records a tick. Slow storage reduces the tick rate. It does not disconnect players unless a PostgreSQL reply takes more than 15 seconds. A resume commits before the host offers the seat, and the client waits ten seconds for that offer. The lobby then tries again. During a commit, each seat holds up to 64 inputs that pass `accepts`, plus one for each queued tick. Above that limit, the host drops new inputs with `inputPolicy: "first"` and the oldest inputs with `"last"`. It still acknowledges them. [Batches](#ordered-input-batches) keep their own limit. Each save and the room record have separate 1 MiB limits. Incomplete matches and verification sessions never write these records.

Restart checks that each active profile matches the saved state and belongs to one seat. Keep the progress function deterministic. The room resumes from that state without a second call to restore. Even disconnected players must use their seat tokens to return. An attempt to use the same profile in a different match receives 4009 until leave, operator closure, expiry or a game failure (code 1011). Each of these removes the room and retains the scores. A failed transaction pauses new rooms until a restart, and the host log names the room, the tick and the cause. A confirmed rollback preserves the previous checkpoint and leaves other matches running. This also applies to a failed room removal. If the database loses the commit reply, either the new or previous checkpoint can be durable. Clients can retry either candidate token until its deadline. Restart to confirm the committed state and resume only its seats.

### Save player progress

A game can keep each player's progress across rooms, browser sessions and host restarts. Supply `saves` in the room options. The host reads and writes saves outside the simulation. The rules stay pure.

<!-- guide: fragment -->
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
- `accepts(value)` checks saved data before restore, and each new value before a write. Reject anything the current rules cannot use, but accept every value that `progress` returns.
- `restore(state, slot, saved)` returns a fresh state with that player's progress. The host calls it once for each new seat, before the first step. A resume never restores again.
- `gameId` names the game in each save and in the local store's folder. Use 1–64 letters, digits, dots, hyphens or underscores. Start with a letter or digit. A save for another game is unsupported.

The host never changes a save that `accepts` rejects. Such a profile keeps its old progress and never saves again, and the host logs each rejection. The same applies if `accepts` throws. When you change the progress shape, `accepts` must take every shape that the game wrote before, and `restore` must convert it. For example, accept both `{ wins }` and `{ wins, level }` and supply a default level in `restore`. The next write then stores the new shape.

After each step, the host compares each player's encoded progress with the previous step. It writes only a change. Writes for one profile stay in order and never overlap. A write failure leaves the last complete save. The host logs the failure, continues the match and retries with the latest progress at the next change. If progress changed while the write ran, the host retries at once. When the seat ends, for example when its room closes, the host tries one more time. If that last try fails, the host drops the progress that it could not write. If the try is still running after five seconds, the host drops that progress when the write fails. Many seats can end at the same time, for example at shutdown. The host then waits up to nine seconds, as long as other writes completed in the last five. Before it reads a profile, the host finishes earlier writes for that profile.

These rules apply to `createRoomHost` and `attachRooms`. If `progress` throws or returns data that is not JSON or exceeds 1 MiB, the host stops saves for that seat and logs it. If `accepts` rejects a value from `progress`, the host keeps the previous save, logs this once for the seat and writes the next accepted change. If `restore` throws, the player joins without saved progress, and that seat never writes the save. In each case the match continues. The persistent host [refuses the player or ends the match](#save-players-and-matches-together) instead.

#### How the host associates a save with a player

A profile key is a secret: 32 random bytes as unpadded base64url. The host creates one for a player who presents none and sends it once in the private `seat` message. The lobby keeps it in local storage for this origin and page path, apart from the seat token in session storage. On later `create` and `join` requests, the lobby sends the key. A resume sends only the seat token.

The host never stores the key. It uses the SHA-256 hash of the key as the profile ID. The save and its file name contain only this ID. A different key selects a different save, and the profile ID itself is not a valid key. Possession of the key grants that player's progress, so keep it out of URLs, logs and reports. Storage that the browser denies, cleared site data or another browser starts a new profile.

Safari also deletes this storage by itself. If the player uses Safari for seven days without a visit to your game, [WebKit removes the storage of the page](https://webkit.org/tracking-prevention/). The save stays on the host, but the browser no longer has its key. A web app on the Home Screen is exempt and has its own storage.

A player can keep the key. On a host with saves, **Room options** shows **Progress key** during play. **Copy key** copies the key without showing it. If the browser refuses, the lobby shows the key to copy by hand. To restore a key in the same or another browser, paste it there and choose **Restore key**. The next room uses it. The restored key replaces the key in that browser, so copy that one first if its progress matters. Tell your players to keep the key in a private place, such as a password manager. A browser that denies storage offers no key. The page cannot tell when a host without saves now uses the address of an earlier host with saves, so it can still show the button.

A profile can hold one seat on a host at a time. The host checks the destination first on initial admission. For example, a full host refuses a duplicate create for a live seat with 4010. If the destination permits admission and that seat has a live connection, a second `create` or `join` with the same key closes with 4009. This includes a `join` to the player's own room. Both refusals start the [two-second check](#replace-a-lost-connection) of that connection. A connection that answers keeps the seat. If the host drops it, the player can try again. If the seat has no connection, for example after the player closed the tab, a new `create` or a `join` to another room with the key replaces that seat. The host first finishes the seat's writes and reads the save. It checks the destination again after the read. A full invite, paused creation or a pending or retryable write leaves the original seat available for resume until its deadline. At the room limit, a create request can reuse the space of its own absent seat’s match. Once the destination is ready, the host ends the old match for everyone with 4004 and reserves the new seat before it reports the old room’s closure. The other players in the old match see that a player ended it. If the read fails, the request closes with 4013 and the old match continues. A `join` to the absent seat's own room closes with 4009. That player must resume the seat instead. While the host reads a profile, another request with the same key also closes with 4009. To test two players on one machine, use two browser profiles or a private window. Verification rooms ignore profiles and never read or change saves.

#### Save format and storage

Each save is UTF-8 JSON of at most 1 MiB. New profiles use v1. The host preserves the loaded version on each write. Only an explicit upgrade changes v1 to v2.

<!-- guide: output -->
```json
{"format":"simwren-save","version":1,"gameId":"my-game","profile":"<64 hex characters>","progress":{"wins":3}}
```

The host restores a save only if every check passes: valid UTF-8 JSON, the exact v1 fields above or the [v2 fields and valid checksum](release.md#upgrade-a-player-save), the same `gameId`, the same profile ID, plain JSON progress and `accepts(progress)`. Otherwise it logs a diagnostic and never writes to that save. The file stays as it was for inspection or migration. `createRoomHost` and `attachRooms` admit the player without progress. The [persistent host](#save-players-and-matches-together) refuses the player with 4013.

Each room host allows up to 16 simultaneous profile loads. A load includes the wait for earlier writes and any retry of the read. At capacity the host refuses additional loads with 4013 instead of queuing them. A disconnect or timeout does not release capacity until the underlying operation settles. If all 16 operations stall, new loads remain unavailable until storage recovers. A seat resume uses memory and needs no load.

A storage error closes the admission with 4013, so the player can retry. So does a load that takes more than five seconds. This limit covers both the wait for earlier writes of that profile and the read. A link in place of a save file is a storage error, so that admission also closes with 4013 until you remove the link. The host checks invites, room capacity and paused creation before it reads a save. An invalid request never reads storage.

Each diagnostic names the first 12 characters of the profile ID, never the key. It also gives the error message and, for a refused save, the `SaveError` code: `corrupt`, `unsupported`, `owner`, `progress`, `size` or `limit`. The host logs at most one write failure a minute and counts the rest. If any are left when the host stops, it logs how many seats lost their latest progress and how many failures had no log line.

`createLocalSaveStore(directory, { maxProfiles })` stores `<gameId>/<profile ID>.json` files. It creates the directories with Unix mode `0700` and files with mode `0600`. It refuses a directory that other users can access. Each write goes to a temporary file in the same folder, flushes it and renames it over the previous save. An interrupted write leaves the last complete save and at most a `.*.tmp` file, which reads ignore. Delete old temporary files while the host is stopped. A read opens the file without a wait for a FIFO and reads at most 1 MiB and one byte.

The first read or write takes a lock file, `.lock`, in the directory. A second store, in this process or another one, then refuses the directory until `rooms.stop()` closes the first store. `close()` stops each write that has not yet replaced its save, waits for every write to end and then removes the lock. Thus a write that outlasts `rooms.stop()` can never replace a newer save from the next host. The lock assumes one machine, one process ID namespace and a local filesystem with hard links and atomic rename.

All hosts that share a directory must use the same updated lock protocol. Older versions can bypass the guard and admit two writers. Before an upgrade or rollback, disable automatic restarts and stop all hosts that use that directory. Restart hosts only after all use the target version.

After a crash, a store can replace a lock only if it confirms that its owner process has exited. The store keeps the old file open to prevent inode reuse. It takes a temporary guard (`.lock.1`), checks that the directory still names the same file, then renames the guard over the old lock in one operation. A second store cannot move a live lock aside. If a crash leaves a guard, the next store recovers it by the same procedure with `.lock.2` and so on. Recovery stops after 16 guard levels to bound open files. A live or reused process ID, an unreadable or malformed lock, or an uncertain process check blocks takeover. Stop all hosts before you remove any lock or guard by hand.

Any client can present a new profile key, so clients can add files to the directory. Each file holds up to 1 MiB. The store refuses a new profile when the directory already holds `maxProfiles` saves, 10000 by default. It counts the files again before a refusal, at most once a second, so removed saves free places without a restart. The host logs that refusal and stops saves for that seat. Existing profiles still save. Choose a limit that fits your disk, keep the directory on its own volume if you can and delete files you no longer need.

For SQLite, replace the local store in the example with `createSqliteSaveStore("./private/players.sqlite")` from `simwren/server`. Node loads its built-in SQLite module on first use. Use an existing trusted local directory and a private file (Unix mode 0600). The store does not create the directory. It throws at the start if the host cannot write to the file. Each write runs synchronously. Use one host per file.

Keep other tools away from the live file. A backup, a database browser or a shell can lock it, even if it only reads. The store tries again for two seconds without a pause in the matches. After that the write fails, and a load closes with 4013. An open transaction in a shell blocks all saves until it ends, so players can lose progress. Stop the host before you copy or inspect the file.

For PostgreSQL, install `pg` in your host project. Pass a connected client or pool in autocommit mode to `await createPostgresSaveStore(pool)` from `simwren/server`. The adapter creates `simwren_saves` in the current schema. Use a trusted schema, UTF-8 and a consistent search path. Grant table creation at setup. For a runtime role with schema usage, sequence usage on `simwren_saves_revision_seq` and table read, insert and update grants, pass `{ createTable: false }` as the second argument after setup. The caller owns the connection. Await `rooms.stop()` and drain the pool with `await pool.end()` before a replacement host takes ownership. Multiple hosts can share the database if each game and profile pair has one writer. Route each profile to one host. Concurrent writes to the same profile replace each other.

Each write first reserves a revision from the table sequence. Keep the default sequence cache of one. A delayed write cannot replace a higher revision. A lost PostgreSQL reply can leave the commit outcome unknown. The host invalidates its cached value and retries the latest progress on the next change or seat release. Check the stored value after a shutdown error.

Back up the PostgreSQL sequence `simwren_saves_revision_seq` with the table. A full `pg_dump` and `pg_dump -t simwren_saves` include its value. `COPY`, `INSERT ... SELECT`, `pg_restore --data-only -t simwren_saves` and logical replication do not. PostgreSQL would then refuse new progress for the copied profiles. Before its first write, the adapter reserves one revision, compares it with the highest stored revision and raises the sequence if it is behind. This check reads the whole table. By default it runs once at startup, so the database must be available then. With `{ createTable: false }` the adapter sends no query at startup, so the host can start while the database is down. Each write then runs the check first, until one check succeeds. The runtime role needs `UPDATE` on the sequence only to raise it. Without it, startup fails, or with `{ createTable: false }` each write fails, and the error names the sequence. Run `SELECT setval('simwren_saves_revision_seq', (SELECT max(revision) FROM simwren_saves))` once as the owner, then start the host again.

Both database adapters rely on operator quotas for disk usage and profile counts. Limit room creation and monitor storage. Both adapters preserve save text and the 1 MiB limit. Neither imports old files automatically.

For other storage, implement `SaveStore`. `read(gameId, key)` returns the text or `undefined` when no save exists. `write(gameId, key, text)` must replace the text atomically and reject on failure. The key is the profile ID. Reject with a `SaveError` to refuse a save for good, for example above a limit. After any other rejection, the host assumes that the store may have committed the text, so it writes the latest progress again on the next change or seat release. The optional `close()` runs once when the final writes of `rooms.stop()` finish or time out. It must wait for writes that still run. A write must not replace the text after `close()` starts.

A room on a host with saves starts its capture at the first step, after restore. If a player's progress was restored, the trace has `restored: true` and starts from the restored state. `replayTrace`, `Project.replay` and the CLI `replay` command then start from the recorded initial state. They report `restored: true`, and the CLI adds a note. They do not check tick 0 against `game.initial()`. To check tick 0 too, pass the expected state to `replayTrace(game, trace, rulesRevision, initialState)`.

#### Saves in rooms and in a container

A standalone project returns `createRoomHost(game, files, { ...options, saves })` from its own `createRoomHost` method. The `rooms` and `deploy` commands both use this method. Keep the store in `./data`, which is the only folder that a container can write. Then add [`deploy --data NAME`](deploy.md#keep-player-saves), or the deployment fails. For a [folder without Docker](deploy.md#player-saves-without-docker), the store is in `app/data`. Use SQLite, because a local store can stay locked after a container crash.

<!-- guide: fragment -->
```ts
import { mkdirSync } from "node:fs";
import { createRoomHost, createSqliteSaveStore } from "simwren/server";

createRoomHost: (files, options) => {
  mkdirSync("data", { recursive: true, mode: 0o700 });
  const store = createSqliteSaveStore("./data/players.sqlite");
  return createRoomHost(live, files, { ...options, saves: { ...saves, store } });
},
```

Here `saves` holds the other save options from the example above. Create the store inside the method. `deploy` starts one host for its startup check and then the live host. The first host closes its store when it stops, so a shared store no longer works for the live host. In a new project, Git ignores `/data/` and `/.simwren/`. In an older project, add these lines to `.gitignore`. Keep static game data in another folder, such as `src/data`.

### Custom clients

Import `connectRoom<View, Input>` from `simwren/rooms` for a custom lobby. Bundle the module or map it to the sibling `rooms.js` file. Supply an admission request and three callbacks. The browser opens one same-origin WebSocket per call. The caller owns retries.

<!-- guide: fragment -->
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

Here `showInvite`, `render` and `showStatus` belong to the game. Save the latest token synchronously in the `seat` callback. The SDK confirms every seat after the callback returns. It serializes asynchronous draws, keeps only the latest pending snapshot and waits for an active draw before it calls `closed`. Use the optional `transportClosed(reason)` callback for immediate recovery while a draw is still in progress. The lobby orders draws across reconnects. If `draw` throws or its promise rejects, the SDK closes the connection with the reason `invalid`. It then passes the original error to `reportError()`, or to `console.error()` in a browser without it. An error in `seat`, `invite` or the handler of `partialDecoder` does the same. A malformed message also gives `invalid`, but never reaches the diagnostics, because it can hold private data. The client rejects input until a draw completes for the current roster. Send a move with `client.send(move)`. A positive sequence number means the client sent the frame, and `false` means it did not. The host can still reject a stale or illegal move. `client.close()` disconnects for a later resume. `client.leave()` requests a permanent end for everyone and drops a snapshot that still waits for a slow draw. `client.release()` gives up only the seat of a [guest who still waits](#before-the-match-starts). The host then closes the connection and the client reports `ended`. If the match starts first, the host ignores the request, so keep the token until that close. `release()` also returns false during play. In an [open co-op roster](#leave-an-open-roster), it works for every player at any time, and `leave()` from a guest does the same. `leave()` returns false before the first snapshot, without a live connection or after a prior leave.

### Wire messages

Use text JSON on `/play` without a query. The host allows five seconds for admission and limits incoming messages to 2176 bytes. The `input` of a command can have 2048 bytes of JSON text, as `JSON.stringify` writes it. A larger message or command closes the connection with code 1009. The first message has one of these exact shapes.

<!-- guide: fragment -->
```ts
type Admission =
  | { type: "create"; profile?: string; name?: string }
  | { type: "join"; invite: string; profile?: string; name?: string }
  | { type: "resume"; token: string };
```

The optional `profile` is a [profile key](#how-the-host-associates-a-save-with-a-player). A host without saves ignores a valid key. A malformed key fails admission with 4008. The optional `name` is a [player name](#player-names) of at most 80 UTF-16 units. A longer name or another type fails admission with 4008. If nothing remains after the host cleans it, the player has no name. The host closes an admission with any other field with 4008.

The host sends the holder a private `seat` message with `roomId`, zero-based `slot`, a fresh `token` and `reconnectMs`. Only the creator receives `invite`, and only until all players are connected together. A host with saves adds `profile` with a new profile key when the request had none. The client accepts only the documented `seat` and `snapshot` fields, and an `invite` message only after it [removed a player](#remove-a-player). It closes with 4002 when a message has a field that it does not know, so a new wire field is a [breaking change](release.md#version-policy). Upgrade the host and any custom client that bundles `simwren/rooms` together. The lobby that `roomClientFiles()` serves always comes from the same package as the host. The invite has 12 uppercase letters or digits, excluding I, O, 0 and 1. A token encodes 32 random bytes as unpadded base64url.

Store the token from `seat` and confirm within five seconds. Send `{"type":"ready"}` unless the seat includes [a partial journal](#partial-entity-snapshots). In that case, process its events first and add `receivedV1` with the journal tick to the confirmation. A resume must also meet the original deadline. If a new arrival drops before confirmation, the host frees its slot. The invite deadline starts at creation. If the creator never confirms, the host removes the room at the earlier of the two deadlines. The host waits for this confirmation before it sends a live snapshot or accepts commands. A second connection cannot claim the same seat while confirmation is pending. A confirmed resume retires the old token.

If a resume breaks before confirmation, retry with the latest token you received. The host keeps at most the presented token and its replacement. The next attempt retires any unpresented alternative. Neither an incomplete exchange nor a failed attempt extends the original deadline. If a new seat never reached confirmation, the host answers `expired`. Repeat the original create or join request. The lobby does this by itself and keeps the invite code until the first snapshot.

Each `snapshot` carries `roomId`, `slot`, `connected`, `state`, `phase`, `epoch`, `tick` and `ack`. `ack` is the highest input `sequence` from this connection that the room handled, or 0. See [acknowledgements](prediction.md#acknowledgements-on-the-wire). Reload tabs that were open before a host upgrade, because the client and the host must come from the same package version. The phase is `waiting` until all players are connected together, then `playing` or `paused`. If at least one player has a name, the first `snapshot` of each epoch also carries `names`, with a string or `null` per slot. `connectRoom` adds these names to every later snapshot of that epoch. A custom client must keep them itself and drop them when the epoch changes. During a wait or pause, optional `expiresInMs` reports the time from transmission until the room closes. The countdown is approximate. The server owns the deadline. Tick 0 precedes the first step. A tick counts one simulation step even if the game resets an internal counter. Each roster change advances the epoch and clears pending inputs.

The browser waits ten seconds for the `seat` message. From then on, after 15 seconds without an update, it sends `{"type":"ping"}`. The host answers with `{"type":"pong"}`. If no reply or snapshot arrives within ten more seconds, the client reports a disconnect even if the socket still appears open. This check also covers a paused or waiting room and a first snapshot that waits for slow storage.

The host drops a connection that floods it, because the reads would delay every match in the process. Each connection has a budget of 2,000 messages a second, or four times a full batch and one receipt per step if that is higher. WebSocket ping and pong frames count too. A message can have at most eight fragments, and the host closes the connection with code 1008 after more. Browsers send these short messages in one piece. A connection saves up to eight seconds of unused budget. That covers a seat that sends at its full rate for the 25 seconds of silence after which the client gives up, so a host stall does not cost a player the seat. The drop has no close code. The client reports `disconnected`, and the seat stays reserved for the usual reconnect time. The host answers at most ten `ping` messages in each window of one second. `attachRoom` has the same budget and frees the seat at once. The limit covers one connection. Limit the number and rate of connections at the [proxy](deploy.md#private-proxy-configuration).

Send `{ type: "input", epoch, sequence, input }` during play. Use the current epoch and a strictly increasing positive safe integer sequence per connection. The client SDK supplies both. The server rejects duplicate and out-of-order inputs. Game-specific turn or round checks still belong in `legal`. Send `{ type: "leave" }` to end the match for everyone, also before the start. A waiting guest sends `{ type: "release" }` to [give up only that seat](#before-the-match-starts). The host ignores a release from the creator or after the start. An [open co-op roster](#leave-an-open-roster) has its own rules for both messages.

| Close code | Client reason | Meaning |
| --- | --- | --- |
| 4000 | `disconnected` | Admission or confirmation timed out |
| 4001 | `unavailable` | Invite unknown, retired or full |
| 4003 | `expired` | Room or reservation expired, or token invalid |
| 4004 | `ended` | Player or host ended the match, or this player gave up the seat |
| 4009 | `occupied` | The seat still has a socket, or the profile has a seat with a live connection or a load in progress |
| 4010 | `busy` | Host at capacity or stopped |
| 4011 | `draining` | The operator paused new rooms. Existing invitations and seats remain valid. |
| 4012 | `verification` | The operator ended the verification room. Check the CLI report for the result. |
| 4013 | `storage` | The host reached its profile load limit, storage failed or the wait exceeded five seconds. Retry later. A [persistent host](#save-players-and-matches-together) also sends this code when it cannot use a save. Then each retry fails until you fix the save or the game. |
| 4014 | `removed` | The player in the first seat of an open roster [removed this player](#remove-a-player) |
| 1008, 1009, 1011, 4002, 4008 | `invalid` | Policy, payload, game, snapshot or admission failure |
| Other | `disconnected` | Transport loss or server shutdown |

## Trust boundary

Use trusted games and trusted host access. Anyone with access can create a room. A code grants an unclaimed seat, and an unused reconnect token grants its reserved seat. Any admitted player can end that match. In an [open co-op roster](#leave-an-open-roster), only the player in the first seat can. Keep credentials out of URLs, logs, public reports and traces. An [invite link](#invite-links) is the one exception. Browsers do not send its fragment to the server, but the link can stay in a chat or in browser history. Send it as privately as the code. It stops working when the invite retires. Scripts on the same origin can access browser storage. Use separate origins for unrelated games. Local processes can connect without a browser Origin header. The host checks a supplied Origin against the Host header. With `rooms --address`, anyone who can reach that address can create a room over plain HTTP. If you run your own host beyond loopback, restrict access and use TLS with a trusted reverse proxy. A profile key is a bearer secret, not an account. Clients choose their own keys, so set `maxProfiles` for the local store to limit the disk space that saves can use. The SDK supplies no accounts, recovery of lost profile keys, shared save storage, load balancing or discovery service.

## Ordered input batches

Set `batch: { limit: 8, select }` instead of inputPolicy. Each slot gets 1–64 attempts per step, including invalid commands that reach the queue. Overflow counts as handled for acknowledgements. Hosts validate and normalize commands, then call select once with a nonempty list of legal inputs in arrival order. Return one legal command or null. Each seat has a separate bounded queue during a storage commit. Hosts normalize fresh selections and check the result again and discard invalid selections. Never mutate the list. Seat resets discard queued work. The trace retains the selected frame, so replay needs no batch logic or format change. The built-in predictor still models first or last selection only.

The [Seed Dash tap](https://github.com/danjdewhurst/simwren/blob/main/examples/seed-dash/motion.ts) chooses the first press or last destination. The [combat trigger](https://github.com/danjdewhurst/simwren/blob/main/examples/combat/game.ts) ignores release-only batches. Both are optional trials with [test adapters](https://github.com/danjdewhurst/simwren/blob/main/test/batch.test.ts). Run `node --test test/batch.test.ts test/rooms.test.ts test/private.test.ts`. A press survived release and 100 moves, the bird moved one tile, both recorded frames replayed, and the weapon fired once.

## Open co-op roster

Pass a synchronous `roster(state, slot, change, tick)` function to `createRoomHost` to start with one confirmed player. Return fresh state before the next projection. The host calls it for `joined` (also replacements), `disconnected` and `resumed`. Reset all personal fields on join. Only the game can select safe spawns and absent-player rules. The [Burrowbound trial](https://github.com/danjdewhurst/simwren/blob/main/examples/burrowbound/roster.ts) keeps disconnected partners in place and spawns replacements beside their partner and keeps team gold. The [four-seat trial](https://github.com/danjdewhurst/simwren/blob/main/test/rooms.test.ts) resets a private score on replacement. Both need seat changes between steps because a null command can also mean idle. [Paint the Quay](https://github.com/danjdewhurst/simwren/blob/main/examples/paint-quay/game.ts) is a complete game with an open roster of eight seats. A new player gets a free place and an empty score, and a returning player keeps their paint.

Upgrade the host and client together before you enable this option. The opt-in version 1 snapshot adds `rosterV1`, the remaining invite duration in whole milliseconds or zero after expiry. Older clients reject the extra field with code 4002. The creator can copy the invite in **Room options**. The original invite admits guests until inviteMs even after the room fills. Each disconnected seat stays reserved for reconnectMs. An empty room pauses until someone joins or resumes, then closes if all reservations expire first. Roster changes invalidate pending inputs and advance the epoch. A verification room calls `roster` too, but it waits for both seats and sends no `rosterV1`.

### Leave an open roster

**Room options** shows **Leave room** to every player. After one confirmation the player gives up the seat, and the others play on. The host calls `roster` with `disconnected`, and the next guest can have the seat at once. The page forgets the seat, so a reload does not return to it. The room closes when no player and no reserved seat is left.

Only the player in the first seat also sees **End match**, which closes the room for everyone. If that player leaves, the next player who joins gets the first seat. That player then sees the invite, while it is valid, and can end the match and [remove players](#remove-a-player). Until then nobody can, and the others can only leave.

On the wire, the host accepts `release` from every seat during play. It treats `leave` from any seat but the first as `release`, so an old or changed client cannot end the match.

### Remove a player

In an open roster, the player in the first seat can open **Room options** and **Players**. The list shows each connected player, and each absent player with a [name](#player-names), by name or number. **Remove** asks for one confirmation. The removed player loses the seat at once and reads **The host removed you from this room.** The others play on, and `roster` gets `disconnected` for a player who was connected.

The old invite stops working. The host makes a new one with the same deadline, and **Room options** shows it. After the deadline, there is no new invite. Send the new one only to the players who may come back. Players are anonymous, so a removal is not a ban. Anyone with the new invite can join.

On the wire, the first seat sends `{ type: "remove", slot, epoch }` with the current epoch. The host ignores a request from another seat, for the first seat, for an empty seat or with another epoch. Each roster change advances the epoch, so a late click cannot remove a player who has just joined. The host closes the seat with 4014. It then answers the sender with `{ type: "invite", invite }` if the invite is still valid, and never sends that message otherwise. In a [custom client](#custom-clients), call `client.remove(slot, frame.epoch)` and read the new code in the optional `invite` callback. Handle the reason `removed`, and do not retry.

Record seat changes in order alongside accepted frames for replay. The host rejects fixed-roster capture, saves and recovery with this option. Fixed-roster messages, defaults and saved formats stay unchanged. No extra dependency is required.

In a [checkout](https://github.com/danjdewhurst/simwren/blob/main/CONTRIBUTING.md#set-up-a-checkout), run `node --test test/rooms.test.ts test/burrowbound.test.ts`. The controlled-clock trial advanced the first score through a disconnect, restored slot 1, rejected duplicate and stale tokens, then replaced slot 1 at expiry. Replay reproduced all four scores after a JSON round trip.

## Snapshot cadence

Set `tickMs: 1000 / 30, cadence: { every: 2, maxCatchUp: 4, urgent: state => state.finished }` on a game for 30 steps and 15 regular updates per second. Both [single](https://github.com/danjdewhurst/simwren/blob/main/src/server.ts) and [private](https://github.com/danjdewhurst/simwren/blob/main/src/server/rooms.ts) hosts use the same fixed deadlines and publish roster changes immediately. Use the optional urgent predicate to publish final states between regular updates. It runs on skipped ticks. Use only public events because the delivery time can reveal private state. A congested socket over 64 KiB disconnects on publication. Input, capture and persistence still run per step. A resumed private room starts a fresh clock.

Use a positive safe integer for every, 1–2147483647 ms for tickMs and 1–64 for maxCatchUp (default 4). After a stall the clock drops excess elapsed intervals. During a database commit the host queues at most maxCatchUp extra steps and drops them on a roster change. Omit cadence for the original interval timer and one update per step. Single rooms check the same `tickMs` range without cadence and throw a `RangeError` outside it. No protocol, trace or dependency changes.

In a [checkout](https://github.com/danjdewhurst/simwren/blob/main/CONTRIBUTING.md#set-up-a-checkout), the controlled clock in `node --test test/cadence.test.ts test/rooms.test.ts` produced identical 1,800-frame traces over 60 seconds with 1,800 and 900 periodic snapshots. The socket test covers independent rooms, pause, resume and teardown.

## Partial entity snapshots

A private host can send each player only the entities that changed since the last update. The lobby and `connect(draw, closed)` need no change. Give the view an `entities` array with a stable `id` for each item, and set `partial: true` in the host options.

<!-- guide: fragment -->
```ts
const game: PrivateGame<State, Move, View> = {
  ...rules,
  view: (state, slot) => ({ clock: state.clock, entities: itemsFor(state, slot) }),
};
const host = createRoomHost(game, files, { partial: true });
```

[Foggy Pane](https://github.com/danjdewhurst/simwren/blob/main/examples/foggy-pane/game.ts) sends a drawing this way.

`draw` gets the complete view on each update, also after a reload or a lost connection. Do not change it, because the next view shares its unchanged entities. Put large data that changes seldom in `entities`. The host sends every other field again in each update. If an entity comes, goes or changes places, the host also sends the ID of every entity again. For a view with hundreds of entities, use short IDs and keep a stable order.

A view can also have a `critical` array of events that the player must not miss. Handle them with `onCritical`, directly after `connect()`.

<!-- guide: fragment -->
```ts
const room = connect<View, Move>(draw, closed);
room.onCritical((tick, events) => handle(tick, events));
```

The lobby calls the handler once per tick, before the draw of that tick. If the handler throws, the error goes to `reportError()` and the connection closes. Without a handler, the lobby drops the events and warns once in the console with the tick. A host without `partial` leaves `critical` in the view and never calls the handler.

For a [custom client](#custom-clients), pass `partial: partialDecoder((tick, events) => handle(tick, events))` to `connectRoom` from `simwren/rooms`. Reuse that decoder across reconnects for one seat, and create a new one for each new seat. Clients of an older SDK version require the default full protocol. No saved formats or dependencies change.

Before you upgrade a `partial` host from 0.3.1 or older, let every match finish, also matches that [recovery](#recover-private-matches) or a persistent host keeps. A page that stays open during the upgrade runs the old client. It cannot read the new messages, so it closes and forgets its seat.

The host details follow. Project a fresh object with an `entities` array of unique string or safe integer IDs (the `id` field). Include optional `critical` events for this tick only. These events must remain safe for the same seat to see later. The client handles them synchronously once per tick before draw and omits that field from the reconstructed view. Other fields replace their predecessors and can contain disposable effects. Treat views as immutable. The host projects every step to retain events even at reduced snapshot rates.

Version 1 `partial` messages replace state with `fields`, `changed`, `removed`, `order`, `base` and `retained`. A null base replaces all entities. Otherwise base names the previous sent tick in this epoch. `order` lists every entity ID in view order. The host leaves it out if no entity came, went or changed places since base, and the client then keeps its last order. A message with a null base always has it. The client requests `resync` on mismatch. If `retained` has events, the client sends `received` with tick after reconstruction. Both controls carry version 1 and epoch. Roster changes, resume and the first update after congestion send full views. The journal survives a socket loss in memory only. Open rosters retain earlier unacknowledged events for a returning seat. Events during absence are outside the journal. A replacement starts with an empty journal. Keep durable outcomes in state.

Each seat retains at most 4,096 entities (1 MiB summed JSON) and 64 unacknowledged event batches (1,024 JSON bytes each). An oversized batch or invalid ID is a game error. The host disconnects on oversized entity sets, a full journal, four consecutive periodic writes blocked above 65,536 buffered bytes, or one blocked roster update. Leave room for round-trip latency and catch-up steps. A synchronous burst that fills all 64 entries can disconnect even a responsive client before the next socket read. At 32 outstanding batches the host can send early, even between scheduled updates. On resume, a seat with 32 or more batches receives them in `journalV1` on the seat offer. The client processes them before activation and echoes the last tick as `receivedV1` on ready. The five-second confirmation timeout and the original seat deadline still apply. Other peers receive their own updates until normal roster pause.

The [interest benchmark](https://github.com/danjdewhurst/simwren/blob/main/examples/interest/benchmark.ts) and [private host](https://github.com/danjdewhurst/simwren/blob/main/src/server/rooms.ts) compare only projected data per seat. In a [checkout](https://github.com/danjdewhurst/simwren/blob/main/CONTRIBUTING.md#set-up-a-checkout), run `node examples/interest/benchmark.ts`. Over 120 ticks with one moving entity per view, the eight clients received 32,116–33,955 JSON bytes each versus 246,744–437,064 for full views. All reconstructed views matched. Counts exclude transport headers and upstream acknowledgements. Run `node --test test/partial.test.ts test/rooms.test.ts test/room-client.test.ts` in the same checkout for omission, privacy and reconnect tests.
