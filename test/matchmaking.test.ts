import assert from "node:assert/strict";
import test from "node:test";
import { createMatchmaker } from "../src/matchmaking.ts";

const pool = { id: "eu", game: "dash", region: "eu", seats: 2, minSkill: 100, maxSkill: 200, spread: 10 };
function setup(seats = 2) {
  const q = createMatchmaker(
    [
      { ...pool, seats },
      { ...pool, id: "us", region: "us" },
      { ...pool, id: "race", game: "race" },
    ],
    10,
  );
  function add(ids: string, skill = 120, id = "eu") {
    const rev = q.create([...ids].map(name => ({ id: name, skill })));
    assert(rev && q.enqueue(ids[0] as string, rev, id));
    return rev;
  }
  return { q, add };
}

test("only public metadata appears and incompatible pools never mix", () => {
  const { q, add } = setup();
  const rev = add("a");
  add("b", 120, "us");
  add("c", 120, "race");
  add("d", 131);
  q.advance(1);
  assert.equal(q.status("a")?.offer, null);
  assert.deepEqual(q.browse()[0], { ...pool, queued: 2 });
  assert(!q.enqueue("a", rev, "private"));
  assert(!q.enqueue("a", rev, "race"));
  assert(q.enqueue("a", rev, "eu"));
  assert.equal(q.create([{ id: "a", skill: 122 }]), null);
  assert(
    !q.create([
      { id: "e", skill: 110 },
      { id: "e", skill: 110 },
    ]),
  );
  assert(!q.create([{ id: "e", skill: NaN }]));
  assert.throws(() => createMatchmaker([pool, pool]));
  assert.throws(() => q.advance(0));
});
test("whole party range, leadership and defensive copies", () => {
  const { q } = setup();
  const members = [
    { id: "a", skill: 100 },
    { id: "b", skill: 111 },
  ];
  const rev = q.create(members);
  assert(rev);
  Object.assign(members[1] ?? {}, { skill: 100 });
  assert(!q.enqueue("b", rev, "eu"));
  assert(!q.enqueue("a", rev, "eu"));
  q.status("a")?.members.pop();
  assert(q.leave("a", rev));
  const next = q.status("b");
  assert(next && q.enqueue("b", next.revision, "eu"));
  assert(!q.leave("b", rev));
  // This party fits the lobby, so only the leader rule can refuse its second member.
  const eligible = q.create([
    { id: "c", skill: 120 },
    { id: "d", skill: 120 },
  ]);
  assert(eligible);
  assert(!q.enqueue("d", eligible, "eu"));
  assert(q.enqueue("c", eligible, "eu"));
});
test("skip an unfillable party and prefer oldest compatible exact fit", () => {
  const { q, add } = setup(5);
  add("abc", 160);
  add("de");
  add("fg");
  add("hij", 130);
  add("klm");
  q.advance(1);
  const id = q.status("d")?.offer?.id;
  assert(id);
  assert.equal(q.status("a")?.offer, null);
  assert(!q.accept("f", id));
  for (const p of "ddehi") assert(!q.accept(p, id));
  const result = q.accept("j", id);
  assert.deepEqual(
    result?.parties.map(p => p.players.join("")),
    ["de", "hij"],
  );
  assert.equal(result.spread, 10);
  assert(!q.accept("j", id));
  // A ready match has no deadline and keeps its players until the host finishes it.
  q.advance(1000);
  assert.equal(q.status("d")?.offer?.ready, true);
  assert(!q.cancel("d", q.status("d")?.revision ?? 0));
  assert(!q.leave("d", q.status("d")?.revision ?? 0));
  assert(q.finish(id));
  assert(!q.finish(id));
});
test("timeouts keep accepted groups, expire partial groups and reject stale accepts", () => {
  const { q, add } = setup(4);
  add("ab");
  const rev = add("cd");
  q.advance(1);
  const id = q.status("a")?.offer?.id;
  assert(id);
  for (const p of "abc") q.accept(p, id);
  q.advance(11);
  assert.equal(q.status("c")?.lobby, null);
  assert(!q.enqueue("c", rev, "eu"));
  add("ef");
  q.advance(12);
  const fresh = q.status("a")?.offer?.id;
  assert(fresh && fresh !== id);
  assert(!q.accept("a", id));
  for (const p of "bef") assert(!q.accept(p, fresh));
  assert.deepEqual(
    q.accept("a", fresh)?.parties.map(p => p.waitMs),
    [12, 1],
  );
});
test("cancel, disconnect and rejoin never orphan an opponent", () => {
  const { q, add } = setup();
  const rev = add("a");
  assert(q.cancel("a", rev));
  assert(!q.cancel("a", rev));
  const second = add("b");
  const a = q.status("a");
  assert(a && q.enqueue("a", a.revision, "eu"));
  q.advance(1);
  assert(q.leave("b", second));
  assert.equal(q.status("a")?.offer, null);
  assert.equal(q.status("b"), null);
  add("b");
  q.advance(2);
  assert(q.status("a")?.offer);
  assert(!q.leave("b", second));
});

test("a full pool admits 16 groups of 16 players and releases capacity on departure", () => {
  const { q } = setup(16);
  for (let i = 0; i < 256; i++) {
    const id = "p" + i;
    const revision = q.create([{ id, skill: 120 + (i % 11) }]);
    assert(revision && q.enqueue(id, revision, "eu"));
  }
  assert.equal(q.create([{ id: "extra", skill: 120 }]), null);
  q.advance(10);
  const ids = new Set<number>();
  for (let i = 0; i < 256; i++) {
    const player = "p" + i;
    const offer = q.status(player)?.offer;
    assert(offer);
    ids.add(offer.id);
    const ready = q.accept(player, offer.id);
    if (ready) {
      assert.equal(ready.parties.length, 16);
      assert(q.finish(ready.id));
    }
  }
  assert.equal(ids.size, 16);
  assert(q.leave("p0", q.status("p0")?.revision ?? 0));
  assert(q.create([{ id: "extra", skill: 120 }]));
});

test("invalid lobby entries fail before registration", () => {
  for (const invalid of [null, [null], Array(1)])
    assert.throws(() => createMatchmaker(invalid as (typeof pool)[]), RangeError);
});

test("two disconnects after expiry use the current party revision for each departure", () => {
  const { q, add } = setup();
  add("ab");
  q.advance(0);
  q.advance(10);
  for (const id of ["a", "b"]) {
    const status = q.status(id);
    assert(status && q.leave(id, status.revision));
  }
  add("ab");
});
