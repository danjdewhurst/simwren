# Foggy Pane

Three to eight friends take turns to draw a word on a fogged-up window. The others type guesses.

Run `npm ci` in a fresh Simwren checkout, then `npm run start:foggy-pane`. Open the page on port 3187 and choose **Create room**. Open **Room** at the top right to copy the invite, then join in two more tabs. `npm run --silent simwren -- rooms --game foggy-pane` serves the same game after a build.

## How to play

- Three players must be here. Any of them can press **Start**. Each player who is here then draws one word.
- Draw with a finger, a pen or a mouse. **Hand** (B) wipes a wide line, **Undo** (Z) removes the last line and **Breathe** (C) fogs the whole pane again. A pane holds 3000 points in 500 strokes, and a full one takes no more ink.
- A turn takes 60 seconds. It ends early when everyone has found the word. It waits ten seconds for a guesser who loses the connection. A correct guess gives 100 points at the start and 50 at the end. The drawer gets 25 points for each player who finds the word.
- Case, spaces, accents, an article and a plural do not matter. A guess with one wrong letter, or with the word inside it, shows only as **very close**. The others cannot read it.
- Friends can join at any time in the first hour of a room. They guess at once and draw in the next round.
- If the drawer is away for ten seconds, the turn ends without points. A lost player keeps the seat, the points and the turn to draw for 60 seconds.
- To leave, choose **Leave room** in **Room**. The next player can have your seat at once. Only the first player can choose **End match**, which closes the room for everyone, or remove a player in **Players**.

A player with only a keyboard can start and guess. Drawing needs a pointer.

## How it works

[The rules](game.ts) import [the word list](words.ts), so the host serves neither file. [The page](client.ts) imports only types from the rules. Both sides share [the ink](ink.ts). `view` gives the word to the drawer, and to everyone after the turn. A correct or close guess enters the log without its text. The number of letters is public.

The draws of `simwren/random` are predictable, so [the host](serve.ts) shuffles the words for each room with `node:crypto`. Each pass through the list has a new order, which the rules compute from a secret in the state of the room. Bots and tests use a seed.

The host sends [partial snapshots](../../docs/rooms.md#partial-entity-snapshots). Each stroke and each guess is an entity. A stroke has at most 64 points, and a longer line continues in a new stroke. A change therefore sends one or two strokes and not the whole drawing. A point is four characters, two for each number from 0 to 4095.

The room takes one command per player and tick, and it drops waiting commands when a player comes or goes. [The outbox](outbox.ts) sends one command at a time. Each command has the turn and the count of commands that the room applied before it. If the count in the view does not grow, the outbox sends the command again. The room refuses a second copy. The page shows waiting ink at once with the same function that the rules use. A reload loses only the ink that is still on its way.

[The pen](pen.ts) follows one pointer and ignores a second finger. It stores each place as a part of the pane, so a new window size does not move a line. [The window](art.ts) is canvas code only. Reduced motion turns off the fade between two drawings.

[The project](match.ts) seats eight [bots](bot.ts) for a playtest, a [sweep](../../docs/sdk-projects.md#sweep-many-seeds) and [fuzz](../../docs/sdk-projects.md#fuzz-the-rules).

Run `node --test test/foggy-pane.test.ts` for the rules, privacy, lost commands and bots, and `test/foggy-pane-fuzz.test.ts` for fuzz. Run `npm run test:foggy-pane` with Playwright Chromium or `CHROME_PATH` for four browser pages with touch, mouse, pen and keyboard.
