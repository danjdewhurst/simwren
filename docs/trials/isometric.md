# Isometric Canvas trials (#291)

The [two synthetic scenes](../../examples/trials/isometric-scenes.ts) map Burrowbound players and Seed Dash birds onto a small board with a two-tile wall and a single pillar respectively. Both need diamond selection and consistent depth beyond the existing flat camera. `isometric` from `simwren/ui` leaves artwork, camera placement and coverage predicates to each client. No existing imports, defaults, errors, protocols, saves or dependencies change.

Use CSS pixels relative to the canvas for both touch and pointer input. Subtract the canvas offset and any panel translation first. Scale the backing buffer separately. Supply the projected centre of tile (0,0) and a positive half-width after zoom. Nonfinite camera values or nonpositive sizes throw RangeError. Tiles have a 2:1 aspect ratio. Half-tile boundaries round toward positive infinity. Clip the returned coordinates to the game board as needed.

Pass unique stable numeric IDs. Sort by foot depth (x+y) then ID. Split wide walls into individual tile faces. Pass the same actor object to hidden or it throws RangeError. Only later items can hide the projected foot. These scenes approximate the face with a rectangle and mark hidden birds with a dashed outline. They do not test pixel masks.

Run `node --test test/isometric.test.ts`. Node 26.15.1 passed 4050 centre round trips across two widths, three densities and three zoom levels, plus boundary and overlap tests. With Playwright Chromium installed, run `node examples/trials/isometric-scenes.ts --before` and `node examples/trials/isometric-scenes.ts`. Both write to /tmp/sim291-{before,after}-{960,390}.png. Before draws all actors last. After uses depth and coverage. The viewport and scene data match within each pair. Each capture also checks Chromium pointer and touch coordinates on both sides of a tile edge in both panels. These are emulated views.

| Viewport | Before | After |
| --- | --- | --- |
| Desktop 960 × 540, 1× | ![Before](291-before-960.png) | ![After](291-after-960.png) |
| Phone 390 × 720, 2× | ![Before](291-before-390.png) | ![After](291-after-390.png) |
