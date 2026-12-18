import assert from "node:assert/strict";
import { createMatchmaker } from "../../src/matchmaking.ts";

const pool = { game: "relay", region: "eu", seats: 4, minSkill: 0, maxSkill: 2000, spread: 80 };
const queue = createMatchmaker([
  { ...pool, id: "relay-eu" },
  { ...pool, id: "relay-us", region: "us" },
  { ...pool, id: "dash-eu", game: "dash", seats: 2 },
]);
const groups = new Map<string, string[]>();
const waits: number[] = [];
const spreads: number[] = [];
const assigned = new Set<string>();
for (let t = 0; t < 60; t++) {
  queue.advance(t * 100);
  const size = [2, 1, 1, 3, 1][t % 5] ?? 1;
  const group = Array.from({ length: size }, (_, i) => ({
    id: "p" + t + "-" + i,
    skill: 900 + (t % 2) * 200 + ((t * 13 + i) % 60),
  }));
  const leader = group[0];
  assert(leader);
  const lobby = t % 7 === 0 && size <= 2 ? "dash-eu" : t % 3 === 0 ? "relay-us" : "relay-eu";
  const revision = queue.create(group);
  assert(revision && queue.enqueue(leader.id, revision, lobby));
  for (const p of group)
    groups.set(
      p.id,
      group.map(m => m.id),
    );
  queue.advance(t * 100);
  for (const player of groups.keys()) {
    const offer = queue.status(player)?.offer;
    if (!offer) continue;
    const match = queue.accept(player, offer.id);
    if (!match) continue;
    spreads.push(match.spread);
    assert(match.spread <= pool.spread);
    for (const party of match.parties)
      for (const id of party.players) {
        assert.deepEqual(party.players, groups.get(id));
        assert(!assigned.has(id));
        assigned.add(id);
        waits.push(party.waitMs);
      }
    queue.finish(match.id);
  }
}
waits.sort((a, b) => a - b);
assert(waits.length && waits.length + queue.browse().reduce((s, p) => s + p.queued, 0) === groups.size);
console.log(
  JSON.stringify({
    players: groups.size,
    matches: spreads.length,
    matched: waits.length,
    unfilled: groups.size - waits.length,
    medianWaitMs: waits[Math.floor(waits.length / 2)],
    p95WaitMs: waits[Math.ceil(waits.length * 0.95) - 1],
    maxSpread: Math.max(...spreads),
    splitParties: 0,
  }),
);
