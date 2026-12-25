# Echo Valley

Guide a fox through two valleys and rescue a yellow bird in each one. Play alone or with a friend. Either fox can open the gate or reach the bird for the team.

![A fox on the rescue trail in Echo Valley](../../docs/assets/echo-valley.png)

## Play

From a fresh checkout, use Node.js 24 or 26, run `npm ci`, then run `npm run start:valley`. Open the root page on port 3183 in a WebGL 2 browser. Open a second tab for another player. A join or departure restarts the game in Pine Hollow.

For a private match with an invite link, run `npm run build`, then `npm run --silent simwren -- rooms --game echo-valley`. A reload or a lost connection then keeps the match. A [private room](../../docs/rooms.md#play-locally) needs both players, so it has no solo play.

| Action | Keyboard and mouse | Touch | Gamepad |
| --- | --- | --- | --- |
| Walk relative to the camera | WASD or arrow keys | Direction buttons | Left stick |
| Sprint | Hold Shift and a direction | Hold Run and a direction | Hold the right face button and push the left stick |
| Orbit | Drag the scene, or hold Q or E to turn | Drag the scene | Right stick |
| Zoom | Scroll the wheel | Pinch, or tap + or − | |

Sound starts off. Select **Sound off** to hear the forest, footsteps and a two-note bird call. The button shows **Sound on** while audio is active. Select it again to mute. Each player controls their own audio. If Web Audio fails, select **Retry sound** or follow the text hints and look for the bird.

## Rescue route

1. In **Pine Hollow**, stand behind the crate and walk straight toward the gold plate. The crate slides along a track. Keep the path ahead clear.
2. When the gate opens, go through it and wait for the gold lift to descend. Step onto it and ride it to the top. Cross the ledge while the lift is level with it.
3. Look to the left of the trail. The bird moves back and forth. Turn the camera until its call sounds centred, then walk toward the bird. If the call gets quieter, turn around. Approach within 1.25 metres to take both foxes to **Cedar Ridge**.
4. In Cedar Ridge, look for the crate on the right and the gate on the left. Ride the lift again. Find the second bird to the right of the trail. After the rescue, a six-second countdown precedes a fresh game.

The directions assume the initial camera angle. You can finish both levels without sound.

## How it works

The [rules](game.ts) run every 50 ms. They validate the direction and sprint flag, move the lift and riders, resolve both pushes together and test the plate. An open gate leaves the collision list. The rules then move the foxes and test the distance to the bird. Only the server changes the level.

The [client](client.ts) uses [the SDK predictor](../../docs/prediction.md) with [`blend`](display.ts) to smooth the foxes, crate, lift, bird and camera between snapshots. The world appears about one tick late, plus the usual network jitter. The camera angle still follows a drag at once. The client does not predict your own fox, because it would float above or sink into a delayed lift. A new valley, a new round or a jump of more than two metres snaps into place. Reduced motion turns the smoothing off. Reload the tab after you change that setting.

The [scene](scene.ts) builds its mesh from the same triangles that the rules use for slopes. The trees and rocks share their positions with the collision boxes. The fox model and [controls](../trail-controls.ts) also serve [Wildwood](../wildwood/README.md). The [sound module](sound.ts) synthesises wind, footsteps and the bird call in the browser. The listener follows the local fox and faces the camera’s view direction.

See the [SDK reference](../../docs/sdk-3d.md#terrain-and-scene-entry) for standalone imports and the [test guide](../../docs/testing.md#echo-valley) for replay and browser checks.
