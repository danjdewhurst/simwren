# Lantern Leap

A fox and a bear run and jump along a dark coast. Light the great lantern at the end of each of the three levels, alone or with a friend.

![A fox and a bear beside a lit lantern on a cliff, with thorns and a thornback ahead](../../docs/assets/lantern-leap.png)

Run `npm ci` in a fresh Simwren checkout, then `npm run start:lantern-leap`. Open port 3188 in one or two tabs. A second tab starts the match again for two players. To invite a friend, build the checkout and run `npm run --silent simwren -- rooms --game lantern-leap` for [private rooms](../../docs/rooms.md#play-locally). A private room needs both players.

## How to play

| Action | Keys | Touch | Gamepad |
| --- | --- | --- | --- |
| Run | A D or ← → | Arrows at the left | Left stick |
| Jump | Space, W, ↑ or Z | Round button at the right | Bottom button |

- Hold the jump to jump higher. Tap it for a low hop.
- A small lantern lights when you pass it. After a fall or a hit you go back to the last lit lantern. Your partner plays on.
- Lanterns and sparks count for both players. The two runners pass through each other.
- Jump up through a plank and stand on it. A mushroom bounces you about six tiles high.
- Do not touch the thorns or the thornbacks. A thornback never walks past a lantern.
- The great lantern lights when both players reach it. Alone, you light it yourself. After the first player arrives, the other one has 25 seconds. Then the level ends, so an idle player cannot stop the game.
- A result stays still until the next level. Jump to go on.
- **Replay** shows the last seconds again while the match continues.

![The first level on a phone with the touch buttons. A sign at the edge points to the partner](../../docs/assets/lantern-leap-phone.png)

The first level introduces one thing at a time: a run, a step, a long jump, a gap, a lantern, thorns, planks and a thornback. The bar at the top shows the lanterns and both runners. Reduced motion turns off the particles and the soft camera and keeps the picture still.

## How it works

[The motion](motion.ts) moves one runner with `stepBodies` from [`simwren/physics`](../../docs/physics.md). It adds the parts that a jump needs. You can still jump for two ticks after an edge, and a press counts for three ticks before a landing. A release cuts the rise. The gravity is lower at the top of a held jump and higher in the fall. All values are multiples of 1/1024.

A command holds the direction, the jump button and the number of presses. The browser sends it only when it changes, and the state keeps the last one. A tap that starts and ends within one tick leaves only its last command, but the new number of presses still starts a jump. The prediction and the room treat it the same way, so the game needs no [input batch](../../docs/rooms.md#ordered-input-batches).

[The levels](levels.ts) are text maps for [`parseLevels`](../../docs/sdk-rules.md). The module joins equal tiles into boxes. A thornback walks at a fixed pace, so the clock of the level gives its place and the state does not store it.

[The display](prediction.ts) predicts your own runner and the thornbacks, and draws your partner between two snapshots. Each thornback then stands on your screen where the room checks it against you. Falls, sparks, lanterns and levels come only from the room. The page sends its first command with a snapshot, and a stop at once when it loses the focus. So a hidden tab takes part and never holds a key. See [prediction](../../docs/prediction.md). [The scene](scene.ts) and [the art](art.ts) use a 2D canvas and no asset files. The ground is painted once for every 16 columns.

[The project](match.ts) seats two [bots](bot.ts). They try some jumps with the same motion function and look ahead to the landing.

## Measured values

One tile is 16 units. One tick is 50 ms.

| Value | Result |
| --- | --- |
| Full speed | 110 units/s, after 0.2 s |
| Full jump | 50 units high, 93 units long, top after 0.4 s, 0.85 s in the air |
| Tap | 17 units high, 49 units long, 0.45 s in the air |
| Mushroom | 99 units high |
| All levels, one bot alone | 51.7 s without a fall |
| All levels, two bots | 54.3 s without a fall |
| 95% of the corrections, 40 ms each way | 0.1 units |
| Same, 80 ms with 40 ms of jitter | 3.1 units |

`node --test test/lantern-leap-bots.test.ts` prints these values. `test/lantern-leap.test.ts` checks that every spark can be reached. `npm run test:lantern-leap` needs Playwright Chromium or `CHROME_PATH`. It plays the last part of a level with real keys and emulated touch. No physical phone or gamepad was tested.
