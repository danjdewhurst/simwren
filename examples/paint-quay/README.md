# Paint the Quay

Up to eight friends paint a stone quay. The painter with the most tiles after 60 seconds wins.

Run `npm ci` in a fresh Simwren checkout, then `npm run start:paint-quay`. Open the page on port 3185 and choose **Create room**. Open **Room** at the top right to copy the invite, then join in another tab. `npm run --silent simwren -- rooms --game paint-quay` serves the same game after a build.

To play with bots, open **Room** and **Players** and choose **Add a bot**. Each [bot](bot.ts) takes a free seat and leaves with you.

## How to play

- Walk to paint each tile that you enter. You can paint over your rivals. Hold an arrow key, a WASD key, an arrow button or the left stick of a gamepad. With two keys down, the newer one wins. If both go down within one tick (100 ms), the painter turns off the line of the last single key.
- Walk over a paint pot to splash nine tiles at once. Three pots are always on the quay.
- Two painters cannot stand on one tile. If both enter it in the same tick, the lower number gets it. Two painters who meet can swap places.
- Give your name on the start screen, and your rivals see it in the scores and the result. Without a name they see your colour. On an upright phone, the scores show the names of up to four painters. With more, the result still shows them.
- The result shows for eight seconds. Then the next round starts by itself.
- Friends can join at any time in the first hour of a room. While you are alone before a round, the clock waits and you can practise. The second painter starts the round on a clean quay. After that the clock runs until the round ends, even if your rivals drop.
- If you lose the connection, your seat and your paint stay for 60 seconds. After that, a new player can take the seat, and the old paint goes. During a result, the result stays as it is and the new player waits for the next round.
- To leave, choose **Leave room** in **Room**. The next player can have your seat at once. Only the first painter can choose **End match**, which closes the room for everyone, or remove a painter in **Players**.

## How it works

[The rules](game.ts) keep the grid as one string of 280 characters, so a snapshot with eight painters needs about 0.9 KB during a round and 1.2 KB during a result. Scores are not stored during a round, because the grid already holds them. The result is stored when the round ends, so seat changes cannot change it. A null command means that a painter is idle, so the rules cannot see from it who left. The `roster` function handles a new, lost and returning player between two ticks. See [open rosters](../../docs/rooms.md#open-co-op-roster). `view` removes the random position from each snapshot, so a client cannot read it. This does not make the pots a secret. The draws of [`simwren/random`](../../docs/sdk-rules.md#repeatable-randomness) are predictable, so a modified client can compute the position from a few pots and predict the next ones. If your game must hide its draws, use `node:crypto` on the host, as [Foggy Pane](../foggy-pane/README.md#how-it-works) does.

[The client](client.ts) uses [`createPredictor`](../../docs/prediction.md) to show your own step before the room confirms it. [The scene](art.ts) is canvas code only. It glides the painters between tiles and throws drops of fresh paint. Reduced motion turns both off and draws only when the picture changes. Each colour also has a pattern and a number. [The steering](steer.ts) turns a direction from `bindMovement` into one of four moves.

[The host](serve.ts) uses only private rooms. An open roster has no saves, recovery or capture, so a live match leaves no trace. [The project](match.ts) seats eight [bots](bot.ts) for a playtest, a [sweep](../../docs/sdk-projects.md#sweep-many-seeds) and [fuzz](../../docs/sdk-projects.md#fuzz-the-rules).

Run `node --test test/paint-quay.test.ts` for the rules, seat changes, bots and fuzz. Run `npm run test:paint-quay` with Playwright Chromium or `CHROME_PATH` for four browser pages with keyboard, touch and a simulated gamepad.
