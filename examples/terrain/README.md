# Terrain Studio

Run `npm run start:terrain` from a checkout. Open port 3196. This standalone Studio page uses a top-down contour map. North is up. The white grid marks 48 tiles. Dark contours mark 2 m intervals.

1. Enter a seed from 0 to 4294967295 and select **Generate**. The same seed restores the original hills without edits.
2. Set a radius of 1–12 m. Drag **Raise** or **Lower** across a tile corner. Each stamp changes the centre by 1 m and tapers towards the edge. The footer shows the nearest vertex.
3. Paint **Forest** for a repeatable scatter of pines. **River** cuts a 2 m bed once per dry point and replaces trees with water. **Clear** removes cover but leaves the bed. **Undo** restores up to 30 strokes or map replacements.
4. Select **Playtest** and tap grass to send the orange marker along a shortest route. The marker starts at the centre or the first dry grass point in a wrapped scan. Clear some ground if none exists. Water, pines and steps over 1 m block movement in both directions. Select **Stop** to edit again.
5. **Save map** downloads `landscape.json`. **Open** restores it. To serve the saved terrain and its one-slot WebSocket game, restart with `npm run start:terrain -- landscape.json`. The browser tests edits locally. The host retains its startup map until restart. A hosted command is an adjacent integer target such as `{"x":65,"z":48}`. Record the map with the input frames for replay.

## Data and limits

Version 1 stores `version`, unsigned 32-bit `seed`, `heights` and `cover`. Both matrices have 97 rows along Z and 129 columns along X, one metre apart from (0,0). Heights range from −100 to 100 m. Cover values are `grass`, `river` and `pine`. Import checks the dimensions, values and version and accepts files up to 4 MiB. This format is separate from Studio level and project files.

In [landscape.ts](landscape.ts), `tile(map, column, row)` returns a detached 17 × 17 height and cover patch at a world-space origin. Use zero-based columns 0–7 and rows 0–5. Adjacent patches include the same edge. Use the minimum edges for entity ownership and include maximum edges only on the outer boundary. The world object supplies geometry for SDK `heightAt`. Use [game.ts](game.ts) for grid collision and navigation. Both read current cover and height directly. Movement uses cardinal steps at 60 ms per tick. There is no continuous body physics, water flow, streaming or network edit sync. The full 128 × 96 m area stays in memory.

Run `node --test test/terrain.test.ts` after a build for seed, seam, import, path, WebSocket and replay checks. Run `CHROME_PATH=/usr/bin/google-chrome npm run test:terrain` for the browser flow. Chrome 156 at 1280 × 800 drew a forest and river, raised a corner, saved and reopened the map, then walked east. The page also fit a 390 × 844 viewport. Physical touch remains unverified.

The editor rounds sculpted heights to centimetres. Imported samples retain their precision. Step comparisons allow 100 times JavaScript machine epsilon in metres to account for decimal rounding. A blocked or distant command cannot replace a legal move in the same tick.

Use [Terrain Trail](../trail/README.md) for two players and on-demand terrain and texture requests from the same saved map.
