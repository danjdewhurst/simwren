# Spectators

> **Deprecated from 0.4.3.** Version 0.6.0 can remove `simwren/spectators`. See the [replacement](release.md#deprecated-modules).

Run `node examples/spectators/demo.ts` in the repository after `npm ci`. Two WebSocket clients play a synthetic Tide Call deal. A third joins after the first round, follows slot 1, seeks a recorded score and exports two frames as JSON. The demo prints the results and clip, then closes both listeners. Its fixed seed and credential are for local tests only.

## Host a feed

Use a dedicated HTTP server for `/watch`. The existing single-room server owns `/play`. A spectator never joins its roster or sends commands to the match. Supply the returned function as the room's capture hook.

<!-- guide: fragment -->
```ts
import { attachSpectators } from "simwren/spectators";
import { attachRoom } from "simwren/server";

const capture = attachSpectators<Deal>(watchServer, {
  limit: 12,
  cameras: 2,
  history: 600,
  delayTicks: 10,
  admit: request => canWatch(request) ? [0, 1] : null,
  project: (deal, slot) => ({
    score: deal.scores[slot],
    last: deal.last,
    winner: deal.winner,
  }),
});
attachRoom(playerServer, game, capture);
```

Handle HTTP errors on the dedicated server. Call `capture.close()` before you close the HTTP server to detach the feed, release replay data and terminate active sockets. A closed feed ignores later captures. The feed checks all viewers, even during replay, every `heartbeatMs` (default 30000, integer 1–2147483647). A missed pong costs the viewer its slot at the next check. At the viewer limit plus eight sockets, the server rejects further upgrades with HTTP 401 to bound incomplete close handshakes.

Authenticate each request in the host's synchronous `canWatch` policy. Use TLS and separate player authorization. A watch credential must grant no seat access. For browsers, route both paths through the same origin and authenticate the session there. Admission runs once per connection. It must return a nonempty list of authorized zero-based camera indices in preference order. A null, invalid list, exception, full feed or absent match denies access with close code 1008.

All counts must be safe integers. Set a nonnegative concurrent socket limit (zero closes admission), a positive camera count and a history capacity in frames above the nonnegative delay (default zero). Invalid settings throw `RangeError`. Tick zero is the initial state. Each record advances one tick. A camera may follow one player or show a public overview. The host defines each view explicitly. Return at most 64 KiB of JSON per camera per tick from a fresh state copy. Never include hands, pending moves, secrets or private traces. The host trusts this code. Projection failure clears the feed and closes viewers.

The server retains only projected JSON for the last `history` ticks, including delayed frames. Choose small views and a capacity that fits the largest clip you can serve. Each tick costs one state copy and projection per camera. All viewers of one camera get the same bytes, but the host still sends them to each viewer inside the match step. Measure the step before you raise `limit` above 100 or project large views. A successful seek pauses live updates but does not pin history. Finish freezes replay at the last visible tick, so the delayed tail stays private. A new capture clears history and disconnects viewers for fresh admission. The feed is process-local. To replay a trusted recording separately, start a capture with its initial state, call `record([], state)` for each resulting state in order and call `finish()`. Keep the source recording on the host.

## Wire protocol

Use UTF-8 JSON text messages of at most 1024 bytes. On admission, the server sends the latest visible frame for the first permitted camera, or `{"type":"waiting"}` until the delay passes.

| Request | Result |
| --- | --- |
| `{"type":"live","camera":1}` | Select an authorized camera and resume live frames with `type`, `tick`, `camera` and `view`. |
| `{"type":"seek","tick":32}` | Return that frame with type `replay` on the selected camera. |
| `{"type":"highlight","from":30,"to":32}` | Export `{"type":"highlight","version":1,"frames":[...]}` in inclusive tick order. Each frame contains only `tick`, `camera` and `view`. |

Each connection may send 30 requests per second. Excess requests close the socket with code 1008. The server drops a client that ignores this close and keeps sending, also one that it never admitted. Each highlight has a 1 MiB budget, with 80 bytes reserved per frame in addition to its view. An oversized clip returns unavailable. A missing, expired, reversed or delayed range returns `{"type":"unavailable"}` without a partial clip. Invalid commands, extra fields and unauthorized cameras close the socket with code 1008. Oversized messages trigger the WebSocket payload limit. The server disconnects slow consumers if queued output exceeds 64 KiB before a send. A highlight does not count against that limit. While it is on its way, the server holds live frames back and answers `seek` and `highlight` with `{"type":"unavailable"}`. A live viewer then gets the latest frame. Allow a little over 1 MiB of queued output for each viewer: one clip and the 64 KiB behind it. A viewer that never reads the clip also misses its pong, so the heartbeat removes it.
