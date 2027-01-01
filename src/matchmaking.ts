/**
 * Only explicitly registered public pools appear in discovery.
 * @deprecated Since 0.4.3. See docs/release.md#deprecated-modules.
 */
export interface PublicLobby {
  id: string;
  game: string;
  region: string;
  seats: number;
  minSkill: number;
  maxSkill: number;
  spread: number;
}

/** @deprecated Since 0.4.3. See docs/release.md#deprecated-modules. */
export interface RatedPlayer {
  id: string;
  skill: number;
}

interface Party {
  revision: number;
  members: RatedPlayer[];
  ticket?: { lobby: PublicLobby; since: number; offer?: Offer };
}

interface Offer {
  id: number;
  parties: Party[];
  accepted: Set<string>;
  expires: number;
  ready: boolean;
}

const label = (s: string) => typeof s === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(s);
const rating = (n: number) => Number.isSafeInteger(n) && n >= 0 && n <= 100000;

/** Try every possible lower skill bound, with exact seat counts for whole parties. */
function select(queue: Party[], lobby: PublicLobby): Party[] | undefined {
  const limits = queue.map(p => {
    const scores = p.members.map(m => m.skill);
    return { low: Math.min(...scores), high: Math.max(...scores) };
  });
  // A bit at n means that a suffix can fill n seats. Reconstruct from
  // oldest to newest, taking a party whenever the rest can still fit.
  const suffix = new Uint32Array(queue.length + 1);
  suffix[queue.length] = 1;
  let best: number[] | undefined;
  const lows = new Set(limits.map(r => r.low));
  for (const low of lows) {
    let mask = 1;
    for (let i = queue.length - 1; i >= 0; i--) {
      const range = limits[i],
        party = queue[i];
      if (range && party && range.low >= low && range.high <= low + lobby.spread)
        mask |= mask << party.members.length;
      suffix[i] = mask;
    }
    if (!(mask & (1 << lobby.seats))) continue;
    const full: number[] = [];
    let left = lobby.seats;
    for (const [i, p] of queue.entries()) {
      const range = limits[i];
      const rest = left - p.members.length;
      if (
        !range ||
        range.low < low ||
        range.high > low + lobby.spread ||
        rest < 0 ||
        !((suffix[i + 1] ?? 0) & (1 << rest))
      )
        continue;
      full.push(i);
      left = rest;
      if (!left) break;
    }
    if (earlier(full, best)) best = full;
    if (full.every((index, i) => index === i)) break;
  }
  return best?.map(i => queue[i] as Party);
}

function earlier(next: number[], old: number[] | undefined) {
  if (!old) return true;
  for (const [i, n] of next.entries()) {
    const other = old[i];
    if (other !== undefined && n !== other) return n < other;
  }
  return false;
}

/**
 * One trusted host owns player identity, party consent, ratings and elapsed milliseconds.
 * @deprecated Since 0.4.3. Copy this module into your game. See docs/release.md#deprecated-modules.
 */
export function createMatchmaker(publicLobbies: readonly PublicLobby[], offerMs = 15000) {
  const pools = new Map<string, PublicLobby>();
  if (!Number.isSafeInteger(offerMs) || offerMs < 1 || offerMs > 300000)
    throw new RangeError("Use an offer duration of 1–300000 ms.");
  if (!Array.isArray(publicLobbies)) throw new RangeError("Supply an array of public lobbies.");
  for (const entry of publicLobbies) {
    if (!entry || typeof entry !== "object") throw new RangeError("Supply a public lobby record.");
    const { id, game, region, seats, minSkill, maxSkill, spread } = entry;
    if (
      ![id, game, region].every(label) ||
      pools.has(id) ||
      !Number.isInteger(seats) ||
      seats < 2 ||
      seats > 16 ||
      ![minSkill, maxSkill, spread].every(rating) ||
      minSkill > maxSkill
    )
      throw new RangeError("Check the public lobby ID, seats and skill limits.");
    pools.set(id, { id, game, region, seats, minSkill, maxSkill, spread });
  }
  const players = new Map<string, Party>();
  const offers = new Map<number, Offer>();
  let serial = 0;
  let now = 0;
  function parties() {
    return [...new Set(players.values())];
  }
  function reset(p: Party) {
    delete p.ticket;
    p.revision = ++serial;
  }
  // A decline or disconnect affects only the departing party. On timeout, retain
  // parties where every member accepted. Preserve their original queue age.
  function dissolve(o: Offer, departing?: Party) {
    offers.delete(o.id);
    for (const p of o.parties) {
      if (departing ? p === departing : !p.members.every(m => o.accepted.has(m.id))) reset(p);
      else if (p.ticket) delete p.ticket.offer;
    }
  }
  function cancel(player: string, revision: number) {
    const p = players.get(player);
    if (!p?.ticket || p.revision !== revision || p.ticket.offer?.ready) return false;
    if (p.ticket.offer) dissolve(p.ticket.offer, p);
    else reset(p);
    return true;
  }
  function leave(player: string, revision: number) {
    const p = players.get(player);
    if (!p || p.revision !== revision || p.ticket?.offer?.ready) return false;
    cancel(player, revision);
    players.delete(player);
    p.members = p.members.filter(m => m.id !== player);
    reset(p);
    return true;
  }
  function status(player: string) {
    const p = players.get(player);
    if (!p) return null;
    const o = p.ticket?.offer;
    return {
      revision: p.revision,
      members: p.members.map(m => m.id),
      lobby: p.ticket?.lobby.id ?? null,
      offer: o
        ? { id: o.id, expires: o.ready ? null : o.expires, accepted: o.accepted.has(player), ready: o.ready }
        : null,
    };
  }
  return {
    browse() {
      const all = parties();
      return [...pools.values()].map(pool => ({
        ...pool,
        queued: all.reduce(
          (sum, p) => sum + (p.ticket?.lobby === pool && !p.ticket.offer ? p.members.length : 0),
          0,
        ),
      }));
    },
    create(members: readonly RatedPlayer[]) {
      if (
        !Array.isArray(members) ||
        !members.length ||
        members.length > 16 ||
        players.size + members.length > 256
      )
        return null;
      const ids = new Set<string>();
      for (const m of members) {
        if (!m || !label(m.id) || !rating(m.skill) || players.has(m.id) || ids.has(m.id)) return null;
        ids.add(m.id);
      }
      const p: Party = { revision: ++serial, members: members.map(({ id, skill }) => ({ id, skill })) };
      for (const id of ids) players.set(id, p);
      return p.revision;
    },
    status,
    leave,
    cancel,
    enqueue(leader: string, revision: number, id: string) {
      const p = players.get(leader),
        lobby = pools.get(id);
      if (
        !p ||
        !lobby ||
        p.revision !== revision ||
        p.members[0]?.id !== leader ||
        p.members.length > lobby.seats
      )
        return false;
      if (p.ticket) return p.ticket.lobby === lobby;
      const scores = p.members.map(m => m.skill);
      if (
        scores.some(s => s < lobby.minSkill || s > lobby.maxSkill) ||
        Math.max(...scores) - Math.min(...scores) > lobby.spread
      )
        return false;
      p.ticket = { lobby, since: now };
      return true;
    },
    advance(elapsedMs: number) {
      if (!Number.isSafeInteger(elapsedMs) || elapsedMs < now || !Number.isSafeInteger(elapsedMs + offerMs))
        throw new RangeError("Supply a nondecreasing host time in milliseconds.");
      now = elapsedMs;
      for (const o of offers.values()) if (!o.ready && o.expires <= now) dissolve(o);
      const queued = parties()
        .filter(p => p.ticket && !p.ticket.offer)
        .sort((a, b) => (a.ticket?.since ?? 0) - (b.ticket?.since ?? 0) || a.revision - b.revision);
      for (const lobby of new Set(queued.map(p => p.ticket?.lobby))) {
        if (!lobby) continue;
        for (;;) {
          const group = select(
            queued.filter(p => p.ticket?.lobby === lobby && !p.ticket.offer),
            lobby,
          );
          if (!group) break;
          const offer: Offer = {
            id: ++serial,
            parties: group,
            accepted: new Set(),
            expires: now + offerMs,
            ready: false,
          };
          offers.set(offer.id, offer);
          for (const p of group) if (p.ticket) p.ticket.offer = offer;
        }
      }
    },
    /** Returns the host-only assignment exactly once, on the final acceptance. */
    accept(player: string, id: number) {
      const ticket = players.get(player)?.ticket;
      const o = ticket?.offer;
      if (!ticket || !o || o.id !== id || o.ready) return null;
      o.accepted.add(player);
      const roster = o.parties.flatMap(p => p.members);
      if (o.accepted.size !== roster.length) return null;
      o.ready = true;
      return {
        id,
        lobby: ticket.lobby.id,
        parties: o.parties.map(p => ({
          players: p.members.map(m => m.id),
          waitMs: now - (p.ticket?.since ?? now),
        })),
        spread: Math.max(...roster.map(m => m.skill)) - Math.min(...roster.map(m => m.skill)),
      };
    },
    /** Release all seats after a completed match or failed allocation. */
    finish(id: number) {
      const o = offers.get(id);
      if (!o?.ready) return false;
      offers.delete(id);
      for (const p of o.parties) reset(p);
      return true;
    },
  };
}
