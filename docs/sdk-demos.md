# Checkout examples and source map

[Reference](reference.md) · [Install the SDK](reference.md#use-the-sdk) · [Examples by task](examples.md)

[Try Seed Dash](#try-seed-dash) · [Try Tide Call](#try-tide-call) · [Try Beam Yard](#try-beam-yard) · [Construction rules](#construction-rules) · [Try Lantern Yard](#try-lantern-yard) · [Try Wildwood](#try-wildwood) · [Try Echo Valley](#try-echo-valley) · [Try Terrain Studio](#try-terrain-studio) · [Try Studio](#try-studio) · [Try Burrow Run](#try-burrow-run) · [Structure](#structure) · [Scope](#scope) · [Further reading](#further-reading)

## Try Seed Dash

From the repository root, run the following commands.

<!-- guide: checkout -->
```sh
npm ci
npm run check
npm start
```

The example listens on the loopback interface on port 3177. Set `PORT` to change the port. Each example host prints its local address on stderr and accepts only `127.0.0.1` or `localhost` with its own port. If you use an SSH tunnel, keep the same port number. Open the root page in one tab for practice or two tabs for a match. Tap a tile to send your wren there. With a keyboard, focus the board, move the cursor with the arrow keys and press Enter or Space. Reach five seeds with a clear lead to win. A tie extends the round. Each join or departure resets the field. Your wren moves at once because the client [predicts](prediction.md) its path. Add `#motion=off` to the address to show only the room's snapshots. Run `npm run --silent latency` to compare both displays under a simulated network delay.

## Try Tide Call

After `npm ci`, run `npm run start:tide-call`. Open the root page on port 3178 in two tabs. Choose a card in each tab by touch, mouse or keyboard. The higher card wins on a flood tide and the lower card on an ebb. The room reveals both choices together. To play alone, choose **Play with a bot**. See the [rules and player contract](https://github.com/danjdewhurst/simwren/blob/main/examples/tide-call/README.md).

## Try Beam Yard

Run `npm run start:construction` from a checkout and open port 3199 in one or two tabs. Each join or departure resets the yard. Each player can place 12 parts on the shared 10 × 6 grid. Pick a tool, toggle the orientation and select a cell. With a keyboard, the grid is one Tab stop. Move with the arrow keys, Home and End, then press Enter or Space to select. After **Confirm** the focus returns to the selected cell. Green dots mark legal starts. The outline previews the footprint. A red outline and message explain why **Confirm** is unavailable. Choose **Remove** and select any cell of your own part to estimate how many other parts will fall. A simultaneous edit can change that count. Confirm waits for the host acknowledgement before another submission. The host rejects edits from an earlier roster. On a phone on its side the grid fits the height of the screen, with the tools and **Confirm** beside it.

Try a bridge. Put vertical walls at C1 and E1, a horizontal floor at C3 and a roof at D4. Remove either wall. The floor stays up until you remove the other wall. The host drops all unsupported pieces on that tick, including those owned by other players. A roof carries no load.

### Construction rules

Import `construction`, `footprint` and `isEdit` from `simwren/construction`. The four arguments to `construction(width, height, slots, limit)` are positive safe integers. The last argument caps parts per slot. Invalid configuration throws a RangeError. Start with `{version: 1, parts: []}`. Save the structure as JSON and use `site.restore(JSON.parse(text))` on the same configuration. Restore checks the version, owners, geometry, quota and support from the ground up. It throws on invalid data. The example keeps state only for the current match.

`isEdit` checks command shape. Send `{kind, x, y, vertical}` to build or `{kind: "remove", x, y}` to demolish. Cells start at (0, 0) at the bottom left. A support occupies one cell, a wall or roof two and a floor three. `footprint(build)` lists cells to the right or, for vertical parts, up. One cell under the base must rest on ground or a non-roof part. Players can share supports.

Use `site.preview(state, slot, edit)` for both display and host legality. Pass the zero-based slot from the host. Success returns `next` and the number of additional pieces that `collapsed`. Failure returns an `error` code of `invalid`, `bounds`, `empty`, `owner`, `overlap`, `limit` or `support`. The room checks each command against the pre-step state. Beam Yard then repeats the check in slot order against the latest result, skipping null and newly invalid edits. The lower slot wins simultaneous claims. A build cannot rely on a support placed in the same tick.

The cost of `preview` and `restore` grows in step with the number of parts in the structure. On an Apple M4 Pro with Node.js 24, a removal took about 0.4 ms with 512 parts and 1.4 ms with 2,048 parts. Tests cover structures of up to 8,192 parts. The host runs `preview` for each message, so keep `slots * limit` as low as the game permits.

## Try Lantern Yard

Run `npm run start:yard` from a checkout with development dependencies. Open port 3181 in one or two WebGL 2 tabs. Hit the other courier with a ball five times, or hit ten lanterns alone. Use WASD to move, Space to jump and F to throw. The [game guide](https://github.com/danjdewhurst/simwren/blob/main/examples/lantern-yard/README.md) covers the touch controls, optional graphics and physics libraries, and the bot replay. Run `npm run --silent simwren -- playtest --game lantern-yard --json` without a browser.

## Try Wildwood

From a checkout with development dependencies, run `npm run start:wildwood`. Open port 3182 in one or two WebGL 2 tabs. Move with WASD, hold Shift to sprint and press Space on the top step to jump across the water. Drag to orbit and scroll to zoom. See the [Wildwood guide](https://github.com/danjdewhurst/simwren/blob/main/examples/wildwood/README.md) for touch controls, the fox model and the [optional 3D modules](sdk-3d.md#optional-3d-modules).

## Try Echo Valley

Run `npm run start:valley` from a checkout with development dependencies. Open port 3183 in one or two WebGL 2 tabs. Push the crate onto the gold plate and ride the lift beyond the gate. Select **Sound off** to hear the bird or look for its yellow feathers. See the [Echo Valley guide](https://github.com/danjdewhurst/simwren/blob/main/examples/echo-valley/README.md) for both rescues and the [world helpers](sdk-3d.md#terrain-and-scene-entry) for the SDK.

## Try Terrain Studio

Run `npm run start:terrain` and open port 3196. Paint a river across tiles, add trees and test a route. Save the landscape and restart with `npm run start:terrain -- landscape.json`. See the [terrain example](https://github.com/danjdewhurst/simwren/blob/main/examples/terrain/README.md) for the file format and movement rules.

Run `npm run start:trail` on port 3197 for a two-player walk with streamed terrain and textures. See [Terrain Trail](https://github.com/danjdewhurst/simwren/blob/main/examples/trail/README.md) for room setup, memory budgets and measurements.

## Try Studio

Run `npm run start:studio` from a checkout with development dependencies. Open port 3184 in a WebGL 2 browser. Place a model, change the terrain and select **Playtest** to try your edits. Select **Export level** to save them. Restart with `npm run start:studio -- level.json` from the checkout, with the path to your export. Open **Join hosted match** in two fresh tabs to collect gems together. See the [Studio guide](https://github.com/danjdewhurst/simwren/blob/main/examples/studio/README.md) for a sample OBJ file.

## Try Burrow Run

After `npm ci`, run `npm run start:burrow`. Open the root page on port 3179 in two tabs. For a match by invite link, use [private rooms](rooms.md#play-locally). Move with the arrow keys, WASD or the buttons and gather seeds. One press moves one tile. Hold it to keep walking. Stand on a door and press the `e` key (lower case) or **Door**. One wren on a door takes both wrens to the other level. Scores and collected seeds survive each transition. The round ends when no seeds remain. The [rules](https://github.com/danjdewhurst/simwren/blob/main/examples/burrow/game.ts) and [levels](https://github.com/danjdewhurst/simwren/blob/main/examples/burrow/levels.ts) show the [level format](sdk-rules.md#levels-and-scenes). The browser loads a sprite sheet that [assets.json](https://github.com/danjdewhurst/simwren/blob/main/examples/burrow/assets.json) declares. It animates the wrens and seeds, [glides](https://github.com/danjdewhurst/simwren/blob/main/examples/glide.ts) each wren to its next tile and follows your wren with a camera. Markers at the canvas edge point to the other wren and to seeds outside the view. The text above the canvas shows the scores, the other wren and the seeds left. With reduced motion, the sprites stay still, the wrens step from tile to tile and the camera moves only when your wren comes near the view edge. If the sheet fails to load, circles stand in for the sprites. Run `node examples/burrow/sprites.ts` to write the sheet again. Run `npm run --silent simwren -- playtest --game burrow --json` for a bot match that crosses the level boundary at least twice. `playtest`, `replay` and `inspect` accept Burrow traces. The `deploy` command supports only Seed Dash and Tide Call.

## Structure

| File | Role |
| --- | --- |
| [src/game.ts](https://github.com/danjdewhurst/simwren/blob/main/src/game.ts) | Defines the game contract and replays input frames. |
| [examples/cli.ts](https://github.com/danjdewhurst/simwren/blob/main/examples/cli.ts) | Connects the [CLI commands](https://github.com/danjdewhurst/simwren/blob/main/src/cli/commands.ts) to Seed Dash, Tide Call, Burrow Run, Lantern Yard and the [replay SDK](https://github.com/danjdewhurst/simwren/blob/main/src/testing/replay.ts). |
| [src/level.ts](https://github.com/danjdewhurst/simwren/blob/main/src/level.ts) | Validates tilemaps, creates entities with stable IDs and builds the world for a new level. |
| [src/server.ts](https://github.com/danjdewhurst/simwren/blob/main/src/server.ts) | Attaches one authoritative WebSocket room to an HTTP server. |
| [src/server/rooms.ts](https://github.com/danjdewhurst/simwren/blob/main/src/server/rooms.ts) | Owns the invites and reserved seats for independent matches. |
| [examples/seed-dash/game.ts](https://github.com/danjdewhurst/simwren/blob/main/examples/seed-dash/game.ts) | Defines the field, legal targets, movement, scores and round reset. |
| [examples/seed-dash/playtest.ts](https://github.com/danjdewhurst/simwren/blob/main/examples/seed-dash/playtest.ts) | Runs the bots and checks the replay. |
| [src/predict.ts](https://github.com/danjdewhurst/simwren/blob/main/src/predict.ts) | Interpolates between snapshots and predicts this player's commands in the browser. |
| [examples/seed-dash/client.ts](https://github.com/danjdewhurst/simwren/blob/main/examples/seed-dash/client.ts) | Draws server snapshots and maps taps to tiles. |
| [examples/seed-dash/motion.ts](https://github.com/danjdewhurst/simwren/blob/main/examples/seed-dash/motion.ts) | Supplies the prediction and blending rules. It turns the `#motion` mode that `client.ts` reads (the default `predict`, `smooth` or `off`) and the reduced-motion setting into predictor options. |
| [examples/seed-dash/latency.ts](https://github.com/danjdewhurst/simwren/blob/main/examples/seed-dash/latency.ts) | Compares the three display modes under simulated network profiles for `npm run --silent latency`. |
| [examples/seed-dash/serve.ts](https://github.com/danjdewhurst/simwren/blob/main/examples/seed-dash/serve.ts) | Serves the demo and attaches the room. |
| [test](https://github.com/danjdewhurst/simwren/tree/main/test) | Checks game rules, replay and real WebSocket clients. |

A [public or private game](https://github.com/danjdewhurst/simwren/blob/main/ARCHITECTURE.md#player-views-and-command-legality) supplies `slots`, `tickMs`, `initial()`, `accepts(value)` and `step(state, inputs)`. Each frame holds one command or `null` per slot. The last valid command before a tick wins by default. Set `inputPolicy: "first"` to keep the first valid command per slot in that tick. A null command leaves the prior destination in effect in Seed Dash.

## Scope

The default local host serves one in-memory room. The optional `rooms` command serves independent private rooms. Each Seed Dash client sees the entire field. Private games supply a per-slot view for clients and bots. Neither built-in host enables [public matchmaking](matchmaking.md). A custom host can use the optional SDK. For [local live capture](capture.md), start the host with `SIMWREN_CAPTURE=1 npm start`. Close a client to save the completed roster. Use the same replay and inspection commands with that private trace.

## Further reading

- The [agent guide](agent-guide.md) covers rules, bots, player views and verification.
- The [Beacon Link pilot](https://github.com/danjdewhurst/simwren/blob/main/docs/pilot/README.md) includes the brief, implementation and independent checks. The [paired benchmark](https://github.com/danjdewhurst/simwren/blob/main/docs/benchmark/README.md) compares Simwren with plain TypeScript.
- The [test strategy](https://github.com/danjdewhurst/simwren/blob/main/docs/testing.md) covers automated checks and browser verification.
- [Prediction and smoothing](prediction.md) reports response and position error under network delay.
- [Reference projects](https://github.com/danjdewhurst/simwren/blob/main/docs/references.md) lists upstream designs, exact revisions and licences.
