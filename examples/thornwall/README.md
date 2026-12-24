# Thornwall

Two gardeners plant thorns to protect a nest from six waves of beetles.

Run `npm ci` in a fresh Simwren checkout, then `npm run start:thornwall`. Open the game on port 3182 in two tabs. The first tab plants orange discs. The second plants blue squares. One tab alone gives solo practice, and a second player resets the garden.

For a private match with an invite link, run `npm run build`, then `npm run --silent simwren -- rooms --game thornwall`. A reload or a lost connection then keeps the match. A [private room](../../docs/rooms.md#play-locally) needs both players, so it has no solo practice.

![A garden in wave four with thorns from both players and beetles on the dotted walk](../../docs/assets/thornwall.png)

## How to play

- Tap an empty tile to plant a thorn for 10 coins. Tap your own thorn to dig it up for 6 coins. With a keyboard, focus the garden, move the marker with the arrow keys and press Enter.
- The dotted line shows the shortest way from each gate to the nest. Plant thorns to make it longer. You cannot close the last way or trap a beetle.
- A thorn shoots the beetle nearest the nest within two and a half tiles, then reloads for half a second. Both players share each bounty.
- Red scouts are quick. Purple shells are slow, take more hits and appear from wave two. Each beetle that reaches the nest takes one of ten eggs.
- **Send the wave now** ends the rest between waves. The line above the garden shows the seconds left, or the beetles left during a wave. **Play again** starts a new round with different beetles.

## How it works

[The rules](game.ts) store a position from [`simwren/random`](../../docs/sdk-rules.md#repeatable-randomness) in the state, so replay repeats each gate and beetle. They call [`distanceFields`](../../docs/sdk-api.md#tile-routes) to move beetles and to refuse a tile that closes the last way. Two builds in the same tick are checked in slot order against the result of the first. All clients see the random position, so a modified client could predict the next beetle.

[The client](client.ts) uses `createPredictor` with [`blend`](art.ts) to smooth the walk between snapshots. Reduced motion turns the smoothing off. On a narrow phone each tile is about 24 pixels wide. On a phone on its side the garden fits the height of the screen, and the values and one button sit beside it. **Send the wave now** and **Play again** share that place, because only one works at a time.

[The project](match.ts) sets an `invariant` for [`fuzz`](../../docs/sdk-projects.md#fuzz-the-rules). An early version let the egg count fall below zero when several beetles arrived together. The bots always won, so the playtest passed. Fuzz found the defect after it let players go idle. The bots only build, so `commands` also lists **ready**, **restart** and a sale of each thorn. `start` gives each seed its own gates and beetles, so a [sweep](../../docs/sdk-projects.md#sweep-many-seeds) can check many rounds.

Run `node --test test/thornwall.test.ts` for the rules, bots and fuzz. Run `npm run test:thornwall` with Playwright Chromium or `CHROME_PATH` for a full round in two browser tabs with mouse, touch and keyboard.
