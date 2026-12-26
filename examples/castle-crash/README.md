# Castle Crash

Run `npm run start:castle` from the repository root after `npm ci`. Open the root page on port 3830 in a WebGL 2 browser.

Crimson fires first in the first round. Then the players take turns to start. Open a second tab before the first shot for a human opponent. Otherwise the first shot connects a bot to the second seat. A change of players resets the match.

For a private match with an invite link, run `npm run build`, then `npm run --silent simwren -- rooms --game castle-crash`. A reload or a lost connection then keeps the match. If your rival gives a name on the start screen, the game shows it. To play alone there, choose [**Play with a bot**](../../docs/rooms.md#play-with-a-bot) on the waiting screen.

Knock the other crown into the sea. Select a projectile, adjust aim and power, then press Fire or Space. Top view shows the depth of the shot. Positive aim moves the shot toward the foreground in side view. The dots show the centre path before collision. The camera follows each shot. If your system asks for reduced motion, the camera stays still and shows both castles.

Both players get the same number of shots. If the starter sinks the rival crown, the rival still has one last shot. If both crowns then lie in the sea, the round is a draw. No first shot at power 80 or less sinks a crown. A stronger shot can hit the crown itself.

- Boulder transfers momentum to individual stones.
- Bomb pushes nearby bodies away at detonation.
- Cluster launches three stones with different lateral speeds.
- Wrecker links two weights with a rope joint.

Replay shows the last shot at reduced speed until the next shot starts. Either player can request a rematch after a win or draw.

The server runs deterministic Rapier physics in two 20 ms steps per tick. It stores a private world snapshot and sends poses to each browser. The [packet](shared.ts) rounds each pose to a thousandth and leaves out the stone sizes, which both sides know. The stored state stays exact, so replays do not change. The [snapshot cadence](../../docs/rooms.md#snapshot-cadence) sends every tick of a shot and each result at once. Between shots it sends five updates a second. A shot needs about 0.5 Mbit/s for each connection. Solo play has two connections, one for the bot. The roofs, banners, trees and catapults are decorative. The bot uses the same socket commands as a human and starts with a weak bomb. After each miss it moves its aim and power toward your crown.

Run `node --test test/castle-crash.test.ts` for input, turn, collision, rematch, replay and network traffic checks, and `test/castle-crash-shots.test.ts` for the balance.

After `npm run build`, run `node test/castle-browser.ts` with Playwright Chromium available to check solo play, replay, rematches and two tabs.
