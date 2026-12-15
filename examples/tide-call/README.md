# Tide Call

Two players share a deck of cards numbered 1 to 15. Each player gets five different cards. Five cards stay out of play. The match lasts five rounds, even if someone wins the first three.

Choose one card in secret each round. The higher card wins on the flood (rounds 1, 3 and 5). The lower card wins on the ebb (rounds 2 and 4). Save a good card for later or spend it now. The server reveals both cards together, removes them from the hands and awards one point. There are no ties because each card appears once. The player with more points after round five wins.

## Player contract

Each slot sees its own sorted hand, pending card and legal actions. Both slots see the deal ID, current round and tide, scores, last reveal and match winner. Scores and revealed cards use slot order, starting at 0. The last reveal stays visible through the next choice. The round stays at 5 after the final reveal.

Send a choice from `actions` with exactly `{ dealId, round, card }`. The room queues the last legal choice per slot before each 100 ms step. That step locks the card. A locked player has no actions until the reveal. A player cannot change a locked choice, play a card twice or apply an old choice to a later round or a fresh deal.

## Deterministic deals

Use `runTideCallMatch(seed, maxTicks)` from [match.ts](match.ts) for an offline match. Both bots play their strongest available card for the tide. The default seed is `harbour` and the default budget is five steps. The result includes a summary, the full runner result and a private replay trace. Keep both hands and the seed off the wire.

Revision 1 accepts 1–64 case-sensitive ASCII letters, digits, hyphens or underscores. For each card number, hash the UTF-8 text `tide-call:1:<seed>:<number>` with SHA-256. Use decimal numbers without padding. Sort by ascending digest bytes, then by card number. Deal the first five to slot 0 and the next five to slot 1. Discard the rest. Use the label `id` in place of the number for the public hexadecimal deal ID.

Short seeds are predictable. A player can test guesses against the deal ID. For live matches, generate a new secret seed outside the rules on each roster change with at least 128 random bits. The Node rules use only deterministic hashing. The browser needs only the view and command types.
