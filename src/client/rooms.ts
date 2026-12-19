import type { Admission, RoomCommand, RoomSnapshot, Seat } from "../room.ts";

export type { Admission, RoomSnapshot, Seat } from "../room.ts";

export type RoomClose =
  | "unavailable"
  | "expired"
  | "ended"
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
  draw: (frame: RoomSnapshot<View>) => void | Promise<void>;
  /** Start recovery immediately, even if an outstanding draw delays closed. */
  transportClosed?: (reason: RoomClose) => void;
  closed: (reason: RoomClose) => void;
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
    (frame.invite === undefined ||
      (frame.slot === 0 && typeof frame.invite === "string" && /^[A-HJ-NP-Z2-9]{12}$/.test(frame.invite))) &&
    (frame.profile === undefined ||
      (typeof frame.profile === "string" && /^[A-Za-z0-9_-]{43}$/.test(frame.profile)))
  );
}

function isFrame(
  frame: Record<string, unknown>,
  seat: Seat,
  epoch: number,
  tick: number,
  slots?: number,
): frame is RoomSnapshot<unknown> & Record<string, unknown> {
  const { connected, phase, expiresInMs, ack } = frame;
  return (
    frame.type === "snapshot" &&
    Object.keys(frame).length ===
      8 +
        (frame.rosterV1 === undefined ? 0 : 1) +
        (expiresInMs === undefined ? 0 : 1) +
        (ack === undefined ? 0 : 1) &&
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

/** Open one connection. The caller chooses whether and when to resume after a disconnect. */
export function connectRoom<View, Input>(request: Admission, events: RoomEvents<View>) {
  const socket = new WebSocket(new URL("/play", location.href));
  let seat: Seat | undefined;
  let playing = false;
  let epoch = 1;
  let renderedEpoch = 0;
  let tick = -1;
  let slots: number | undefined;
  let sequence = 0;
  let leaving = false;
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
    } catch {
      invalid();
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
      const frame: unknown = JSON.parse(event.data);
      if (!isObject(frame)) throw new Error();
      if (!seat) {
        if (!isSeat(frame)) throw new Error();
        seat = frame;
        events.seat({ ...frame });
        if (socket.readyState === WebSocket.OPEN) send({ type: "ready" });
        return;
      }
      if (tick >= 0 && frame.type === "pong" && Object.keys(frame).length === 1) return live();
      if (!isFrame(frame, seat, epoch, tick, slots)) throw new Error();
      live();
      slots = frame.connected.length;
      epoch = frame.epoch;
      tick = frame.tick;
      playing = frame.phase === "playing";
      // Only the paired game knows the type of its projection.
      next = frame as RoomSnapshot<View>;
      void render();
    } catch {
      invalid();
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
    /** End the match for every player, including any reserved seats. */
    leave() {
      if (tick < 0 || leaving || socket.readyState !== WebSocket.OPEN) return false;
      leaving = true;
      return send({ type: "leave" });
    },
  };
}
