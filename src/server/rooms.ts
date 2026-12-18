import { randomBytes, randomUUID } from "node:crypto";
import type { IncomingMessage, Server } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import type { Game, PrivateGame } from "../game.ts";
import type { RoomSnapshot, Seat } from "../room.ts";
import { admitSocket } from "../server.ts";
import { createMatch, type RoomCapture } from "./match.ts";
import {
  createProfileKey,
  encodeSave,
  isProfileKey,
  isSaveGameId,
  profileId,
  readSave,
  SaveError,
  type SaveOptions,
} from "./saves.ts";

/** @internal The limit for each storage wait. Tests shorten it. */
export const storage = { ms: 5000 };

export interface RoomOptions<State, Input, Progress = unknown> {
  maxRooms?: number;
  inviteMs?: number;
  reconnectMs?: number;
  heartbeatMs?: number;
  /** A point or a win in a dedicated verification match. Never sent to players. */
  verifyScore?: (before: State, after: State, slot: number) => boolean;
  /** `start.restored` is true when the initial state holds restored saved progress. */
  capture?: (initial: State, roomId: string, start: { restored: boolean }) => RoomCapture<State, Input>;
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
  version?: 1 | 2;
  /** False after a rejected save, so the host never replaces that file. */
  writable: boolean;
  /** The encoded progress after the latest observed step. */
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
  owner?: { profile: SeatProfile<Progress>; roomId: string; live(): boolean; end(): void };
  loading?: { expired: boolean };
  persisted?: string;
  wanted?: string;
  busy?: Promise<void>;
  /** Counts completed writes, so a load can detect a write during its read. */
  generation: number;
}

/** Name a profile in logs by a short prefix of its public ID. Never log a key. */
function short(id: string) {
  return id.slice(0, 12);
}

/** Describe a storage error without full profile IDs. */
function describe(error: unknown) {
  const text = error instanceof Error ? error.message : String(error);
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
  const detail = typeof code === "string" && !text.includes(code) ? `${text} (${code})` : text;
  return detail.replace(/[a-f0-9]{64}/g, id => short(id) + "…");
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

/** Stop a wait, not the work. The caller keeps the underlying operation in order. */
function within<T>(promise: Promise<T>, ms = storage.ms) {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Save storage took more than ${ms} ms`)), ms);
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
    (!isSaveGameId(saves.gameId) ||
      typeof saves.store?.read !== "function" ||
      typeof saves.store?.write !== "function")
  ) {
    throw new TypeError(
      "Supply saves.gameId with 1–64 letters, digits, dots, hyphens or underscores and a store with read and write.",
    );
  }
  const sockets = new WebSocketServer({ server, path: "/play", maxPayload: 2048 });
  interface Room {
    roomId: string;
    invite: string;
    /** A verification room never reads or changes saves. */
    verification: boolean;
    vacant(): boolean;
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
  const writers = new Map<string, Writer<Progress>>();
  /** Final writes for ended seats. stop() waits for them. */
  const finals = new Set<Promise<void>>();
  let stopped = false;
  let stopping: Promise<void> | undefined;
  let draining = false;
  // Log at most one write failure a minute. Count the rest.
  let quietUntil = 0;
  let suppressed = 0;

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
      `Could not save player progress for profile ${short(writer.id)}: ${describe(error)}. The previous save remains. Check storage permissions and free space.${more}`,
    );
  }
  async function drain(writer: Writer<Progress>, store: NonNullable<typeof saves>["store"], gameId: string) {
    // A synchronous store error must not run before busy is set.
    await null;
    while (writer.wanted !== undefined && writer.wanted !== writer.persisted) {
      const text = writer.wanted;
      try {
        await store.write(gameId, writer.id, text);
      } catch (error) {
        if (!(error instanceof SaveError)) throw error;
        // The store refuses this save for good. Stop saving the profile in this seat.
        if (writer.owner) writer.owner.profile.writable = false;
        writer.wanted = writer.persisted;
        console.error(
          `Stopped saving profile ${short(writer.id)}: ${describe(error)}. The previous save, if any, remains.`,
        );
        return;
      }
      writer.persisted = text;
      writer.generation++;
    }
  }
  /**
   * Write the latest wanted text. Resolves when it is stored. Rejects with the storage error.
   * Only one drain runs per profile. Callers bound their wait with within().
   */
  function flush(writer: Writer<Progress>) {
    if (!saves) return Promise.resolve();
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
    const final = within(flush(writer)).catch(error => {
      writeFailed(writer, error);
      drop(writer);
    });
    finals.add(final);
    void final.finally(() => finals.delete(final));
    forget(writer);
  }
  /** Read and check one save. A rejected save admits the player without progress and is never written. */
  async function readProfile(writer: Writer<Progress>): Promise<SeatProfile<Progress>> {
    if (!saves) throw new Error("Saves are off.");
    const { id } = writer;
    for (let attempt = 0; ; attempt++) {
      // Read only after earlier writes for this profile are complete.
      await flush(writer);
      const generation = writer.generation;
      let profile: SeatProfile<Progress>;
      try {
        const text = await saves.store.read(saves.gameId, id);
        if (text === undefined) profile = { id, writable: true, generation };
        else {
          if (typeof text !== "string") throw new SaveError("corrupt", "Save is not text.");
          const { progress, version } = readSave(text, saves.gameId, id, saves.accepts);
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
    const match = createMatch(
      game,
      capture && ((initial, start) => capture(initial, roomId, start)),
      !!progress,
    );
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
      try {
        return encodeSave(progress.gameId, profile.id, progress.progress(state, slot), profile.version);
      } catch (error) {
        // A faulty progress function stops saves for this seat, never the match.
        profile.writable = false;
        console.error(
          `Stopped saving profile ${short(profile.id)}: ${describe(error)}. Return JSON progress under 1 MiB from progress().`,
        );
      }
    }
    // Compare each player's encoded progress after every step. Write only a change.
    function save(before: State, after: State) {
      players.forEach(({ profile }, slot) => {
        if (!profile?.writable) return;
        const writer = writers.get(profile.id);
        if (writer?.owner?.profile !== profile) return;
        const last = profile.last ?? encoded(profile, before, slot);
        const next = profile.writable ? encoded(profile, after, slot) : undefined;
        if (next === undefined) return;
        profile.last = next;
        if (next === last) return;
        writer.wanted = next;
        // A running drain writes the latest text next.
        if (!writer.busy) retry(writer);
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
    const waitingForGuests = (): boolean => invites.get(invite) === room;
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
        // A late close event from a closed room must not release a newer seat's claim.
        player.confirming = undefined;
        release(player.profile);
        player.profile = undefined;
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
          ack: players[slot]?.sequence ?? 0,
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
        const owner = writer(claim.id);
        if (owner.owner || owner.loading) return socket.close(4009, "Profile in use");
        if (
          claim.generation !== undefined &&
          (claim.generation !== owner.generation || owner.busy || owner.wanted !== owner.persisted)
        ) {
          // A write landed or started after the read. Refuse rather than restore old progress.
          forget(owner);
          return socket.close(4013, "Saves unavailable");
        }
        owner.owner = {
          profile: claim,
          roomId,
          live: () => player.profile === claim && (open(player) || !!player.confirming),
          end: () => close(4004, "Match ended"),
        };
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
        const profile = player.profile;
        const saved = admission === "joined" ? profile?.saved : undefined;
        if (profile && saved && progress) {
          profile.saved = undefined;
          try {
            if (match.tick !== 0) throw new Error("The match started before the player joined.");
            match.restore(state => progress.restore(state, slot, saved.progress));
          } catch (error) {
            // Without its progress, this seat must never overwrite the save.
            profile.writable = false;
            console.error(
              `Could not restore saved profile ${short(profile.id)}: ${describe(error)}. The player joined without saved progress. The host will not change the save.`,
            );
          }
        }
        report({ ...info(), type: admission, slot });
        rosterChanged();
      });
    }

    const room = {
      roomId,
      invite,
      verification: !!checks,
      vacant: (): boolean =>
        !closed &&
        waitingForGuests() &&
        (!!checks || !!players[0]?.token) &&
        players.some(p => !p.token && !p.confirming),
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
      // Refuse an invalid request before any storage access.
      const refused = refuse(request);
      if (refused) return socket.close(...refused);
      const room = request.type === "join" ? invites.get(request.invite) : undefined;
      // Verification playtests never read or change player saves.
      if (room?.verification) return room.join(socket);
      if (!request.profile) {
        const issued = createProfileKey();
        return admit(socket, request, { id: profileId(issued), issued, writable: true });
      }
      const profile = writer(profileId(request.profile));
      if (profile.loading) {
        forget(profile);
        // An expired load still holds the profile until storage answers.
        return profile.loading.expired
          ? socket.close(4013, "Saves unavailable")
          : socket.close(4009, "Profile in use");
      }
      if (occupied(profile, request)) return socket.close(4009, "Profile in use");
      const lease = { expired: false };
      profile.loading = lease;
      const unlock = () => {
        if (profile.loading !== lease) return;
        profile.loading = undefined;
        // A failed load also drops text that an ended seat could not write.
        drop(profile);
      };
      const loaded = readProfile(profile);
      // Keep the lease until the storage answers, so one profile never has two reads.
      // A read in time passes the lease to admit() below.
      loaded.then(() => {
        if (lease.expired) unlock();
      }, unlock);
      // Storage runs outside the admission deadline, so bound it separately. The limit covers the flush too.
      within(loaded).then(
        seat => {
          const waiting = socket.readyState === WebSocket.OPEN && !stopped;
          let refused: [number, string] | undefined;
          if (waiting && occupied(profile, request)) refused = [4009, "Profile in use"];
          else if (waiting) {
            // The player left that seat without a live connection. End that match only after
            // a successful read. The read flushed its writes. The lease keeps this writer.
            profile.owner?.end();
            refused = refuse(request);
          }
          if (profile.loading === lease) profile.loading = undefined;
          if (refused) socket.close(...refused);
          else if (waiting) admit(socket, request, seat);
          forget(profile);
        },
        error => {
          lease.expired = true;
          console.error(
            `Could not read player saves for profile ${short(profile.id)}: ${describe(error)}. Check the save storage.`,
          );
          if (socket.readyState === WebSocket.OPEN) socket.close(4013, "Saves unavailable");
        },
      );
    });
  });

  /**
   * A profile holds one seat. A live seat keeps it. An absent seat keeps it against a join to
   * its own room, because that player should resume the seat.
   */
  function occupied(profile: Writer<Progress>, request: Exclude<Request, { type: "resume" }>) {
    const owner = profile.owner;
    if (!owner) return false;
    if (owner.live()) return true;
    return request.type === "join" && invites.get(request.invite)?.roomId === owner.roomId;
  }

  /** Check room limits before a save read. The admission checks again after the read. */
  function refuse(request: Exclude<Request, { type: "resume" }>): [number, string] | undefined {
    if (request.type === "create") {
      if (draining) return [4011, "New rooms paused"];
      if (rooms.size >= maxRooms) return [4010, "Host busy"];
      return;
    }
    if (!invites.get(request.invite)?.vacant()) return [4001, "Room unavailable"];
  }

  function admit(
    socket: WebSocket,
    request: Exclude<Request, { type: "resume" }>,
    profile?: SeatProfile<Progress>,
  ) {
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

  /** Resolves after the final save writes finish or time out and the store closes. Never rejects. */
  function stop() {
    if (stopping) return stopping;
    stopped = true;
    clearInterval(heartbeat);
    for (const room of rooms.values()) room.close(1001, "Server stopped");
    for (const socket of sockets.clients) socket.close(1001, "Server stopped");
    stopping = (async () => {
      await Promise.allSettled(finals);
      try {
        await within(saves?.store.close?.() ?? Promise.resolve());
      } catch (error) {
        console.error(`Could not close the save store: ${describe(error)}.`);
      }
    })();
    return stopping;
  }
  server.once("close", stop);
  sockets.once("close", stop);
  return {
    sockets,
    rooms: {
      capacity: maxRooms * slots,
      /** Reserve a dedicated match for two invite holders. It never reads or writes saves. The caller owns cleanup. */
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
