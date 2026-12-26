import {
  UnconfirmedWrite,
  checkProgress,
  createProfileKey,
  encodeSave,
  isSaveGameId,
  profileId,
  readSave,
  savedProgress,
  SaveError,
  type SaveOptions,
} from "./saves.ts";

/** @internal Limits for storage waits. Tests shorten them. */
export const storage = {
  ms: 5000,
  /** The limit for a final write while other writes still complete. It leaves time to close the store before `docker stop --time 15` ends the host. */
  finalMs: 9000,
};

/** Server-only profile data for one seat. The seat token never selects a save. */
export interface SeatProfile<Progress> {
  id: string;
  /** A new profile key for a player who presented none. Sent once in the seat message. */
  issued?: string;
  /** Validated progress to apply when the seat joins. */
  saved?: { progress: Progress };
  version?: 1 | 2;
  /** False after a rejected save, so the host never replaces that file. */
  writable: boolean;
  /** True after the host logged a value that accepts() refused. */
  refused?: boolean;
  /** The encoded progress after the latest observed step, without the values that accepts() refused. */
  last?: string;
  /** The writer generation when the host read the save. */
  generation?: number;
}

/**
 * One queue per profile, so writes stay ordered across rooms. At most one seat owns
 * a profile, and at most one admission loads it. Store writes for one profile never
 * overlap, even after a wait times out, so an older write cannot replace a newer one.
 */
interface Writer<Progress> {
  id: string;
  owner?: {
    profile: SeatProfile<Progress>;
    roomId: string;
    live(): boolean;
    /** Drop the seat's connection if it fails to answer. */
    check(): void;
    end(transfer: () => void): void;
  };
  loading?: { expired: boolean };
  persisted?: string;
  wanted?: string;
  busy?: Promise<void>;
  /** Counts stored and refused writes, so a load can detect a write during its read. */
  generation: number;
}

/** Name a profile in logs by a short prefix of its public ID. Never log a key. */
function short(id: string) {
  return id.slice(0, 12);
}

/** Describe a storage error without full profile IDs or a final period. */
export function describe(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
  let detail = text.replace(/\.$/, "");
  if (typeof code === "string" && !text.includes(code)) detail += ` (${code})`;
  // The cause of a SaveError can quote the saved data. Its own message already names the problem.
  if (error instanceof Error && error.cause !== undefined && !(error instanceof SaveError))
    detail += `: ${describe(error.cause)}`;
  return detail.replace(/[a-f0-9]{64}/g, id => short(id) + "…");
}

/**
 * Stop a wait, not the work. The caller keeps the underlying operation in order.
 * At the limit, `extended` can return more milliseconds to wait.
 */
function within<T>(promise: Promise<T>, extended: () => number = () => 0) {
  let timer: NodeJS.Timeout | undefined;
  const { ms } = storage;
  const timeout = new Promise<never>((_, reject) => {
    const expire = () => {
      const more = extended();
      if (more > 0) timer = setTimeout(expire, more);
      else reject(new UnconfirmedWrite(`Save storage took more than ${ms} ms`));
    };
    timer = setTimeout(expire, ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

type Failure = "busy" | "unavailable";

interface Admission<Progress> {
  waiting(): boolean;
  targetRoom(): string | undefined;
  prepare(): ((profile: SeatProfile<Progress>) => void) | undefined;
  reject(reason: Failure): void;
}

/** One registry per host. All rooms on the host share profile ownership and write order. */
export function createProfiles<State, Progress>(saves: SaveOptions<State, Progress>) {
  if (
    !isSaveGameId(saves.gameId) ||
    typeof saves.store?.read !== "function" ||
    typeof saves.store?.write !== "function"
  ) {
    throw new TypeError(
      "Supply saves.gameId with 1–64 letters, digits, dots, hyphens or underscores and a store with read and write.",
    );
  }
  // Call it as a method, as a persistent commit does, because it can read `this`.
  const accepts = (value: unknown): value is Progress => saves.accepts(value);
  const writers = new Map<string, Writer<Progress>>();
  // Match the host's 16 extra admission sockets, but count work that outlives a socket too.
  const maxLoads = 16;
  let loads = 0;
  /** Final writes for ended seats. stop() waits for them. */
  const finals = new Set<Promise<void>>();
  // Log at most one write failure a minute. Count the rest.
  let quietUntil = 0;
  let suppressed = 0;
  /** Ended seats whose last progress is not stored. */
  let dropped = 0;
  /** When a write last completed. */
  let written = 0;

  function writer(id: string) {
    let found = writers.get(id);
    if (!found) {
      found = { id, generation: 0 };
      writers.set(id, found);
    }
    return found;
  }
  function forget(writer: Writer<Progress>) {
    if (!writer.owner && !writer.loading && !writer.busy && writer.wanted === writer.persisted) {
      if (writers.get(writer.id) === writer) writers.delete(writer.id);
    }
  }
  /** Drop text that no seat will write again once no write runs, so memory stays bounded. */
  function drop(writer: Writer<Progress>) {
    if (writer.owner || writer.loading) return;
    const busy = writer.busy;
    if (busy) {
      // A write that outlived its wait still runs. Decide when it ends.
      void busy.then(
        () => drop(writer),
        () => drop(writer),
      );
      return;
    }
    writer.wanted = writer.persisted;
    forget(writer);
  }
  function writeFailed(writer: Writer<Progress>, error: unknown) {
    const now = performance.now();
    if (now < quietUntil) {
      suppressed++;
      return;
    }
    quietUntil = now + 60_000;
    const more = suppressed ? ` ${suppressed} more write failures were not logged.` : "";
    suppressed = 0;
    console.error(
      `Could not save player progress for profile ${short(writer.id)}: ${describe(error)}. The previous save remains unless the store committed this write. Check storage permissions and free space.${more}`,
    );
  }
  async function drain(writer: Writer<Progress>, store: (typeof saves)["store"], gameId: string) {
    // A synchronous store error must not run before busy is set.
    await null;
    while (writer.wanted !== undefined && writer.wanted !== writer.persisted) {
      const text = writer.wanted;
      try {
        await store.write(gameId, writer.id, text);
      } catch (error) {
        if (!(error instanceof SaveError)) {
          // A lost reply can hide a commit. Even a return to the previous value must write again.
          // Until then, stale() refuses a load that read the save before this failure.
          writer.persisted = undefined;
          // Progress that changed during this write gets its own try. An ended seat has a final try instead.
          if (!writer.owner || writer.wanted === text) throw error;
          writeFailed(writer, error);
          continue;
        }
        // The store refuses this save for good. Stop saving the profile in this seat.
        if (writer.owner) writer.owner.profile.writable = false;
        writer.wanted = writer.persisted;
        // An earlier failed write can have changed the store, so a load must read it again.
        writer.generation++;
        console.error(
          `Stopped saving profile ${short(writer.id)}: ${describe(error)}. The previous save, if any, remains.`,
        );
        return;
      }
      writer.persisted = text;
      writer.generation++;
      written = performance.now();
    }
  }
  /**
   * Write the latest wanted text. Resolves when it is stored. Rejects with the storage error.
   * Only one drain runs per profile. Callers bound their wait with within().
   */
  function flush(writer: Writer<Progress>) {
    if (!writer.busy) {
      if (writer.wanted === undefined || writer.wanted === writer.persisted) return Promise.resolve();
      const busy = drain(writer, saves.store, saves.gameId).finally(() => {
        if (writer.busy === busy) writer.busy = undefined;
        forget(writer);
      });
      writer.busy = busy;
    }
    return writer.busy;
  }
  function retry(writer: Writer<Progress>) {
    within(flush(writer)).catch(error => writeFailed(writer, error));
  }
  /** End a seat's claim. Only the owning seat can release it. */
  function release(profile: SeatProfile<Progress> | undefined) {
    const writer = profile && writers.get(profile.id);
    if (!writer || writer.owner?.profile !== profile) return;
    writer.owner = undefined;
    // Retry a failed write once more when the seat ends. Then drop it, so memory stays bounded.
    const active = writer.busy;
    let expired = false;
    const pending = active
      ? active.catch(error => {
          // A write that started before the seat ended is not the final try. After the wait, only an
          // unknown commit still needs one.
          if (expired && !(error instanceof UnconfirmedWrite)) throw error;
          return flush(writer);
        })
      : flush(writer);
    // Many seats can end at once and share the store. Wait longer while writes still complete.
    const started = performance.now();
    const remaining = () => Math.min(written + storage.ms, started + storage.finalMs) - performance.now();
    const final = within(pending, remaining).catch(error => {
      expired = true;
      dropped++;
      // A write that outlived its wait can still finish.
      void pending.then(
        () => dropped--,
        () => {},
      );
      writeFailed(writer, error);
      drop(writer);
    });
    finals.add(final);
    void final.finally(() => finals.delete(final));
    forget(writer);
  }
  /** Read and check one save. A rejected save admits the player without progress and is never written. */
  async function readProfile(
    writer: Writer<Progress>,
    waiting: () => boolean,
  ): Promise<SeatProfile<Progress> | undefined> {
    const { id } = writer;
    for (let attempt = 0; waiting(); attempt++) {
      // Read only after earlier writes for this profile are complete.
      await flush(writer);
      if (!waiting()) return;
      const generation = writer.generation;
      let profile: SeatProfile<Progress>;
      try {
        const text = await saves.store.read(saves.gameId, id);
        if (!waiting()) return;
        if (text === undefined) profile = { id, writable: true, generation };
        else {
          const { progress, version } = readSave(text, saves.gameId, id, accepts);
          profile = { id, version, saved: { progress }, writable: true, generation };
        }
      } catch (error) {
        if (!(error instanceof SaveError)) throw error;
        console.error(
          `Could not restore saved profile ${short(id)}: ${describe(error)}. The host kept the file and will not change it. If the game changed its progress format, accept and convert the old shape.`,
        );
        profile = { id, writable: false, generation };
      }
      if (writer.generation === generation && !writer.busy) return profile;
      if (attempt) throw new Error("Saved progress changed during the read.");
    }
  }

  function encoded(profile: SeatProfile<Progress>, state: State, slot: number) {
    try {
      return encodeSave(saves.gameId, profile.id, saves.progress(state, slot), profile.version);
    } catch (error) {
      // A faulty progress function stops saves for this seat, never the match.
      profile.writable = false;
      console.error(
        `Stopped saving profile ${short(profile.id)}: ${describe(error)}. Return JSON progress under 1 MiB from progress().`,
      );
    }
  }
  /**
   * A save that accepts() rejects would freeze the profile, so keep the last good one instead. Check the value that
   * a load would read. This runs during the match step, so do not validate or hash the text again.
   */
  function restorable(profile: SeatProfile<Progress>, text: string) {
    try {
      checkProgress(savedProgress(text), accepts);
      return true;
    } catch (error) {
      if (!profile.refused) {
        console.error(
          `Skipped a save for profile ${short(profile.id)}: ${describe(error)}. The previous save remains. Make accepts() take every value that progress() returns.`,
        );
      }
      profile.refused = true;
      return false;
    }
  }
  // Compare each player's encoded progress after every step. Write only a change.
  function save(players: readonly { profile?: SeatProfile<Progress> }[], before: State, after: State) {
    players.forEach(({ profile }, slot) => {
      if (!profile?.writable) return;
      const writer = writers.get(profile.id);
      if (writer?.owner?.profile !== profile) return;
      profile.last ??= encoded(profile, before, slot);
      const next = profile.writable ? encoded(profile, after, slot) : undefined;
      if (!next || next === profile.last || !restorable(profile, next)) return;
      profile.last = next;
      writer.wanted = next;
      // A running drain writes the latest text next.
      if (!writer.busy) retry(writer);
    });
  }

  function stale(claim: SeatProfile<Progress>, owner: Writer<Progress>) {
    return (
      claim.generation !== undefined &&
      (claim.generation !== owner.generation || owner.busy !== undefined || owner.wanted !== owner.persisted)
    );
  }

  function replacementRoom(key: string) {
    const owner = writers.get(profileId(key))?.owner;
    if (!owner?.live()) return owner?.roomId;
    // A full host answers before load() can question the connection.
    owner.check();
  }

  function claimSeat(seat: NonNullable<Writer<Progress>["owner"]>): Failure | undefined {
    const claim = seat.profile;
    const owner = writer(claim.id);
    if (owner.owner || owner.loading) return "busy";
    if (stale(claim, owner)) {
      // A write landed or started after the read. Refuse rather than restore old progress.
      forget(owner);
      return "unavailable";
    }
    owner.owner = seat;
  }

  function restore(
    profile: SeatProfile<Progress>,
    slot: number,
    match: {
      tick: number;
      restore(update: (state: State) => State): void;
    },
  ) {
    const saved = profile.saved;
    if (!saved) return;
    profile.saved = undefined;
    try {
      if (match.tick !== 0) throw new Error("The match started before the player joined.");
      match.restore(state => saves.restore(state, slot, saved.progress));
    } catch (error) {
      // Without its progress, this seat must never overwrite the save.
      profile.writable = false;
      console.error(
        `Could not restore saved profile ${short(profile.id)}: ${describe(error)}. The host did not use the saved progress and will not change the save.`,
      );
    }
  }

  function issue(): SeatProfile<Progress> {
    const issued = createProfileKey();
    return { id: profileId(issued), issued, writable: true };
  }

  function load(key: string, admission: Admission<Progress>) {
    const profile = writer(profileId(key));
    if (profile.loading) {
      // An expired load still holds the profile until storage answers.
      return admission.reject(profile.loading.expired ? "unavailable" : "busy");
    }
    // An absent player must resume to get back into the same room.
    function occupied() {
      const owner = profile.owner;
      return owner && (owner.live() || admission.targetRoom() === owner.roomId);
    }
    function refused() {
      if (!occupied()) return false;
      // The connection can be lost without a close. The next attempt can then replace the seat.
      profile.owner?.check();
      admission.reject("busy");
      return true;
    }
    if (refused()) return;
    if (loads >= maxLoads) {
      forget(profile);
      return admission.reject("unavailable");
    }
    const lease = { expired: false };
    profile.loading = lease;
    const unlock = () => {
      if (profile.loading !== lease) return;
      profile.loading = undefined;
      // A failed load also drops text that an ended seat could not write.
      drop(profile);
    };
    // Count the flush and any retry as one load. Only the underlying operation
    // releases capacity, never the deadline or a socket close.
    loads++;
    const loaded = readProfile(profile, () => !lease.expired && admission.waiting()).finally(() => {
      loads--;
    });
    // Keep the lease until the storage answers, so one profile never has two reads.
    // A read in time keeps the lease until the seat handoff below.
    loaded.then(() => {
      if (lease.expired) unlock();
    }, unlock);
    // Storage runs outside the admission deadline, so bound it separately. The limit covers the flush too.
    within(loaded).then(
      seat => {
        try {
          if (!seat || !admission.waiting()) return;
          if (refused()) return;
          // A resume can change progress and disconnect again while the read is pending.
          // Keep the old seat and its retry queue until the destination is ready.
          if (stale(seat, profile)) return admission.reject("unavailable");
          const accept = admission.prepare();
          if (!accept) return;
          const transfer = () => {
            profile.loading = undefined;
            accept(seat);
          };
          if (profile.owner) profile.owner.end(transfer);
          else transfer();
        } finally {
          if (profile.loading === lease) profile.loading = undefined;
          drop(profile);
        }
      },
      error => {
        lease.expired = true;
        console.error(
          `Could not read player saves for profile ${short(profile.id)}: ${describe(error)}. Check the save storage.`,
        );
        admission.reject("unavailable");
      },
    );
  }

  async function stop() {
    await Promise.allSettled(finals);
    try {
      await within(saves.store.close?.() ?? Promise.resolve());
    } catch (error) {
      console.error(`Could not close the save store: ${describe(error)}.`);
    }
    if (dropped || suppressed) {
      console.error(
        `The host stopped player saves. Seats that lost their latest progress: ${dropped}. Write failures without a log line: ${suppressed}. Check the stored saves.`,
      );
    }
  }

  return { issue, load, replacementRoom, claimSeat, release, restore, save, stop };
}
