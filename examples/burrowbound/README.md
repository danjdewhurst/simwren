# Burrowbound

Fox and Hare have ten minutes to escape five dungeon floors with one lantern.

Run `npm ci` in a fresh Simwren checkout, then `npm run start:burrowbound`. Open the game on port 3180 in two tabs. The first tab controls Fox. The second controls Hare and starts the clock. Switch tabs to try both roles on one machine. Only the active tab receives keyboard events.

![The first floor with Fox and Hare beside the shared lantern](../../docs/assets/burrowbound.png)

## How to escape

- Move with WASD, the arrow keys or the touch buttons. The arrow above a character marks your slot. A press requests one tile. The server uses the last command per player in each 150 ms tick. The lantern limits your total horizontal and vertical separation to six tiles. It releases while a player is down so the survivor can take a detour.
- Step on chests for gold. Red spikes cost one heart on entry. Bats block movement and bite on contact. They also bite every eighth tick if you stay beside them.
- Press Space or tap Act to clear adjacent bats, break a gold crack or revive a partner with two hearts. Stand on the same tile or one step away.
- Stand on the two blue diamonds at the same time. The gate stays open. Both players must reach the arch or a tile directly beside it. A new floor restores full health.
- If both players fall or night arrives, the expedition ends. After a win or loss, either player can choose New expedition for the next seed. Each five gold adds a permanent heart for this room, up to three extra. The first upgrade extends revival to two steps.
- Sound starts off. The field guide leaves the clock active. A disconnect or reload resets the entire room, including upgrades. This example uses one local host and no disk saves.

## How it works

[The rules](game.ts) use Simwren's public Game contract. The host starts with seed 1. Each floor varies the side paths, secret chamber, treasure and threats around two traversable lanes. [The bots](bot.ts) take those lanes. [The project](match.ts) sets `start`, so a [sweep](../../docs/sdk-projects.md#sweep-many-seeds) can check many dungeons. [The client](client.ts) renders each authoritative snapshot with [pixel sprites](art.ts) and plays synthesized tones. No external art, audio files or new packages are required.

Run `node --test test/burrowbound.test.ts test/expedition.test.ts` for the rules and full expeditions on many seeds with per-tick replay. For the two-client check, run `npm run build` and `node test/burrowbound-browser.ts` with Playwright Chromium installed or set `CHROME_PATH` to a Chrome executable. This checks keyboard and touch play through escape and restart.
