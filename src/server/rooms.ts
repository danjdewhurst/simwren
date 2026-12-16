import { randomBytes, randomUUID } from "node:crypto";
import type { IncomingMessage, Server } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import type { Game, PrivateGame } from "../game.ts";
import type { RoomSnapshot, Seat } from "../room.ts";
import { admitSocket } from "../server.ts";
import { createMatch, type RoomCapture } from "./match.ts";
import {
  createProfileKey,
  decodeSave,
  encodeSave,
  isProfileKey,
  profileId,
  SaveError,
  type SaveOptions,
} from "./saves.ts";

export interface RoomOptions<State, Input, Progress = unknown> {
  maxRooms?: number;
  inviteMs?: number;
  reconnectMs?: number;
  heartbeatMs?: number;
  /** A point or a win in a dedicated verification match. Never sent to players. */
  verifyScore?: (before: State, after: State, slot: number) => boolean;
  capture?: (initial: State, roomId: string) => RoomCapture<State, Input>;
  /** Optional host policy for upgrades and, with createRoomHost, public assets. */
  allowRequest?: (request: IncomingMessage) => boolean;
  /** Observe roster changes and cleanup without access to game state or credentials. */
  onEvent?: (event: RoomEvent) => void;
  /** Opt in to durable player progress. Without it, all progress stays in memory. */
  saves?: SaveOptions<State, Progress>;
}

export interface VerificationPlayer {
  joined: boolean;
  moved: boolean;
  scored: boolean;
  resumed: boolean;
  connected: boolean;
}

export interface RoomInfo {
  roomId: string;
  phase: RoomSnapshot<unknown>["phase"];
  tick: number;
  connected: boolean[];
}

export type RoomEvent = RoomInfo &
  ({ type: "joined" | "resumed" | "disconnected"; slot: number } | { type: "closed"; code: number });

export function allowed(request: IncomingMessage, policy?: RoomOptions<unknown, unknown>["allowRequest"]) {
  try {
    return !policy || policy(request) === true;
  } catch {
    return false;
  }
}

interface Player<Progress> {
  socket: WebSocket | null;
  token: string;
  replacement?: string;
  confirming?: WebSocket;
  deadline: number;
  sequence: number;
  profile?: SeatProfile<Progress>;
}

/** Server-only profile data for one seat. The seat token never selects a save. */
interface SeatProfile<Progress> {
  id: string;
  /** A new profile key for a player who presented none. Sent once in the seat message. */
  issued?: string;
  /** Validated progress to apply when the seat joins. */
  saved?: { progress: Progress };
  /** False after a rejected save, so the host never replaces that file. */
  writable: boolean;
  /** The encoded progress after the latest observed step. */
  last?: string;
}

/** One queue per profile, so writes stay ordered across rooms. */
interface Writer {
  id: string;
  active: boolean;
  persisted?: string;
  wanted?: string;
  busy?: Promise<void>;
}

type Request =
  | { type: "create"; profile?: string }
  | { type: "join"; invite: string; profile?: string }
  | { type: "resume"; token: string };

function admission(message: Record<string, unknown> | undefined): Request | undefined {
  if (!message) return;
  const fields = Object.keys(message).length;
  const profile = isProfileKey(message.profile) ? message.profile : undefined;
  if (message.profile !== undefined && !profile) return;
  const extra = profile === undefined ? 0 : 1;
  if (message.type === "create" && fields === 1 + extra) return { type: "create", profile };
  if (message.type === "join" && fields === 2 + extra && typeof message.invite === "string") {
    return { type: "join", invite: message.invite, profile };
  }
  if (message.type === "resume" && fields === 2 && typeof message.token === "string") {
    return { type: "resume", token: message.token };
  }
}

function within<T>(promise: Promise<T>, ms: number) {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Save storage timed out")), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function limit(value: number, name: string, max = 2_147_483_647) {
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new RangeError(`Use an integer from 1 to ${max} for ${name}.`);
  }
  return value;
}

function invitation() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  return Array.from(randomBytes(12), byte => alphabet[byte & 31]).join("");
}

function read(data: string): Record<string, unknown> | undefined {
  try {
    const value = JSON.parse(data);
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
  } catch {
    // Invalid frames never become commands or diagnostics.
  }
}

/** A private server owns one set of invites and resumable seats, never shared between hosts. */
export function attachRooms<State, Input, View = State, Progress = unknown>(
  server: Server,
  game: Game<State, Input> | PrivateGame<State, Input, View>,
  options: RoomOptions<State, Input, Progress> = {},
) {
  const maxRooms = limit(options.maxRooms ?? 32, "maxRooms", 1024);
  const inviteMs = limit(options.inviteMs ?? 300_000, "inviteMs");
  const reconnectMs = limit(options.reconnectMs ?? 60_000, "reconnectMs");
  const heartbeatMs = limit(options.heartbeatMs ?? 15_000, "heartbeatMs");
  const slots = limit(game.slots, "slots", 64);
  const tickMs = limit(game.tickMs, "tickMs");
  const saves = options.saves;
  if (
    saves &&
    (typeof saves.gameId !== "string" ||
      !saves.gameId.trim() ||
      typeof saves.store?.read !== "function" ||
      typeof saves.store?.write !== "function")
  ) {
    throw new TypeError("Supply a nonblank saves.gameId and a store with read and write.");
  }
  const sockets = new WebSocketServer({ server, path: "/play", maxPayload: 2048 });
  interface Room {
    invite: string;
    info(): RoomInfo;
    progress(): {
      closeCode?: number;
      players: VerificationPlayer[];
    };
    close(code?: number, reason?: string): void;
    reserve(socket: WebSocket, slot: number, presented?: string, profile?: SeatProfile<Progress>): void;
    join(socket: WebSocket, profile?: SeatProfile<Progress>): void;
  }
  const rooms = new Map<string, Room>();
  const invites = new Map<string, Room>();
  const tokens = new Map<string, { room: Room; slot: number }>();
  const writers = new Map<string, Writer>();
  let stopped = false;
  let draining = false;

  function forget(writer: Writer) {
    if (!writer.active && !writer.busy && writer.wanted === writer.persisted) writers.delete(writer.id);
  }
  async function drain(writer: Writer, store: NonNullable<typeof saves>["store"]) {
    // A synchronous store error must not run before busy is set.
    await null;
    try {
      while (writer.wanted !== undefined && writer.wanted !== writer.persisted) {
        const text = writer.wanted;
        await store.write(writer.id, text);
        writer.persisted = text;
      }
    } finally {
      writer.busy = undefined;
      forget(writer);
    }
  }
  /** Write the latest wanted text. Resolves when it is stored. Rejects with the storage error. */
  function flush(writer: Writer) {
    if (!saves || writer.busy) return writer.busy ?? Promise.resolve();
    if (writer.wanted === undefined || writer.wanted === writer.persisted) return Promise.resolve();
    writer.busy = drain(writer, saves.store);
    return writer.busy;
  }
  function retry(writer: Writer) {
    flush(writer).catch(() =>
      console.error(
        "Could not save player progress. The previous save remains. Check storage permissions and free space.",
      ),
    );
  }
  function release(profile: SeatProfile<Progress> | undefined) {
    const writer = profile && writers.get(profile.id);
    if (!writer?.active) return;
    writer.active = false;
    // Retry a failed write once more when the seat ends.
    retry(writer);
    forget(writer);
  }
  /** Prepare a profile before admission. Rejects only when storage fails or times out. */
  async function loadProfile(key?: string): Promise<SeatProfile<Progress>> {
    if (!saves) throw new Error("Saves are off.");
    if (!key) {
      const issued = createProfileKey();
      return { id: profileId(issued), issued, writable: true };
    }
    const id = profileId(key);
    const writer = writers.get(id);
    // Read only after earlier writes for this profile are complete.
    if (writer) await flush(writer);
    let text: string | undefined;
    try {
      text = await saves.store.read(id);
    } catch (error) {
      if (!(error instanceof SaveError)) throw error;
      console.error("Could not restore a saved profile. The host kept the file and will not change it.");
      return { id, writable: false };
    }
    if (text === undefined) return { id, writable: true };
    try {
      if (typeof text !== "string") throw new SaveError("corrupt", "Save is not text.");
      return { id, saved: { progress: decodeSave(text, saves.gameId, id, saves.accepts) }, writable: true };
    } catch {
      console.error("Could not restore a saved profile. The host kept the file and will not change it.");
      return { id, writable: false };
    }
  }

  function report(event: RoomEvent) {
    try {
      options.onEvent?.(event);
    } catch {
      console.error("Room event handler failed. Check the host diagnostics.");
    }
  }

  function openRoom(score?: RoomOptions<State, Input>["verifyScore"]): Room {
    const roomId = randomUUID();
    let invite = invitation();
    while (invites.has(invite)) invite = invitation();
    const deadline = performance.now() + inviteMs;
    const capture = score ? undefined : options.capture;
    // Verification playtests never read or change player saves.
    const progress = score ? undefined : saves;
    const match = createMatch(game, capture && (initial => capture(initial, roomId)), !!progress);
    const players = Array.from(
      { length: slots },
      (): Player<Progress> => ({ socket: null, token: "", deadline: Infinity, sequence: 0 }),
    );
    let epoch = 0;
    let timer: NodeJS.Timeout | undefined;
    let expiry: NodeJS.Timeout | undefined;
    let closed = false;
    let closeCode: number | undefined;
    const checks = score
      ? players.map(() => ({ joined: false, moved: false, scored: false, resumed: false }))
      : undefined;
    const observe =
      score && checks
        ? (before: State, after: State, inputs: readonly (Input | null)[]) => {
            checks.forEach((check, slot) => {
              if (inputs[slot] != null) check.moved = true;
              if (score(before, after, slot) === true) check.scored = true;
            });
          }
        : undefined;
    const open = (player: Player<Progress> | undefined) => player?.socket?.readyState === WebSocket.OPEN;
    function encoded(profile: SeatProfile<Progress>, state: State, slot: number) {
      if (!progress) return;
      const value = progress.progress(state, slot);
      try {
        return encodeSave(progress.gameId, profile.id, value);
      } catch {
        profile.writable = false;
        console.error("Stopped saving a player profile. Return JSON progress under 1 MiB.");
      }
    }
    // Compare each player's encoded progress after every step. Write only a change.
    function save(before: State, after: State) {
      players.forEach(({ profile }, slot) => {
        if (!profile?.writable) return;
        const last = profile.last ?? encoded(profile, before, slot);
        const next = profile.writable ? encoded(profile, after, slot) : undefined;
        if (next === undefined) return;
        profile.last = next;
        const writer = writers.get(profile.id);
        if (next === last || !writer) return;
        writer.wanted = next;
        retry(writer);
      });
    }
    const step = progress
      ? (before: State, after: State, inputs: readonly (Input | null)[]) => {
          observe?.(before, after, inputs);
          save(before, after);
        }
      : observe;
    function info(): RoomInfo {
      const connected = players.map(open);
      const phase = connected.every(Boolean)
        ? "playing"
        : players.some((player, i) => player.token && !connected[i])
          ? "paused"
          : "waiting";
      return { roomId, phase, connected, tick: match.tick };
    }
    const waitingForGuests = () => invites.get(invite) === room;
    function close(code = 4004, reason = "Match ended") {
      if (closed) return;
      closed = true;
      closeCode = code;
      clearInterval(timer);
      clearTimeout(expiry);
      rooms.delete(roomId);
      if (waitingForGuests()) invites.delete(invite);
      report({ ...info(), type: "closed", code });
      for (const player of players) {
        tokens.delete(player.token);
        if (player.replacement) tokens.delete(player.replacement);
        player.confirming?.close(code, reason);
        player.socket?.close(code, reason);
        release(player.profile);
      }
      match.finish();
    }
    function remaining() {
      return (
        Math.min(waitingForGuests() ? deadline : Infinity, ...players.map(p => p.deadline)) -
        performance.now()
      );
    }
    function expired() {
      if (!closed && remaining() <= 0) close(4003, "Room expired");
      return closed;
    }
    function scheduleExpiry() {
      clearTimeout(expiry);
      if (expired()) return;
      const ms = remaining();
      if (Number.isFinite(ms)) expiry = setTimeout(scheduleExpiry, Math.ceil(ms));
    }
    function publish() {
      const status = info();
      const ms = status.phase === "playing" ? Infinity : remaining();
      players.forEach(({ socket }, slot) => {
        if (socket?.readyState !== WebSocket.OPEN) return;
        // A pause can be the last frame for a minute. Recover a slow peer instead of losing that transition.
        if (socket.bufferedAmount > 65_536) {
          socket.terminate();
          return;
        }
        const frame: RoomSnapshot<State | View> = {
          type: "snapshot",
          ...status,
          ...(Number.isFinite(ms) ? { expiresInMs: Math.max(0, Math.ceil(ms)) } : {}),
          epoch,
          ...match.snapshot(slot, status.connected),
        };
        socket.send(JSON.stringify(frame));
      });
    }

    // A failing game must not end the other matches on this host.
    function run(action: () => void) {
      if (closed) return;
      try {
        action();
      } catch {
        close(1011, "Game failed");
      }
    }

    function rosterChanged() {
      epoch++;
      match.clear();
      clearInterval(timer);
      scheduleExpiry();
      if (closed) return;
      if (players.every(open)) {
        timer = setInterval(
          () =>
            run(() => {
              if (!players.every(open)) return;
              match.advance(step);
              publish();
            }),
          tickMs,
        );
      }
      publish();
    }

    function offer(socket: WebSocket, slot: number, token: string, profile?: string) {
      const seat: Seat = {
        type: "seat",
        roomId,
        slot,
        token,
        reconnectMs,
        ...(!checks && slot === 0 && slots > 1 && waitingForGuests() ? { invite } : {}),
        ...(profile ? { profile } : {}),
      };
      socket.send(JSON.stringify(seat));
    }

    // A dropped response must not strand the only copy of a rotated credential.
    // Keep at most the presented and offered keys, both on the original deadline.
    // Until the client confirms, the slot remains paused with no game access.
    function reserve(socket: WebSocket, slot: number, presented?: string, profile?: SeatProfile<Progress>) {
      if (expired()) return socket.close(4003, "Room expired");
      const player = players[slot];
      if (!player) return socket.close(4001, "Room unavailable");
      if (player.socket || player.confirming) return socket.close(4009, "Seat in use");
      // One seat per profile, so two writers never race for one save.
      const claim = progress && !presented ? profile : undefined;
      if (claim) {
        const writer = writers.get(claim.id) ?? { id: claim.id, active: false };
        if (writer.active) return socket.close(4009, "Profile in use");
        writer.active = true;
        writers.set(claim.id, writer);
        player.profile = claim;
      }
      const offered = randomBytes(32).toString("base64url");
      if (presented) {
        tokens.delete(player.token);
        if (player.replacement) tokens.delete(player.replacement);
        player.token = presented;
        player.replacement = offered;
        tokens.set(presented, { room, slot });
        tokens.set(offered, { room, slot });
      }
      player.confirming = socket;
      // Do not wait for the peer to acknowledge a close before freeing the slot.
      const abandon = () => {
        clearTimeout(timeout);
        if (player.confirming !== socket) return;
        player.confirming = undefined;
        if (claim && player.profile === claim) {
          release(claim);
          player.profile = undefined;
        }
        if (!presented && slot === 0 && !checks) close(4003, "Room expired");
      };
      const timeout = setTimeout(() => {
        socket.close(4000, "Confirmation timed out");
        abandon();
      }, 5000);
      socket.once("close", abandon);
      socket.once("message", (data, binary) => {
        if (socket.readyState !== WebSocket.OPEN || player.confirming !== socket || expired()) return;
        const message = binary ? undefined : read(data.toString());
        if (message?.type !== "ready" || Object.keys(message).length !== 1) {
          socket.close(4008, "Expected confirmation");
          return abandon();
        }
        clearTimeout(timeout);
        player.confirming = undefined;
        accept(socket, slot, offered);
      });
      offer(socket, slot, offered, claim?.issued);
      // Keep no copy of a new profile key after it leaves.
      if (claim) claim.issued = undefined;
    }

    function accept(socket: WebSocket, slot: number, offered: string) {
      if (expired()) return socket.close(4003, "Room expired");
      const player = players[slot];
      if (!player) return socket.close(4001, "Room unavailable");
      if (player.socket || player.confirming) return socket.close(4009, "Seat in use");

      const admission = player.replacement ? "resumed" : "joined";
      const check = checks?.[slot];
      if (check) {
        check.joined = true;
        if (admission === "resumed" && !waitingForGuests()) check.resumed = true;
      }
      tokens.delete(player.token);
      player.socket = socket;
      player.deadline = Infinity;
      player.sequence = 0;
      player.token = offered;
      player.replacement = undefined;
      tokens.set(player.token, { room, slot });
      if (waitingForGuests() && players.every(p => p.token)) invites.delete(invite);
      socket.on("close", () =>
        run(() => {
          if (player.socket !== socket) return;
          player.socket = null;
          player.deadline = performance.now() + reconnectMs;
          report({ ...info(), type: "disconnected", slot });
          rosterChanged();
        }),
      );
      socket.on("message", (data, binary) =>
        run(() => {
          if (binary || player.socket !== socket || socket.readyState !== WebSocket.OPEN || expired()) return;
          const message = read(data.toString());
          if (!message) return;
          const fields = Object.keys(message).length;
          if (message.type === "ping" && fields === 1) {
            if (socket.bufferedAmount <= 65536) socket.send('{"type":"pong"}');
            return;
          }
          if (message.type === "leave" && fields === 1) return close();
          if (
            message.type !== "input" ||
            fields !== 4 ||
            !("input" in message) ||
            message.epoch !== epoch ||
            !players.every(open)
          )
            return;
          const sequence = message.sequence;
          if (typeof sequence !== "number" || !Number.isSafeInteger(sequence) || sequence <= player.sequence)
            return;
          player.sequence = sequence;
          match.queue(slot, message.input);
        }),
      );
      run(() => {
        const saved = admission === "joined" ? player.profile?.saved : undefined;
        if (saved && progress && match.tick === 0) {
          match.restore(state => progress.restore(state, slot, saved.progress));
        }
        if (player.profile) player.profile.saved = undefined;
        report({ ...info(), type: admission, slot });
        rosterChanged();
      });
    }

    const room = {
      invite,
      progress() {
        // The control request can arrive before the expiry timer runs.
        expired();
        return {
          closeCode,
          players:
            checks?.map((check, slot) => ({ ...check, connected: !closed && open(players[slot]) })) ?? [],
        };
      },
      info,
      close,
      reserve,
      join: (socket: WebSocket, profile?: SeatProfile<Progress>) =>
        reserve(
          socket,
          checks || players[0]?.token ? players.findIndex(p => !p.token && !p.confirming) : -1,
          undefined,
          profile,
        ),
    };
    rooms.set(roomId, room);
    invites.set(invite, room);
    scheduleExpiry();
    return room;
  }

  const pendingPong = new WeakSet<WebSocket>();
  const heartbeat = setInterval(() => {
    for (const socket of sockets.clients) {
      if (pendingPong.has(socket)) socket.terminate();
      else if (socket.readyState === WebSocket.OPEN) {
        pendingPong.add(socket);
        socket.ping();
      }
    }
  }, heartbeatMs);
  heartbeat.unref();
  let authorized = 0;
  sockets.on("connection", (socket, request) => {
    if (!admitSocket(server, socket, request)) return;
    if (!allowed(request, options.allowRequest)) return socket.close(1008, "Access denied");
    if (request.url !== "/play") return socket.close(1008, "Use /play without a query");
    if (stopped || authorized >= maxRooms * slots + 16) return socket.close(4010, "Host busy");
    authorized++;
    socket.once("close", () => {
      authorized--;
    });
    socket.on("pong", () => pendingPong.delete(socket));
    const timeout = setTimeout(() => socket.close(4000, "Admission timed out"), 5000);
    socket.once("close", () => clearTimeout(timeout));
    socket.once("message", (data, binary) => {
      clearTimeout(timeout);
      if (socket.readyState !== WebSocket.OPEN || stopped) return;
      const request = admission(binary ? undefined : read(data.toString()));
      if (!request) return socket.close(4008, "Invalid admission");
      if (request.type === "resume") {
        // A resume restores the seat from memory. It never reads a save or takes a profile key.
        const seat = tokens.get(request.token);
        if (!seat) return socket.close(4003, "Seat unavailable");
        return seat.room.reserve(socket, seat.slot, request.token);
      }
      if (!saves) return admit(socket, request);
      // Storage runs outside the admission deadline, so bound it separately.
      within(loadProfile(request.profile), 5000).then(
        profile => {
          if (socket.readyState === WebSocket.OPEN && !stopped) admit(socket, request, profile);
        },
        () => {
          console.error("Could not read player saves. Check the save storage.");
          if (socket.readyState === WebSocket.OPEN) socket.close(4010, "Saves unavailable");
        },
      );
    });
  });

  function admit(
    socket: WebSocket,
    request: Exclude<Request, { type: "resume" }>,
    profile?: SeatProfile<Progress>,
  ) {
    if (profile && writers.get(profile.id)?.active) return socket.close(4009, "Profile in use");
    if (request.type === "create") {
      if (draining) return socket.close(4011, "New rooms paused");
      if (rooms.size >= maxRooms) return socket.close(4010, "Host busy");
      try {
        openRoom().reserve(socket, 0, undefined, profile);
      } catch {
        socket.close(1011, "Game failed");
      }
    } else {
      const room = invites.get(request.invite);
      if (!room) return socket.close(4001, "Room unavailable");
      room.join(socket, profile);
    }
  }

  function stop() {
    if (stopped) return;
    stopped = true;
    clearInterval(heartbeat);
    for (const room of rooms.values()) room.close(1001, "Server stopped");
    for (const socket of sockets.clients) socket.close(1001, "Server stopped");
  }
  server.once("close", stop);
  sockets.once("close", stop);
  return {
    sockets,
    rooms: {
      capacity: maxRooms * slots,
      /** Reserve a dedicated match for two invite holders. The caller owns cleanup. */
      verify() {
        if (!options.verifyScore || slots !== 2) return { ok: false, code: "unsupported" } as const;
        if (stopped || draining) return { ok: false, code: "draining" } as const;
        if (rooms.size >= maxRooms) return { ok: false, code: "full" } as const;
        const room = openRoom(options.verifyScore);
        return {
          ok: true,
          invite: room.invite,
          progress: room.progress,
          close: () => room.close(4012, "Verification ended"),
        } as const;
      },
      get draining() {
        return draining;
      },
      /** Pause creation while existing guests and returning players can still join. */
      setDraining(value: boolean) {
        draining = value;
      },
      list: () => Array.from(rooms.values(), room => room.info()),
      close(roomId: string) {
        const room = rooms.get(roomId);
        room?.close();
        return !!room;
      },
      stop,
    },
  };
}
