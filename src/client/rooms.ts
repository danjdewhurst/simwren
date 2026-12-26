import type { Admission, RoomCommand, RoomSnapshot, Seat } from "../room.ts";

export type { Admission, RoomSnapshot, Seat } from "../room.ts";

export type RoomClose =
  | "unavailable"
  | "expired"
  | "ended"
  /** The player in the first seat of an open roster took this seat. */
  | "removed"
  | "occupied"
  | "busy"
  | "storage"
  | "draining"
  | "verification"
  | "invalid"
  | "disconnected";

export interface RoomEvents<View> {
  /** Save the token synchronously. The SDK confirms receipt after this callback returns. */
  seat: (seat: Seat) => void;
  partial?: ReturnType<typeof partialDecoder>;
  draw: (frame: RoomSnapshot<View>) => void | Promise<void>;
  /** Start recovery immediately, even if an outstanding draw delays closed. */
  transportClosed?: (reason: RoomClose) => void;
  closed: (reason: RoomClose) => void;
  /** The answer to `remove()` while the invite is valid. The old invite no longer works. */
  invite?: (invite: string) => void;
}

function reason(code: number): RoomClose {
  switch (code) {
    case 4001:
      return "unavailable";
    case 4003:
      return "expired";
    case 4004:
      return "ended";
    case 4009:
      return "occupied";
    case 4010:
      return "busy";
    case 4011:
      return "draining";
    case 4013:
      return "storage";
    case 4014:
      return "removed";
    case 4012:
      return "verification";
    case 1008:
    case 1009:
    case 1011:
    case 4002:
    case 4008:
      return "invalid";
    default:
      return "disconnected";
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

const isInvite = (value: unknown): value is string =>
  typeof value === "string" && /^[A-HJ-NP-Z2-9]{12}$/.test(value);

function isSeat(frame: Record<string, unknown>): frame is Seat & Record<string, unknown> {
  return (
    frame.type === "seat" &&
    Object.keys(frame).length ===
      5 + (frame.invite === undefined ? 0 : 1) + (frame.profile === undefined ? 0 : 1) &&
    typeof frame.roomId === "string" &&
    frame.roomId.length > 0 &&
    typeof frame.slot === "number" &&
    Number.isSafeInteger(frame.slot) &&
    frame.slot >= 0 &&
    frame.slot < 64 &&
    typeof frame.token === "string" &&
    /^[A-Za-z0-9_-]{43}$/.test(frame.token) &&
    typeof frame.reconnectMs === "number" &&
    Number.isInteger(frame.reconnectMs) &&
    frame.reconnectMs > 0 &&
    (frame.invite === undefined || (frame.slot === 0 && isInvite(frame.invite))) &&
    (frame.profile === undefined ||
      (typeof frame.profile === "string" && /^[A-Za-z0-9_-]{43}$/.test(frame.profile)))
  );
}

/** The host keeps at most 20 code points of each name. */
function isNames(names: unknown, slots: number) {
  return (
    Array.isArray(names) &&
    names.length === slots &&
    names.every(name => name === null || (typeof name === "string" && name.length > 0 && name.length <= 40))
  );
}

function isFrame(
  frame: Record<string, unknown>,
  seat: Seat,
  epoch: number,
  tick: number,
  slots?: number,
): frame is RoomSnapshot<unknown> & Record<string, unknown> {
  const { connected, phase, expiresInMs, ack, names } = frame;
  return (
    frame.type === "snapshot" &&
    Object.keys(frame).length ===
      8 +
        (frame.rosterV1 === undefined ? 0 : 1) +
        (expiresInMs === undefined ? 0 : 1) +
        (ack === undefined ? 0 : 1) +
        (names === undefined ? 0 : 1) &&
    (ack === undefined || (typeof ack === "number" && Number.isSafeInteger(ack) && ack >= 0)) &&
    (expiresInMs === undefined ||
      (phase !== "playing" &&
        typeof expiresInMs === "number" &&
        Number.isSafeInteger(expiresInMs) &&
        expiresInMs >= 0)) &&
    frame.roomId === seat.roomId &&
    frame.slot === seat.slot &&
    typeof frame.epoch === "number" &&
    Number.isSafeInteger(frame.epoch) &&
    frame.epoch >= epoch &&
    typeof frame.tick === "number" &&
    Number.isSafeInteger(frame.tick) &&
    frame.tick >= tick &&
    (frame.epoch > epoch || frame.tick > tick) &&
    Array.isArray(connected) &&
    connected.length <= 64 &&
    (slots === undefined || slots === connected.length) &&
    connected.every(v => typeof v === "boolean") &&
    connected[seat.slot] === true &&
    (names === undefined || isNames(names, connected.length)) &&
    "state" in frame &&
    (phase === "waiting" || phase === "playing" || phase === "paused") &&
    (frame.rosterV1 === undefined
      ? (phase === "playing") === connected.every(Boolean)
      : typeof frame.rosterV1 === "number" &&
        Number.isSafeInteger(frame.rosterV1) &&
        frame.rosterV1 >= 0 &&
        frame.rosterV1 <= 2147483647 &&
        phase === "playing")
  );
}

/** The last error from a callback of the caller. A message check can hold private data, so its error stays silent. */
let fault: { error: unknown } | undefined;
function guard(callback: () => void) {
  try {
    callback();
  } catch (error) {
    fault = { error };
    throw error;
  }
}
function report(error: unknown) {
  if (typeof reportError === "function") reportError(error);
  else console.error(error);
}

/** Open one connection. The caller chooses whether and when to resume after a disconnect. */
export function connectRoom<View, Input>(request: Admission, events: RoomEvents<View>) {
  // Older browsers with import maps accept only ws: and wss: here.
  const url = new URL("/play", location.href);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const socket = new WebSocket(url);
  let seat: Seat | undefined;
  let playing = false;
  let openRoster = false;
  let epoch = 1;
  let renderedEpoch = 0;
  let tick = -1;
  let slots: number | undefined;
  let names: RoomSnapshot<View>["names"];
  let sequence = 0;
  let leaving = false;
  /** The epoch of a request to remove a player. Only the answer to it can bring a new invite. */
  let removing: number | undefined;
  let ended: RoomClose | undefined;
  let drawing = false;
  let next: RoomSnapshot<View> | undefined;
  let timeout = setTimeout(disconnect, 10_000);

  function finish(why: RoomClose) {
    if (ended) return;
    ended = why;
    clearTimeout(timeout);
    playing = false;
    next = undefined;
    events.transportClosed?.(why);
    if (!drawing) events.closed(why);
  }
  function disconnect() {
    socket.close();
    // A silent network failure can also swallow the close handshake.
    finish("disconnected");
  }
  function invalid() {
    socket.close(4002, "Invalid room snapshot");
    finish("invalid");
  }
  function live() {
    clearTimeout(timeout);
    timeout = setTimeout(() => {
      if (socket.readyState !== WebSocket.OPEN || leaving) return disconnect();
      send({ type: "ping" });
      timeout = setTimeout(disconnect, 10_000);
    }, 15_000);
  }
  // Snapshots are complete. Keep only the latest while a slow renderer finishes.
  async function render() {
    if (drawing) return;
    drawing = true;
    try {
      while (next && !ended) {
        const frame = next;
        next = undefined;
        const drawn = events.draw(frame);
        if (drawn) await drawn;
        renderedEpoch = frame.epoch;
      }
    } catch (error) {
      // Only the draw callback can throw here. Close first, because an error handler can throw or close the room.
      invalid();
      report(error);
    } finally {
      drawing = false;
      if (ended) events.closed(ended);
    }
  }
  socket.onopen = () => {
    if (!ended) socket.send(JSON.stringify(request));
  };
  socket.onmessage = event => {
    if (ended || socket.readyState !== WebSocket.OPEN || leaving) return;
    try {
      let frame: unknown = JSON.parse(event.data);
      if (!isObject(frame)) throw new Error();
      if (!seat) {
        const { journalV1, ...offer } = frame;
        if (!isSeat(offer)) throw new Error();
        seat = offer;
        // The host can commit the room before the first snapshot. From here, a ping finds a dead host.
        live();
        guard(() => events.seat({ ...offer }));
        if (journalV1 !== undefined) {
          if (
            request.type !== "resume" ||
            !isObject(journalV1) ||
            !events.partial ||
            events.partial({ ...journalV1, type: "journal", version: 1 }) !== null
          )
            throw new Error();
          if (socket.readyState === WebSocket.OPEN)
            socket.send(JSON.stringify({ type: "ready", receivedV1: journalV1.tick }));
        } else if (socket.readyState === WebSocket.OPEN) send({ type: "ready" });
        return;
      }
      if (frame.type === "pong" && Object.keys(frame).length === 1) return live();
      if (
        removing !== undefined &&
        frame.type === "invite" &&
        Object.keys(frame).length === 2 &&
        isInvite(frame.invite)
      ) {
        removing = undefined;
        const { invite } = frame;
        return guard(() => events.invite?.(invite));
      }
      if (frame.type === "partial" && events.partial) {
        const probe = { ...frame, type: "snapshot", state: null };
        for (const key of ["version", "base", "fields", "changed", "removed", "order", "retained"])
          Reflect.deleteProperty(probe, key);
        if (!isFrame(probe, seat, epoch, tick, slots)) throw new Error();
        const decoded = events.partial(frame);
        // The handler of a critical event can close this connection.
        if (ended) return;
        if (!decoded) {
          socket.send(JSON.stringify({ type: "resync", version: 1, epoch: probe.epoch }));
          return;
        }
        // A receipt only clears events that the host still keeps.
        if (Array.isArray(frame.retained) && frame.retained.length)
          socket.send(JSON.stringify({ type: "received", version: 1, epoch: probe.epoch, tick: probe.tick }));
        frame = decoded;
      }
      if (!isObject(frame) || !isFrame(frame, seat, epoch, tick, slots)) throw new Error();
      live();
      slots = frame.connected.length;
      // Only the first frame of an epoch carries names, and a slow renderer can skip that frame.
      if (frame.epoch > epoch || frame.names) names = frame.names;
      // The host answers before it shows the change, so a later epoch means that it refused.
      if (frame.epoch > epoch) removing = undefined;
      epoch = frame.epoch;
      tick = frame.tick;
      playing = frame.phase === "playing";
      openRoster = frame.rosterV1 !== undefined;
      // Only the paired game knows the type of its projection.
      next = (names ? { ...frame, names } : frame) as RoomSnapshot<View>;
      void render();
    } catch (error) {
      const own = fault?.error === error && fault;
      fault = undefined;
      invalid();
      if (own) report(error);
    }
  };
  socket.onclose = event => finish(reason(event.code));
  function send(message: RoomCommand<Input>) {
    socket.send(JSON.stringify(message));
    return true;
  }
  return {
    /** Return the command's sequence on this connection, from 1, or false while play is unavailable. */
    send(input: Input): number | false {
      if (!playing || renderedEpoch !== epoch || leaving || socket.readyState !== WebSocket.OPEN)
        return false;
      send({ type: "input", epoch, sequence: ++sequence, input });
      return sequence;
    },
    /** Reserve the seat for a later resume. */
    close: disconnect,
    /**
     * Ask to give up only this seat. The room then closes this connection with `ended`. With an open roster,
     * every player can do this at any time. With fixed seats, only a guest can, while the room waits for
     * players. If that match starts first, the host ignores this and play continues.
     */
    release() {
      if (tick < 0 || (playing && !openRoster) || leaving || socket.readyState !== WebSocket.OPEN)
        return false;
      return send({ type: "release" });
    },
    /**
     * Take the seat of another player in an open roster, also a reserved one. Only the player in the first
     * seat can. Pass the epoch of the frame that showed the player. If the players changed since then, this
     * returns false or the host ignores the request. The removed player gets `removed`.
     */
    remove(slot: number, shown: number) {
      if (
        shown !== epoch ||
        !openRoster ||
        seat?.slot !== 0 ||
        leaving ||
        socket.readyState !== WebSocket.OPEN
      )
        return false;
      removing = epoch;
      return send({ type: "remove", slot, epoch });
    },
    /**
     * End the match for every player, including any reserved seats. From a guest in an open roster, this
     * gives up only that seat.
     */
    leave() {
      if (tick < 0 || leaving || socket.readyState !== WebSocket.OPEN) return false;
      leaving = true;
      // A slow draw can still run. The caller must not get a later frame of a match that it ended.
      next = undefined;
      return send({ type: "leave" });
    },
  };
}

/** Keep one decoder per seat across reconnects. Handle critical events before draw coalescing. */
export function partialDecoder(onEvents: (tick: number, events: readonly unknown[]) => void) {
  let entities = new Map<string | number, unknown>();
  let tick = -1;
  let epoch = -1;
  let handled = -1;
  let entityBytes = 0;
  const encoder = new TextEncoder();
  const size = (value: unknown) => encoder.encode(JSON.stringify(value)).length;
  return (
    message: Record<string, unknown>,
    // biome-ignore lint/suspicious/noExplicitAny: The public type lets a caller read the fields of its own entities.
  ): { type: string; state: { entities: any[] } } | null | undefined => {
    const {
      version,
      base,
      fields,
      changed,
      removed,
      // The host leaves out an order that did not change. A full view always has one.
      order = base === null ? undefined : [...entities.keys()],
      retained,
      ...header
    } = message;
    if (
      version !== 1 ||
      !Array.isArray(retained) ||
      retained.length > 64 ||
      typeof header.tick !== "number" ||
      !Number.isSafeInteger(header.tick) ||
      header.tick < 0
    )
      throw new Error("Invalid partial header.");
    let last = -1;

    for (const entry of retained) {
      if (
        !Number.isSafeInteger(entry?.tick) ||
        entry.tick <= last ||
        entry.tick > header.tick ||
        !Array.isArray(entry.events) ||
        size(entry.events) > 1024
      )
        throw new Error("Invalid retained events.");
      last = entry.tick;
    }
    function dispatch(batches: readonly { tick: number; events: unknown[] }[]) {
      for (const entry of batches)
        if (entry.tick > handled) {
          guard(() => onEvents(entry.tick, entry.events));
          handled = entry.tick;
        }
    }
    if (message.type === "journal") {
      if (last !== header.tick) throw new Error("Incomplete journal.");
      dispatch(retained);
      return null;
    }
    if (
      message.type !== "partial" ||
      !isObject(fields) ||
      !Array.isArray(changed) ||
      !Array.isArray(removed) ||
      !Array.isArray(order) ||
      changed.length > 4096 ||
      removed.length > 4096 ||
      order.length > 4096 ||
      typeof header.epoch !== "number" ||
      !Number.isSafeInteger(header.epoch) ||
      header.epoch < 0 ||
      (base !== null &&
        (typeof base !== "number" || !Number.isSafeInteger(base) || base < 0 || base >= header.tick))
    )
      throw new Error("Invalid partial snapshot.");
    if (base !== null && (tick !== base || epoch !== header.epoch)) return;
    const next = base === null ? new Map() : new Map(entities);
    let bytes = base === null ? 0 : entityBytes;
    const seen = new Set();
    for (const id of removed) {
      if (next.has(id)) bytes -= size(next.get(id));
      if (!next.delete(id)) throw new Error("Invalid removal.");
      seen.add(id);
    }
    for (const entity of changed) {
      if (
        !isObject(entity) ||
        !(
          typeof entity.id === "string" ||
          (typeof entity.id === "number" && Number.isSafeInteger(entity.id))
        ) ||
        seen.has(entity.id)
      )
        throw new Error("Invalid entity ID.");
      seen.add(entity.id);
      if (next.has(entity.id)) bytes -= size(next.get(entity.id));
      bytes += size(entity);
      next.set(entity.id, entity);
    }
    if (
      bytes > 1048576 ||
      next.size !== order.length ||
      new Set(order).size !== order.length ||
      order.some(id => !next.has(id))
    )
      throw new Error("Invalid entity order.");
    dispatch(retained);
    tick = header.tick;
    epoch = header.epoch;
    entityBytes = bytes;
    // Hold the entities in projection order, because the next update can omit it.
    entities = new Map(order.map(id => [id, next.get(id)]));
    return { ...header, type: "snapshot", state: { ...fields, entities: [...entities.values()] } };
  };
}
