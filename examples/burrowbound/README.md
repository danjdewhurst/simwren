# Burrowbound

Fox and Hare have ten minutes to escape five dungeon floors with one lantern.

Run `npm ci` in a fresh Simwren checkout, then `npm run start:burrowbound`. Open the game on port 3180 in two tabs. The first tab controls Fox. The second controls Hare and starts the clock. Switch tabs to try both roles on one machine. Only the active tab receives keyboard events.

For a private match with an invite link, run `npm run build`, then `npm run --silent simwren -- rooms --game burrowbound`. A reload or a lost connection then keeps the match. A [private room](../../docs/rooms.md#play-locally) needs both players.

![The first floor with Fox and Hare beside the shared lantern](../../docs/assets/burrowbound.png)

## How to escape

- Move with WASD, the arrow keys or the touch buttons. The arrow above a character marks your slot. A quick press moves one tile. Hold it to keep walking, one tile per 150 ms tick. With two directions down, the latest one wins and the other resumes on release. Presses wait their turn, because the server uses one command per player in each tick. The lantern limits your total horizontal and vertical separation to six tiles. It releases while a player is down so the survivor can take a detour.
- Step on chests for gold. Red spikes cost one heart on entry. Bats block movement and bite on contact. They also bite every eighth tick if you stay beside them. A held walk waits beside a bat, so only a new press runs into it.
- Press Space or tap Act to clear adjacent bats, break a gold crack or revive a partner with two hearts. Stand on the same tile or one step away. While you are down, your movement and Act buttons are off until your friend revives you.
- Stand on the two blue diamonds at the same time. The gate stays open. Both players must reach the arch or a tile directly beside it. A new floor restores full health.
- If both players fall or night arrives, the expedition ends. After a win or loss, either player can choose New expedition for the next seed. Each five gold adds a permanent heart for this room, up to three extra. The first upgrade extends revival to two steps.
- Sound starts off. The field guide leaves the clock active. A disconnect or reload resets the entire room, including upgrades, unless you play in a private room. This example uses one local host and no disk saves.
- The walk ends when the page loses focus, the field guide opens, a new floor or expedition starts, you fall or a player disconnects. Press again to go on. After your own disconnect, the game controls turn off until you reload.

## How it works

[The rules](game.ts) use Simwren's public Game contract. The host starts with seed 1. Each floor varies the side paths, secret chamber, treasure and threats around two traversable lanes. [The bots](bot.ts) take those lanes. [The project](match.ts) sets `start`, so a [sweep](../../docs/sdk-projects.md#sweep-many-seeds) can check many dungeons. [The client](client.ts) draws the latest snapshot with [pixel sprites](art.ts) and plays synthesized tones. Fox and Hare [glide](../glide.ts) to each new tile in one tick. With reduced motion they step from tile to tile. The hearts, the goal and the rules always use the latest snapshot. The glide and the [walk input](../walk.ts) also serve Burrow Run. No external art, audio files or new packages are required.

Run `node --test test/burrowbound.test.ts test/expedition.test.ts test/glide.test.ts` for the rules, the glide and full expeditions on many seeds, two of them with per-tick replay. For the two-client check, run `npm run build` and `node test/burrowbound-browser.ts` with Playwright Chromium installed or set `CHROME_PATH` to a Chrome executable. This checks held walking, positions between tiles, a draw failure, each way a walk ends, a fall and a revival, the controls after a disconnect, the sound button, and keyboard and touch play through escape and restart.
