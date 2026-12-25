# Lantern Yard

Walk around a shared 3D pier, jump onto crates, push them across the tiles and throw balls to another player. There is no score or timer.

![Coral and Jade on the pier beneath the lanterns](../../docs/assets/lantern-yard.png)

## Play

From a fresh Simwren checkout, use Node.js 24 or 26 and run `npm ci`, then `npm run start:yard`. Open the root page on port 3181 in a WebGL 2 browser. Play solo or open a second tab. Each join or departure resets the yard. The second courier stays on the pier in solo play.

For a private match with an invite link, run `npm run build`, then `npm run --silent simwren -- rooms --game lantern-yard`. A reload or a lost connection then keeps the match. A [private room](../../docs/rooms.md#play-locally) needs both players, so it has no solo play.

| Control | Effect |
| --- | --- |
| WASD, arrows, direction buttons or a gamepad’s left stick | Walk and push. Hold two directions to move diagonally. |
| Space, Jump or the bottom face button | Jump from the ground or a crate. Hold to jump again on landing. |
| F, Throw or the left face button | Launch a ball in the last movement direction. Hold to throw every 400 ms. |
| Overhead / Side view | Switch the local camera without moving either player. |

The gold pointer marks your courier. Try walking straight ahead with W to push a crate. Start a fresh yard and jump as you walk forward to land on top. The invisible perimeter stops players and balls. After eight throws the next ball replaces the oldest one.

## Reproduce a match

From the checkout root, choose a new file for each recording.

<!-- guide: checkout -->
```sh
npm run --silent simwren -- playtest --game lantern-yard --record match.json --json
npm run --silent simwren -- replay match.json --json
npm run --silent simwren -- inspect match.json --tick 22 --json
```

The bots run for 60 ticks. The CLI checks each state, including contacts, velocity and rotation. Keep traces private. Each tick stores a base64 physics snapshot, so longer captures can reach the CLI's 16 MiB file limit quickly. The browser test records a live match in memory. Ordinary sessions do not save a trace.

## Design and limits

- [Rules](game.ts) run only on the server. Each 40 ms tick restores a fresh Rapier world, applies both validated commands and saves the resulting world. This preserves solver state without a mutable singleton. Null input stops horizontal motion. Rapier handles gravity, collisions and rebounds.
- [Three.js](scene.ts) draws the couriers, crates, lanterns and water. A player view contains transforms, facing directions, a tick number and the last press ID of its own seat. A reloaded page continues after that ID. The browser smooths motion between authoritative updates. It never sends positions or runs a second physics simulation.
- [The host](serve.ts) serves an explicit file list and the Three.js MIT notice. The checkout pins Three.js and deterministic Rapier (Apache-2.0) as development dependencies. They add no runtime dependencies to the npm SDK. The example needs the checkout, not just the published package.
- Replay uses the pinned solver and a fresh initial world. Treat solver upgrades as replay compatibility changes. The sandbox has no saves, no prediction and no deployment integration.

Select **Replay** to watch up to 30 seconds of your view. Drag the timeline to pause or choose **½×** for slow motion. **Live** returns to the current yard. Your partner can still move while you watch. See [instant replay](../../docs/sdk-ui.md#instant-replay).
