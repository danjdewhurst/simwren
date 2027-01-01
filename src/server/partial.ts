import type { RoomSnapshot } from "../room.ts";

/** One projected entity baseline and a bounded delivery journal per seat. */
export function partialStream() {
  let baseline = new Map<string | number, string>();
  let base: number | null = null;
  let blocked = 0;
  let sent = -1;
  let acknowledged = -1;
  let retained: { tick: number; events: unknown[] }[] = [];
  function reset() {
    base = null;
    baseline.clear();
    blocked = 0;
  }
  return {
    reset,
    resync() {
      base = null;
    },
    resumeJournal() {
      const last = retained.at(-1);
      if (retained.length < 32 || !last) return;
      sent = last.tick;
      return { tick: sent, retained };
    },
    acknowledge(tick: unknown) {
      if (typeof tick === "number" && Number.isSafeInteger(tick) && tick <= sent && tick > acknowledged) {
        acknowledged = tick;
        retained = retained.filter(entry => entry.tick > tick);
      }
    },
    encode(
      frame: RoomSnapshot<unknown>,
      buffered: number,
      periodic = true,
      deliver = true,
      allowEarly = true,
    ) {
      const { state, ...header } = frame;
      if (!state || typeof state !== "object" || !("entities" in state) || !Array.isArray(state.entities))
        throw new Error("Partial snapshots require projected entities.");
      const { entities, ...fields } = state;
      const critical = "critical" in fields ? fields.critical : undefined;
      if (critical !== undefined) {
        if (!Array.isArray(critical)) throw new Error("Use an array of critical events.");
        Reflect.deleteProperty(fields, "critical");
        if (periodic && critical.length) {
          if (retained.length >= 64) return false;
          const json = JSON.stringify(critical);
          if (Buffer.byteLength(json) > 1024)
            throw new Error("Use at most 1024 bytes of critical events per step.");
          retained.push({ tick: frame.tick, events: JSON.parse(json) });
        }
      }
      // Keep the last batch for resume. A client must acknowledge it before further play.
      if (periodic && retained.length >= 64) return false;
      // A very sparse snapshot cadence must still give healthy peers time to acknowledge.
      if (
        !deliver &&
        !(allowEarly && retained.length >= 32 && (base === null || sent < (retained[31]?.tick ?? 0)))
      )
        return;
      if (!periodic) reset();
      if (buffered > 65536) {
        base = null;
        if (!periodic || ++blocked >= 4) return false;
        return;
      }
      blocked = 0;
      const next = new Map<string | number, string>();
      const changed = [];
      if (entities.length > 4096) return false;
      let bytes = 0;
      for (const entity of entities) {
        const id: unknown = entity?.id;
        if (!(typeof id === "string" || (typeof id === "number" && Number.isSafeInteger(id))) || next.has(id))
          throw new Error("Use unique string or integer entity IDs.");
        const json = JSON.stringify(entity);
        bytes += Buffer.byteLength(json);
        if (bytes > 1048576) return false;
        next.set(id, json);
        if (base === null || baseline.get(id) !== json) changed.push(entity);
      }
      const known = [...baseline.keys()];
      const order = [...next.keys()];
      const removed = base === null ? [] : known.filter(id => !next.has(id));
      const ordered =
        base !== null && known.length === order.length && order.every((id, i) => id === known[i]);
      const message = {
        ...header,
        type: "partial",
        version: 1,
        base,
        fields,
        changed,
        removed,
        // The IDs can outweigh the changes, so send them only when the client needs them.
        ...(ordered ? {} : { order }),
        retained,
      };
      baseline = next;
      base = sent = frame.tick;
      return JSON.stringify(message);
    },
  };
}
