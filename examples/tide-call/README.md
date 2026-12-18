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

Click or tap a card, or use Tab and Enter. You can send one choice per round. The highlighted card is yours. The table shows the last reveal until the next one. After the match, choose **New match** in one tab. This reloads that player and resets the room. If the room still reports that both seats are full, use **Rejoin** when a seat is free.

The original WebP illustrations use a maritime poster style. The scene and six card motifs came from OpenAI image generation. The motifs repeat. Only the numbers determine a round.

## WebSocket host

For [private matches](../../docs/rooms.md), run `npm run build` and then `npm run --silent simwren -- rooms --game tide-call`. A disconnect pauses the match and reserves the seat. A reload in the same tab restores the deal, scores and locked choices. After round five, **End match** opens a confirmation. Both players return to the lobby after confirmation.

On the default host, each client connects to `/play` and receives JSON snapshots with `{ slot, connected, state, tick, ack }`. `tick` counts steps in the current match. `ack` is the number of this connection's messages that the room handled. The server assigns slot 0 or 1. The two booleans in `connected` indicate occupied slots in that order. A third connection closes with code 4001. Each join or departure clears all choices and scores. The host draws a new secret 256-bit seed for each deal. One player can lock a choice alone. The server awards a point only after both players choose. To play again after round five, disconnect one client. Wait for its slot to clear in the other player’s `connected` array before you reconnect. An early attempt can receive code 4001.

Send one object from `state.actions` as a JSON text message. Each snapshot contains only that slot's view. Tide Call ignores `SIMWREN_CAPTURE`. The host never serves a trace or the full deal.

Run `npm test` to build the demo assets and test both hosts. The [host tests](../../test/hosts.test.ts) use real WebSocket clients on temporary ports.

## Player contract

Each slot sees its own sorted hand, pending card and legal actions. Both slots see the deal ID, current round and tide, scores, last reveal and match winner. Scores and revealed cards use slot order, starting at 0. The last reveal stays visible through the next choice. The round stays at 5 after the final reveal.

Send a choice from `actions` with exactly `{ dealId, round, card }`. The room queues the last legal choice per slot before each 100 ms step. That step locks the card. A locked player has no actions until the reveal. A player cannot change a locked choice, play a card twice or apply an old choice to a later round or a fresh deal.

## Deterministic deals

Use `runTideCallMatch(seed, maxTicks)` from [match.ts](match.ts) for an offline match. Both bots play their strongest available card for the tide. The default seed is `harbour` and the default budget is five steps. The result includes a summary, the full runner result and a private replay trace. Keep both hands and the seed off the wire.

Revision 1 accepts 1–64 case-sensitive ASCII letters, digits, hyphens or underscores. For each card number, hash the UTF-8 text `tide-call:1:<seed>:<number>` with SHA-256. Use decimal numbers without padding. Sort by ascending digest bytes, then by card number. Deal the first five to slot 0 and the next five to slot 1. Discard the rest. Use the label `id` in place of the number for the public hexadecimal deal ID.

Short seeds are predictable. A player can test guesses against the deal ID. For live matches, generate a new secret seed outside the rules on each roster change with at least 128 random bits. The Node rules use only deterministic hashing. The browser needs only the view and command types.
