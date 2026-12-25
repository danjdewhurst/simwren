# Tide Call

Two players share a deck of cards numbered 1 to 15. Each player gets five different cards. Five cards stay out of play. The match lasts five rounds, even if someone wins the first three.

Choose one card in secret each round. The higher card wins on the flood (rounds 1, 3 and 5). The lower card wins on the ebb (rounds 2 and 4). Save a good card for later or spend it now. The server reveals both cards together, removes them from the hands and awards one point. There are no ties because each card appears once. The player with more points after round five wins.

## Play in two tabs

Use Node.js 24 or 26. Run these commands from the repository root.

<!-- guide: checkout -->
```sh
npm ci
npm run start:tide-call
```

The host listens on the loopback interface on port 3178. Set `PORT` to change it. Open the root page in two tabs. Seed Dash still uses `npm start` and defaults to port 3177.

To play alone, choose **Play with a bot** in the first tab. The [bot](bot.ts) runs in that tab, takes the second seat and sees only its own hand. It accepts a rematch but never asks for one.

Click or tap a card, or use Tab and Enter. You can send one choice per round. The highlighted card is yours. The table shows the last reveal until the next one. After the match, choose **Play again** in both tabs. The screen shows who waits. The next match starts when both players agree. To start again without the other player, choose **New match** in one tab. This reloads that player and resets the room. If the room still reports that both seats are full, use **Rejoin** when a seat is free.

The original WebP illustrations use a maritime poster style. The scene and six card motifs came from OpenAI image generation. The motifs repeat. Only the numbers determine a round.

## WebSocket host

For [private matches](../../docs/rooms.md), run `npm run build` and then `npm run --silent simwren -- rooms --game tide-call`. A disconnect pauses the match and reserves the seat. A reload in the same tab restores the deal, scores and locked choices. After round five, both players can choose **Play again** to start another match in the same room with the same seats. A request survives a reload or a lost connection. The waiting screen also offers [**Play with a bot**](../../docs/rooms.md#play-with-a-bot). **End match** opens a confirmation. Both players return to the lobby after confirmation.

On the default host, each client connects to `/play` and receives JSON snapshots with `{ slot, connected, state, tick, ack }`. `tick` counts steps since the last join or departure and continues through a rematch. `ack` is the number of this connection's messages that the room handled. The server assigns slot 0 or 1. The two booleans in `connected` indicate occupied slots in that order. A third connection closes with code 4001. Each join or departure clears all choices and scores. The host draws a new secret 256-bit seed after each join or departure. One player can lock a choice alone. The server awards a point only after both players choose. To play again after round five, send a [rematch request](#player-contract) from both clients. To replace a player instead, disconnect one client. Wait for its slot to clear in the other player’s `connected` array before you reconnect. An early attempt can receive code 4001.

Send one object from `state.actions` as a JSON text message. Each snapshot contains only that slot's view. Tide Call ignores `SIMWREN_CAPTURE`. The host never serves a trace or the full deal.

Run `npm test` to build the demo assets and test both hosts. The [host tests](../../test/hosts.test.ts) use real WebSocket clients on temporary ports.

## Player contract

Each slot sees its own sorted hand, pending card and legal actions. Both slots see the deal ID, current round and tide, scores, last reveal, match winner and rematch requests. Scores and revealed cards use slot order, starting at 0. The last reveal stays visible through the next choice. The round stays at 5 after the final reveal.

Send a choice from `actions` with exactly `{ dealId, round, card }`. The room queues the last legal choice per slot before each 100 ms step. That step locks the card. A locked player has no actions until the reveal. A player cannot change a locked choice, play a card twice or apply an old choice to a later round or a fresh deal.

After the final reveal, send `{ dealId, rematch: true }` to ask for another match. `actions` lists card choices only, so it stays empty. The two booleans in `rematch` show who asked, in slot order. A player cannot ask twice, ask before the final reveal or withdraw a request. The step that holds the second request deals the next match. It resets the round, scores, last reveal and requests. Its deal ID is new, so a command from the finished match changes nothing.

## Deterministic deals

Use `runTideCallMatch(seed, maxTicks)` from [match.ts](match.ts) for an offline match. Both bots play their strongest available card for the tide. The default seed is `harbour` and the default budget is five steps. The result includes a summary, the full runner result and a private replay trace. Keep both hands and the seed off the wire.

Revision 2 accepts 1–64 case-sensitive ASCII letters, digits, hyphens or underscores. For each card number, hash the UTF-8 text `tide-call:1:<seed>:<number>` with SHA-256. Use decimal numbers without padding. Sort by ascending digest bytes, then by card number. Deal the first five to slot 0 and the next five to slot 1. Discard the rest. Use the label `id` in place of the number for the public hexadecimal deal ID.

A rematch uses the same seed and the number of the match in the room, from 2. Hash `tide-call:1:<seed>:<match>:<number>` in the same way. A seed cannot contain a colon, so the two forms never collide. The seed and the match number stay out of each view.

Revision 2 adds the match number and the rematch requests to the state. Each seed keeps its revision 1 cards. Replay of a revision 1 trace reports a difference in the initial state. Record it again.

Short seeds are predictable. A player can test guesses against the deal ID. For live matches, generate a new secret seed outside the rules on each roster change with at least 128 random bits. The Node rules use only deterministic hashing. The browser needs only the view and command types.
