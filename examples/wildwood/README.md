# Wildwood

Collect five gems along a forest trail. Follow the ramp, cross the bridge and jump from the last stair to the far island. Play alone or share the hunt with a friend.

![A fox on the trail toward the bridge](../../docs/assets/wildwood.png)

## Play

From a fresh Simwren checkout, use Node.js 24 or 26 and run `npm ci`, then `npm run start:wildwood`. Open the root page on port 3182 in a WebGL 2 browser. Open a second tab for another player. Each join or departure starts a new round.

For a private match with an invite link, run `npm run build`, then `npm run --silent simwren -- rooms --game wildwood`. A reload or a lost connection then keeps the match. A [private room](../../docs/rooms.md#play-locally) needs both players, so it has no solo play.

| Action | Keyboard and mouse | Touch | Gamepad |
| --- | --- | --- | --- |
| Walk relative to the camera | WASD or arrow keys | Direction buttons | Left stick |
| Sprint | Hold Shift while you move | Hold Run and a direction | Hold the right face button |
| Jump | Press Space | Tap Jump | Press the bottom face button |
| Orbit the camera | Drag the scene, or hold Q or E to turn | Drag the scene | Right stick |
| Zoom | Scroll the wheel | Pinch, or use + or − | |

Select **Follow** to cycle through **Fixed**, **Orbit** and **Follow**. Look and zoom controls work in Follow. Movement stays relative to your view. **Tour** shows the trail for nine seconds. **Skip** or Escape returns early. Release and press movement controls again after the tour. Your partner can still play. A reload interrupts your tour and starts in Follow. The other tab keeps its local camera across the round reset.

Keep the initial camera angle and hold W to follow the gems. On the fourth stair, press Space while you continue forward. Release the jump control before the next jump. If you fall, only your fox returns to the start. You keep the gems. When either fox finds the fifth gem, the team wins. A new round starts five seconds later.

## How the example works

- [The client](client.ts) converts camera-relative movement to a world direction in integer hundredths. It sends only that direction and a sprint flag and a jump press ID.
- [The rules](game.ts) validate each command and run `simwren/character` on the server every 40 ms. A missing command stops horizontal motion. The server remembers the last jump ID across missed commands and respawns. A new press has a new ID. On each new connection the [press counter](../press-counter.ts) continues after that ID, so a reload in a private room loses no jump. Terrain and tree trunks block the foxes. The foxes can pass through one another. Each gem counts once, even if both players reach it together.
- [The scene](scene.ts) uses `simwren/model3d` to load one fox per player and blend idle, walk, run and jump clips. [`simwren/camera3d`](../../docs/sdk-3d.md#local-camera-direction) directs each view. Its `simwren/follow3d` control pulls the local camera closer when scenery blocks the view. Camera angles and animation clocks stay out of the game state.
- [The host](serve.ts) serves the model, Three.js modules and licence from an explicit list. The checkout pins Three.js and its TypeScript declarations to 0.187.0. See the [SDK reference](../../docs/sdk-3d.md#optional-3d-modules) for standalone imports, movement limits and camera settings.

The ordinary command uses one local room. The npm package contains the SDK modules. Use a checkout for the game, model and browser check.

## Rebuild the fox

Run `node examples/wildwood/make-fox.mjs` from the checkout root after `npm ci`. The [generator](make-fox.mjs) builds the mesh, skeleton and four clips and overwrites [fox.glb](fox.glb). Restart the example to serve the new file.

Run `node --test test/model3d.test.ts` to check the animated vertices. Run `npm run test:wildwood` for the [two-client browser check](../../docs/testing.md#wildwood).

## Latency

[The display](prediction.ts) uses two instances of [the SDK predictor](../../docs/prediction.md). The local instance replays commands from the last confirmed pose with the same movement rules as the server. It uses the command sequence and server acknowledgement to discard handled inputs. It subtracts half a tick from the display lead so a held walk spans the whole update interval. It stops at six ticks (240 ms) beyond the latest snapshot. Commands still leave once per snapshot, so a network stall can delay a new press.

The other fox follows a short buffer of confirmed poses. It can appear a few ticks behind. Distances over two metres snap at the next pose to avoid a flight across the map on respawn. The server alone awards gems and wins. A win, restart, roster change or disconnect clears prediction history.

Run `npm run --silent latency:wildwood` for JSON. The [benchmark](latency.ts) simulates 20 short walks on flat ground at 60 display frames per second. Each direction has the listed delay. The jitter profile uses repeatable delays and preserves packet order. Response measures the time from a press to the first visible movement. A position change at snapshot receipt counts as a jump. For the baseline this includes ordinary movement. For prediction it measures the immediate correction before the next input.

| One-way delay | 95th percentile response, baseline → prediction | Position jumps | Largest jump |
| --- | --- | --- | --- |
| 5 ms | 92 → 42 ms | 160 → 0 | 0.16 → 0 m |
| 85 ms | 242 → 42 ms | 160 → 8 | 0.16 → 0.16 m |
| 85 ± 35 ms | 299 → 60 ms | 108 → 72 | 0.16 → 0.1783 m |

Each profile ended at the server position. Jitter produced fewer jumps but a larger worst correction. The simulation excludes GPU time and packet loss.
