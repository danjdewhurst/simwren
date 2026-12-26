# Terrain Trail

From a checkout with Node 24 or 26, run `npm ci` and `npm run start:trail`. Use `npm run start:trail -- landscape.json` to play a [Terrain Studio](../terrain/README.md) export with at least two grass points. Check that your map has routes from the centre and the most distant grass point. They can be isolated.

1. Open port 3197 in two fresh tabs. Select **Create room** in the first. Enter its invite code in the other and select **Join room**.
2. Use arrow keys or direction buttons. The browser keeps shortcuts with Alt, Ctrl or Cmd. Orange marks your position and purple marks the other player when in view. A step covers one metre. Both players can share a point. The host applies at most one step per slot every 90 ms. Water, trees, cliffs over 1 m and map edges block travel.
3. Reload either tab within 60 seconds to resume its seat. The room pauses while a seat is absent. The SDK needs session storage to recover after reload. Restart of the host ends all rooms.
4. Append `#kib=150` to the page address and reload for a two-tile cache. The default 1200 KiB fits 16 tiles. Use `#eager` to fetch all 48 tiles before travel. Each tab has its own policy.

## What the budget covers

The server keeps the 128 × 96 m map and precomputes both files for each tile. The WebSocket carries two positions. Each browser requests the current tile first, then the requested destination and neighbours in order of distance to their nearest owned point. Up to three pairs load at once. Each pair reserves 76,617 bytes of payload capacity, including the two 16-byte receipts. The terrain file holds 17 × 17 little-endian doubles interleaved with cover bytes. The shade file supplies 136 × 136 RGBA pixels. Canvas uses the original buffer. Internal edges belong to the next tile, and the outermost tiles include the final row and column.

Dark regions lack data or lie outside the map. A tile becomes available only after both files arrive at the expected sizes. Try the step again when ready. Select **Retry tiles** after a failure or a five-second timeout. The cache drops distant pairs and aborts obsolete work. The client keeps the destination until the host acknowledges the move. The host checks adjacency, terrain and both destination receipts. Receipts change at server start. They guard against incomplete loads in the demo. A modified client could retain or share them after eviction. The server cannot verify browser memory.

## Reproduce the comparison

Run `CHROME_PATH=/usr/bin/google-chrome npm run test:trail` after the main checks. The [browser test](../../test/trail-browser.ts) uses fresh contexts, seed 116 with a one-metre step and cliff near player two, and a local private host. The first player moves west from (64,48) across a seam. The second moves east from (0,0) with the default budget. A third run delays a shade request, returns 404 and checks retry at 150 KiB. The [Node tests](../../test/trail.test.ts) also force a cancelled request to complete after a change of direction.

Cold time starts at the first full-roster snapshot and ends after the first playable canvas draw. It excludes page and lobby time. Peak counts retained buffers for completed tile pairs. It excludes partial downloads. It excludes browser overhead, garbage awaiting collection, network buffers and the shared canvas. Frame stalls count animation frame gaps above 50 ms through the two moves. Inspect `window.trailMetrics` for live values. One Linux Chrome 156 run gave these results.

| First player | Cold (ms) | Peak bytes | Worst gap (ms) | Stalls |
| --- | ---: | ---: | ---: | ---: |
| Stream | 12.9 | 1,225,872 | 16.8 | 0 |
| Eager | 108.5 | 3,677,616 | 17.2 | 0 |

Timings vary with machine load. This short local run does not predict WAN or physical phone performance. [Before](../../docs/assets/stream-before.png) shows the Studio playtest and [After](../../docs/assets/stream-after.png) shows the local camera in a two-player room. Both use Chrome at 1280 × 800, seed 116, (64,48).
