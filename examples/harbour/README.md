# Harbour Run

Two small boats race for lit buoys in a harbour. The first captain with three buoys wins.

![The start of a race, with the first lit buoy between the rocks](../../docs/assets/harbour-run.png)

Run `npm ci` in a fresh Simwren checkout, then `npm run start:harbour`. Open port 3186 in one or two WebGL 2 tabs. One player can race against the clock. To invite a friend, build the checkout and run `npm run --silent simwren -- rooms --game harbour-run` for [private rooms](../../docs/rooms.md#play-locally). A private room needs both players. If your rival gives a name on the start screen, the race shows it.

## How to play

| Action | Keys | Touch | Gamepad |
| --- | --- | --- | --- |
| Go | W or ↑ | **Go** | Left stick up |
| Steer | A D or ← → | ◀ ▶ | Left stick |
| Look | Drag, Q or E | Drag | Right stick |
| Zoom | Wheel | Pinch | None |

- Sail through the ring of the lit buoy. A yellow beam marks it. An arrow shows the direction and the distance, also when the buoy is behind you. The closer boat takes a buoy that both reach.
- There is no brake. Release **Go** before a tight turn, because a slow boat turns in less space. A boat at rest cannot turn.
- Rocks, the quay, the boom and the other boat throw you back. Hold a direction while the boat moves back, and the bow turns to that side. A shallow contact only slides along.
- A bump from behind pushes the other boat ahead, so hit it from the side.
- The next race starts five seconds after a win. The boats change sides and the buoys light in another order.
- **Replay** shows the last seconds again while the race continues.

![A race on a phone with the touch buttons](../../docs/assets/harbour-run-phone.png)

The camera turns behind the boat by itself. After you look around, it waits two seconds first. Reduced motion turns off the wake, the tilt of the boats and the jolt of a bump. It also stops the water and keeps the waves low.

## How it works

[The rules](game.ts) use the boat from [`simwren/vehicles`](../../docs/vehicles.md). Each boat holds one `VehicleState`, and the captain already sits in it at the start. The controller has no obstacles, so each tick of 50 ms moves both boats three steps and then resolves the rocks, the harbour edge and the other boat. A contact puts the boat back at its last free position and turns 40% of its speed around, at least 1.2 m/s. The height of the waves depends only on the position, so a replay needs no clock.

The rules hold the last command for up to 250 ms. A late packet then does not stop the engine, and the prediction in the browser stays right.

[The display](prediction.ts) moves your own boat with the same function as the rules and draws the rival between two snapshots. See [prediction](../../docs/prediction.md). A correction fades, so the boat does not jump. [The scene](scene.ts) and [the town](town.ts) use only simple Three.js shapes and no asset files. [The project](match.ts) seats two [bots](bot.ts) for a playtest and [fuzz](../../docs/sdk-projects.md#fuzz-the-rules).

## Measured values

| Value | Result |
| --- | --- |
| 90% of the top speed of 10.7 m/s | 3.1 s |
| Turn radius at full throttle | 10.7 m |
| Turn radius at 45% throttle | 5.0 m |
| Harbour | 100 × 56 m |
| Three buoys, one bot alone | 19.7 s |
| Head-on contact at 10.1 m/s | Back at 4.1 m/s, free after about 1.5 s |
| Largest correction at 100 ms each way | 0.5 m, faded without a jump |
| Same, with 35 ms of jitter | 1.1 m, faded without a jump |
| Largest correction at 200 ms each way | 0.9 m, faded without a jump |

`node --test test/harbour.test.ts` prints these values and checks the rules, contacts, replay, bots and fuzz. It simulates the delay. `npm run test:harbour` needs Playwright Chromium or `CHROME_PATH`. It sails full races with keys and emulated touch in software WebGL. No physical phone, gamepad or GPU was tested.
