# Public matchmaking

> **Deprecated from 0.4.3.** Version 0.6.0 can remove `simwren/matchmaking`. See the [replacement](release.md#deprecated-modules).

Use `createMatchmaker` from `simwren/matchmaking` on a trusted host. Each instance owns up to 256 registered players in memory. Only explicitly configured public queues appear. The module has no access to private room lists, codes or tickets. Keep the existing private host separate.

<!-- guide: sdk -->
```ts
import { createMatchmaker } from "simwren/matchmaking";

const queue = createMatchmaker([
  { id: "relay-eu", game: "relay", region: "eu", seats: 4,
    minSkill: 800, maxSkill: 1400, spread: 100 }
]);
const revision = queue.create([{ id: "ash", skill: 960 }, { id: "oak", skill: 1010 }]);
if (revision !== null) queue.enqueue("ash", revision, "relay-eu");
queue.advance(100);
console.log(queue.browse());
```

- Authenticate connections and verify party consent outside the module. Load ratings from the host. Never forward arbitrary client IDs, rosters or ratings. IDs, games and regions use 1–64 ASCII letters, digits, underscores or hyphens. Lobby IDs must be unique. Each lobby needs 2–16 seats. Skill bounds, ratings and maximum spread are inclusive integers from 0 to 100000. Invalid configuration throws a RangeError.
- `browse()` returns public settings and waiting player counts. Select a lobby by game, region and skill. A party of 1–16 distinct players uses one queue. The first member leads. Creation returns a revision or null for invalid, duplicate or over-capacity requests. Only the leader can enqueue. A repeat for the same lobby succeeds without a second entry.
- Call `advance(ms)` with integer elapsed host time before each command and periodically while idle. Time starts at zero and never decreases. Invalid times throw a RangeError. The optional second constructor argument sets the offer lifetime in milliseconds (1–300000, default 15000). Each advance expires old offers and fills exact matches, oldest compatible parties first. Equal times use revision order. All ratings must fit one skill window. The search favours the oldest feasible group over maximum throughput. Unfilled parties stay queued until cancellation.
- Send `status(player)` only to that player. It returns null for unknown players, otherwise the current revision, party members, lobby and personal offer state. Each member must call `accept(player, offerId)` before expiry. Only the final acceptance returns a host assignment with parties, wait times through acceptance and skill spread. Other calls return null. Bind admission to the authenticated roster. IDs are local counters, never credentials. Keep requests scoped to this host session.
- Any member may `cancel(player, revision)` or `leave(player, revision)`. Serialize disconnects with reconnects and membership changes. Ignore close events from connections that no longer own the player before you read the revision. Read the current revision after advance and immediately before each leave, even when two members disconnect together. The first remaining member leads. The affected party exits the queue. Opposing parties keep their queue age. On timeout only fully accepted parties retain their place. Fetch fresh status after any change. Stale revisions or unavailable actions return false.
- Once ready, the game host owns disconnects and recovery. Call `finish(offerId)` after a match or failed allocation to release the parties, then remove disconnected members with leave. Ratings stay fixed for the lifetime of a party. If ratings change, remove each member and recreate the party before the next queue. Finish returns false for unknown or incomplete matches. No background worker, persistent storage or public network listener starts automatically.

Run `npm run --silent matchmaking` in the repository for the mixed queue example. It simulates 60 parties across two regions and two games at 100 ms intervals with immediate acceptance. Wait percentiles cover matched players only. The fixture checks party membership and unique assignments.
