# Simwren Studio

Build a 3D island and collect its gems alone or with a friend. Save the terrain, reusable models, placements, gems and player starts in one JSON file.

![Sunrise Grove in the Studio level editor](../../docs/assets/studio.png)

## Edit an island

Use Node.js 24 or 26. Run `npm ci` in a fresh checkout, then `npm run start:studio`. Open the root page on port 3184 in a WebGL 2 browser. Edit Sunrise Grove or select **New** for a flat island with the current asset library.

1. Choose **Raise** or **Lower** and select a point on the island. Each edit changes its height by 0.25 m. Use **Grid** to show or hide the one-metre grid.
2. Choose a model in the asset library. Click or tap an empty point for each copy. Use **Select** to inspect an object. Change its dimensions or colour and choose **Apply to all copies**. The dimensions also set each collision box.
3. Choose **Gem** to add a collectible. Use **Spawn 1** and **Spawn 2** to place the player starts. Select **Move**, then an item and its destination. **Erase** removes an object or gem. Keep at least one gem.
4. Select **Playtest** to try the current draft alone. Use WASD, arrow keys or the on-screen controls. Collect every gem, then press Escape or select **Exit play**.

The editor checks each change before it applies it. If a box overlaps another, move the two objects farther apart or reduce their dimensions. Keep starts and gems clear of obstacles and steep slopes. A valid level can still have an unreachable gem. Check the route from both starts.

## Import a model

Save this example as `pyramid.obj` and choose **Import OBJ**. Select an empty point to place the pyramid. Choose another point to reuse the same model.

```obj
v -1 0 -1
v 1 0 -1
v 1 0 1
v -1 0 1
v 0 2 0
f 1 2 3 4
f 2 1 5
f 3 2 5
f 4 3 5
f 1 4 5
```

Use a unique filename and a Y-up mesh of at most 512 KiB with triangles or convex faces. Studio derives the asset ID from the filename and assigns one colour. It embeds the triangles in the export and ignores external materials and textures. The box covers the full footprint, even where the pyramid narrows. Erase every copy before you choose **Remove unused asset**.

## Save and host a match

**Export JSON** downloads `level.json`. Save before you reload or close the tab. **Open** loads a saved draft into that tab. **Restore hosted level** returns to the server’s copy. Undo and redo cover up to 30 edits.

**Join hosted match** always uses the level that the server read at startup. To play your export together, stop the sample server. From the checkout, run the command below with the path to the downloaded file (up to 4 MiB).

```sh
npm run start:studio -- level.json
```

Open two fresh tabs on port 3184. Choose **Join hosted match** in each. The server assigns the two players, moves them every 50 ms and counts each gem once for the team. A change of players resets the match. Browser edits stay local.

See the [level format](../../docs/reference.md#studio-levels), [game rules](game.ts) and [test guide](../../docs/testing.md#studio).
