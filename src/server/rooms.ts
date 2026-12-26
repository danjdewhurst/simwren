import { randomBytes, randomUUID } from "node:crypto";
import type { IncomingMessage, Server } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import type { Game, PrivateGame, Rules } from "../game.ts";
import { maxRoomMessageBytes, tooLarge } from "../limits.ts";
import type { RoomSnapshot, Seat } from "../room.ts";
import { admitSocket, limitMessages, maxFragments } from "../server.ts";
import { checkBatch, decode, roomTimer, createMatch, type RoomCapture, snapshotEncoder } from "./match.ts";
import { createProfiles, describe, type SeatProfile } from "./profiles.ts";
import { type Checkpoint, fingerprint, openRecovery, type RoomRecovery } from "./recovery.ts";
import { isProfileKey, publishedSaves, type SaveOptions } from "./saves.ts";

export interface RoomOptions<State, Input, Progress = unknown> {
  /** Start with one player. Apply each seat transition before its first projection. */
  roster?: (state: State, slot: number, change: "joined" | "resumed" | "disconnected", tick: number) => State;
  /** Version 1 entity deltas for projected views. Requires a paired client. */
  partial?: boolean;
  maxRooms?: number;
  inviteMs?: number;
  reconnectMs?: number;
  heartbeatMs?: number;
  /** A point or a win in a dedicated verification match. Never sent to players. */
  verifyScore?: (before: State, after: State, slot: number) => boolean;
  /** `start.restored` is true when the initial state holds restored saved progress. */
  capture?: (
    initial: State,
    roomId: string,
    start: { restored: boolean; recovery?: { tick: number; segmentId: string } },
  ) => RoomCapture<State, Input>;
  /** Optional host policy for upgrades and, with createRoomHost, public assets. */
  allowRequest?: (request: IncomingMessage) => boolean;
  /** Observe roster changes and cleanup without access to game state or credentials. */
  onEvent?: (event: RoomEvent) => void;
  /** Recover full private matches from a dedicated SQLite file. Exclusive with player saves. */
  recovery?: RoomRecovery<State>;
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
  /** Vacate the seat of this socket. */
  left?: () => void;
  token: string;
  replacement?: string;
  confirming?: WebSocket;
  deadline: number;
  sequence: number;
  profile?: SeatProfile<Progress>;
  /** Only roster frames carry this. It never enters the state, events, captures or storage. */
  name?: string;
}

type Request =
  | { type: "create"; profile?: string; name?: string }
  | { type: "join"; invite: string; profile?: string; name?: string }
  | { type: "resume"; token: string };

/** A connected player must answer within this time when another connection presents the seat's token or profile key. */
const replyMs = 2000;

/** @internal These hosts read player saves but never write one. Only the deploy startup check adds a host. */
export const discardsSaves = new WeakSet<Server>();
/** @internal Identify hosts that cannot run as stateless publishing candidates. */
export const hostPersistence = new WeakMap<Server, boolean | (() => Promise<void>)>();

/** Outside batch mode, a seat holds this many inputs during a commit. Each queued tick can add one more. */
const heldInputs = 64;

const nameLength = 20;
const shorten = (text: string, length: number) => Array.from(text).slice(0, length).join("").trimEnd();

/** Other players see this name, so keep no invisible or direction characters and no tall stack of accents. */
function cleanName(text: string) {
  const name = text
    .replace(/[^\S\uFEFF]|\u2800/g, " ")
    .replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Default_Ignorable_Code_Point}]/gu, "")
    .normalize("NFC")
    .replace(/([\p{Mn}\p{Me}]{3})[\p{Mn}\p{Me}]+/gu, "$1")
    .replace(/ +/g, " ")
    // An accent at the start would join the text before the name.
    .replace(/^[ \p{M}]+/u, "");
  return shorten(name, nameLength);
}

function admission(message: Record<string, unknown> | undefined): Request | undefined {
  if (!message) return;
  const fields = Object.keys(message).length;
  const profile = isProfileKey(message.profile) ? message.profile : undefined;
  if (message.profile !== undefined && !profile) return;
  const { name } = message;
  if (name !== undefined && (typeof name !== "string" || name.length > 80)) return;
  const extra = (profile === undefined ? 0 : 1) + (name === undefined ? 0 : 1);
  if (message.type === "create" && fields === 1 + extra) return { type: "create", profile, name };
  if (message.type === "join" && fields === 2 + extra && typeof message.invite === "string") {
    return { type: "join", invite: message.invite, profile, name };
  }
  if (message.type === "resume" && fields === 2 && typeof message.token === "string") {
    return { type: "resume", token: message.token };
  }
}

function limit(value: number, name: string, max = 2_147_483_647) {
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new RangeError(`Use an integer from 1 to ${max} for ${name}.`);
  }
  return value;
}

/** @internal The game has settings that no private room can run. */
export class RoomSettingsError extends RangeError {}

/** @internal Check the game settings that a private host needs. A project check calls this too. */
export function roomSettings<State, Input>(game: Rules<State, Input>) {
  try {
    checkBatch(game);
    const slots = limit(game.slots, "slots", 64);
    if (!game.cadence) limit(game.tickMs, "tickMs");
    return { slots, cadence: roomTimer(game) };
  } catch (cause) {
    throw new RoomSettingsError(cause instanceof Error ? cause.message : String(cause), { cause });
  }
}

function invitation(used: { has(code: string): boolean }) {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code: string;
  do code = Array.from(randomBytes(12), byte => alphabet[byte & 31]).join("");
  while (used.has(code));
  return code;
}

function read(data: string): Record<string, unknown> | undefined {
  try {
    const value = decode(data);
    if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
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
  return attachManagedRooms(server, game, options);
}

interface Combined<State> {
  restored: Checkpoint<State>[];
  write(record: Checkpoint<State>): Promise<void>;
  remove(roomId: string): Promise<void>;
  close(): Promise<void>;
}

export function attachManagedRooms<State, Input, View, Progress>(
  server: Server,
  game: Game<State, Input> | PrivateGame<State, Input, View>,
  options: RoomOptions<State, Input, Progress>,
  combined?: Combined<State>,
) {
  const transactions = new Set<Promise<void>>();
  const maxRooms = limit(options.maxRooms ?? 32, "maxRooms", 1024);
  const inviteMs = limit(options.inviteMs ?? 300_000, "inviteMs");
  const reconnectMs = limit(options.reconnectMs ?? 60_000, "reconnectMs");
  const heartbeatMs = limit(options.heartbeatMs ?? 15_000, "heartbeatMs");
  const { slots, cadence } = roomSettings(game);
  const saves = options.saves;
  hostPersistence.set(
    server,
    combined || options.recovery ? true : saves ? (publishedSaves(saves) ?? true) : false,
  );
  if (options.roster && (saves || options.recovery || options.capture))
    throw new Error("Use a roster-aware event log instead of fixed-roster saves, recovery or capture.");
  if (saves && options.recovery)
    throw new Error("Use createPersistentRoomHost to commit player saves and room recovery together.");
  const recovery = combined ?? (options.recovery && openRecovery(options.recovery, slots, maxRooms));
  const profiles = saves && createProfiles(saves);
  const sockets = new WebSocketServer({
    server,
    path: "/play",
    maxPayload: maxRoomMessageBytes,
    maxFragments,
  });
  interface Room {
    roomId: string;
    invite: string;
    /** A verification room never reads or changes saves. */
    verification: boolean;
    expired(): boolean;
    guestSlot(): number;
    /** Free each seat whose connection has started to close. */
    vacate(): void;
    reserveGuest(socket: WebSocket, slot: number, profile: SeatProfile<Progress>): void;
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
  /** Names of new players. A seat takes one only after its player confirms. */
  const names = new WeakMap<WebSocket, string>();
  // If a database write fails, the lobby must keep its token until restart.
  const retryAfterRestart = new Map<string, number>();
  let stopped = false;
  let stopping: Promise<void> | undefined;
  let draining = false;
  function report(event: RoomEvent) {
    try {
      options.onEvent?.(event);
    } catch {
      console.error("Room event handler failed. Check the host diagnostics.");
    }
  }

  // Keep this apart from pendingPong, or a heartbeat soon after the ping would drop a live player.
  const checking = new WeakSet<WebSocket>();
  function checkLive(socket: WebSocket | null) {
    if (socket?.readyState !== WebSocket.OPEN || checking.has(socket)) return;
    checking.add(socket);
    let unread: NodeJS.Immediate | undefined;
    const timeout = setTimeout(() => {
      // After a stall, a pong can still be unread. Read the sockets once before the decision.
      unread = setImmediate(() => socket.terminate());
    }, replyMs);
    // An answer cancels only its own check, even if it arrives in that last read.
    const settle = () => {
      clearTimeout(timeout);
      clearImmediate(unread);
      checking.delete(socket);
      socket.off("pong", settle);
      socket.off("close", settle);
    };
    socket.on("pong", settle);
    socket.on("close", settle);
    socket.ping();
  }

  // Run game initialization before ending an absent player's match. Do not allocate
  // an invite, a timer or room capacity until the transfer commits.
  function prepareMatch(score?: RoomOptions<State, Input>["verifyScore"], saved?: Checkpoint<State>) {
    const roomId = saved?.roomId ?? randomUUID();
    const capture = score ? undefined : options.capture;
    // Verification playtests never read or change player saves.
    const progress = score ? undefined : profiles;
    const match = createMatch(
      game,
      capture &&
        ((initial, start) =>
          capture(
            initial,
            roomId,
            saved ? { ...start, recovery: { tick: saved.tick, segmentId: randomUUID() } } : start,
          )),
      !!progress,
      saved,
    );
    return { roomId, match, score, progress, saved };
  }

  function openRoom({ roomId, match, score, progress, saved } = prepareMatch()): Room {
    // A verification room waits for both seats. The rules still learn of each change through options.roster.
    const roster = score ? undefined : options.roster;
    let started = false;
    let invite = invitation(invites);
    const deadline = performance.now() + inviteMs;
    const players = Array.from(
      { length: slots },
      (): Player<Progress> => ({ socket: null, token: "", deadline: Infinity, sequence: 0 }),
    );
    const streams = options.partial ? players.map(() => partialStream()) : undefined;
    let epoch = saved ? saved.epoch + 1 : 0;
    const journal = score ? undefined : recovery;
    const atomic = score ? undefined : combined;
    /** False until every seat has a live connection at the same time. Other kinds of room skip that wait. */
    let filled = !!(saved || roster || score);
    /** Until then a guest seat can go to a new player. A host with saves or recovery keeps each seat for its owner. */
    const releasable = () => !filled && !progress && !journal;
    let committed = saved?.seats;
    let attempted: Checkpoint<State>["seats"] | undefined;
    let committedTick = match.tick;
    let storageFailed = false;
    let busy = false;
    let closing = false;
    let owed = 0;
    let batchWindow = 0;
    const deferred: (() => void)[] = [];
    /** The room closes and new rooms pause until a restart, so the log must name the cause. */
    function failed(work: string, error: unknown) {
      storageFailed = true;
      draining = true;
      console.error(
        `Room storage failed to ${work} of room ${roomId}: ${describe(error)}. New rooms are paused. Check the state, record size and storage before restart.`,
      );
    }
    // Serialize roster changes, confirmations and closure behind the current commit.
    function hold(work: string, operation: () => Promise<void>, success: () => void, failure: () => void) {
      busy = true;
      const task = Promise.resolve()
        .then(operation)
        .then(
          () => {
            busy = false;
            run(success);
          },
          error => {
            busy = false;
            failed(work, error);
            failure();
          },
        )
        .finally(() => {
          transactions.delete(task);
          while (!busy && deferred.length) deferred.shift()?.();
        });
      transactions.add(task);
    }
    function checkpoint(done: () => void = () => {}, next: { state: State; tick: number } = match) {
      // An incomplete match never writes a record. An absent creator would lose the rest of the invite time.
      if (!journal || !filled || !players.every(player => player.token)) return done();
      const wall = Date.now();
      const now = performance.now();
      const work = `write tick ${next.tick}`;
      try {
        const record = {
          roomId,
          state: next.state,
          tick: next.tick,
          epoch,
          seats: players.map(player => ({
            token: player.token,
            ...(atomic ? { profile: player.profile?.id, version: player.profile?.version ?? 1 } : {}),
            ...(player.replacement ? { replacement: player.replacement } : {}),
            expires: wall + Math.ceil(Math.min(reconnectMs, player.deadline - now)),
          })),
        };
        if (atomic) {
          attempted = record.seats;
          hold(
            work,
            () => atomic.write(record),
            () => {
              attempted = undefined;
              committed = record.seats;
              committedTick = record.tick;
              done();
            },
            () => close(1012, "Room storage failed"),
          );
          return;
        }
        journal.write(record);
        committed = record.seats;
        committedTick = record.tick;
      } catch (error) {
        // Keep the last committed record. Never delete it on a failed replacement.
        failed(work, error);
        throw new Error("Room storage failed");
      }
      done();
    }
    let stopTimer: (() => void) | undefined;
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
    const step = progress
      ? (before: State, after: State) => {
          if (!discardsSaves.has(server)) progress.save(players, before, after);
        }
      : observe;
    const active = () => (roster ? players.some(open) : players.every(open));
    function info(): RoomInfo {
      const connected = players.map(open);
      const phase = active()
        ? "playing"
        : filled && players.some((player, i) => player.token && !connected[i])
          ? "paused"
          : "waiting";
      return { roomId, phase, connected, tick: storageFailed ? committedTick : match.tick };
    }
    const waitingForGuests = (): boolean => invites.get(invite) === room;
    function close(code = 4004, reason = "Match ended", transfer?: () => void) {
      if (closed) return;
      if (busy) {
        if (!closing) {
          closing = true;
          deferred.push(() => {
            closing = false;
            close(code, reason, transfer);
          });
        }
        return;
      }
      if (atomic && committed && !storageFailed) {
        closing = true;
        stopTimer?.();
        clearTimeout(expiry);
        const finish = () => finishClose(code, reason, transfer);
        if (code === 1001) checkpoint(finish);
        else
          hold(
            "remove the record",
            () => atomic.remove(roomId),
            finish,
            () => finishClose(1012, "Room storage failed"),
          );
        return;
      }
      finishClose(code, reason, transfer);
    }
    function finishClose(code: number, reason: string, transfer?: () => void) {
      closed = true;
      if (!atomic && committed && journal && !storageFailed) {
        try {
          if (code === 1001) checkpoint();
          else journal.remove(roomId);
        } catch (error) {
          // checkpoint() reports its own failure.
          if (!storageFailed)
            console.error(
              `Room storage failed to remove the record of room ${roomId}: ${describe(error)}. Inspect the recovery database before restart.`,
            );
        }
      }
      if (storageFailed && !stopped) {
        // A lost reply can mean either record is durable. Never grant access on this host.
        for (const seat of [...(committed ?? []), ...(attempted ?? [])]) {
          for (const key of [seat.token, seat.replacement]) {
            if (key) retryAfterRestart.set(key, Math.max(seat.expires, retryAfterRestart.get(key) ?? 0));
          }
        }
      }
      closeCode = code;
      stopTimer?.();
      clearTimeout(expiry);
      rooms.delete(roomId);
      if (waitingForGuests()) invites.delete(invite);
      const event = { ...info(), type: "closed", code } as const;
      // Commit the new seat before socket cleanup, close handlers or capture hooks
      // can take capacity or run past the destination's deadline.
      transfer?.();
      report(event);
      for (const player of players) {
        tokens.delete(player.token);
        if (player.replacement) tokens.delete(player.replacement);
        player.confirming?.close(code, reason);
        player.socket?.close(code, reason);
        // A late close event from a closed room must not release a newer seat's claim.
        player.confirming = undefined;
        if (!atomic || !storageFailed) progress?.release(player.profile);
        player.profile = undefined;
      }
      match.finish();
    }
    // A peer can start to close and never finish. Its close event then comes only after a long timeout.
    function vacate(player: Player<Progress> | undefined) {
      if (player?.socket && !open(player)) player.left?.();
    }
    /** Take the seat from its player. The next guest can have it while the invite lasts. */
    function release(player: Player<Progress>) {
      tokens.delete(player.token);
      if (player.replacement) tokens.delete(player.replacement);
      player.confirming?.close(4003, "Seat expired");
      player.confirming = undefined;
      player.replacement = undefined;
      player.name = undefined;
      player.token = "";
      player.deadline = Infinity;
    }
    /** Take the seat of another player, also a reserved one. The old invite must not bring that player back. */
    function remove(host: WebSocket, slot: number) {
      const player = players[slot];
      if (!player?.token) return;
      const { socket } = player;
      player.socket = null;
      player.left = undefined;
      for (const connection of [socket, player.confirming]) connection?.close(4014, "Removed");
      release(player);
      if (waitingForGuests()) {
        const fresh = invitation(invites);
        invites.delete(invite);
        invite = fresh;
        invites.set(invite, room);
        // A guest who still has to confirm came with the old invite.
        for (const guest of players) if (!guest.token) guest.confirming?.close(4001, "Invite retired");
        host.send(JSON.stringify({ type: "invite", invite }));
      }
      if (socket) return rosterChanged({ ...info(), type: "disconnected", slot });
      // The game already knows that this player is absent.
      match.clear();
      epoch++;
      publish();
    }
    function remaining(now = performance.now()) {
      return Math.min(waitingForGuests() ? deadline : Infinity, ...players.map(p => p.deadline)) - now;
    }
    function expired() {
      if (roster && started && !closed) {
        const now = performance.now();
        if (now >= deadline && waitingForGuests()) {
          invites.delete(invite);
          for (const player of players) {
            if (!player.token) player.confirming?.close(4003, "Invite expired");
          }
        }
        const absent = players.filter(player => now >= player.deadline);
        const named = absent.some(player => player.name);
        absent.forEach(release);
        if (!players.some(player => player.token)) close(4003, "Room expired");
        else if (named) {
          // The other players must drop the old name before anyone else has the seat.
          match.clear();
          epoch++;
          run(publish);
        }
        return closed;
      }
      // Read the clock once. A guest deadline that passes during this check waits for the next one.
      const now = performance.now();
      if (!closed && releasable() && now < deadline) {
        const absent = players.filter(player => now >= player.deadline);
        if (absent.length) {
          absent.forEach(release);
          epoch++;
          run(publish);
        }
        return closed;
      }
      if (!closed && !closing && remaining(now) <= 0) close(4003, "Room expired");
      return closed || closing;
    }
    function scheduleExpiry() {
      clearTimeout(expiry);
      if (expired()) return;
      const ms = remaining();
      if (Number.isFinite(ms)) expiry = setTimeout(scheduleExpiry, Math.ceil(ms));
    }
    function publishStep() {
      const due = cadence.due(match.tick, match.state);
      if (due || streams) publish(undefined, true, due);
    }
    function publish(event?: RoomEvent, periodic = false, deliver = true) {
      if (closed || closing) return;
      if (event)
        return checkpoint(() => {
          report(event);
          publish();
        });
      // A socket can close during a commit. Journal the step for every seat but wait for the roster frame to send.
      if (atomic && players.some(player => player.socket && !open(player))) {
        // No step runs in a waiting or paused match, so free the closing seat here. That sends the roster frame.
        if (!periodic) return players.forEach(vacate);
        if (!streams) return;
        deliver = false;
      }
      const status = info();
      // An absent guest does not end a waiting room, so show the time that the invite has left.
      const ms =
        status.phase === "playing" ? Infinity : releasable() ? deadline - performance.now() : remaining();
      // The client keeps the names until the next epoch.
      const names =
        !periodic && players.some(player => player.name)
          ? players.map(player => player.name ?? null)
          : undefined;
      const encode = snapshotEncoder(game);
      players.forEach(({ socket }, slot) => {
        if (!socket || (socket.readyState !== WebSocket.OPEN && !(atomic && periodic))) return;
        // A pause can be the last frame for a minute. Recover a slow peer instead of losing that transition.
        const stream = streams?.[slot];
        if (!stream && socket.bufferedAmount > 65_536) {
          socket.terminate();
          return;
        }
        const frame: RoomSnapshot<State | View> = {
          type: "snapshot",
          ...status,
          ...(roster
            ? { rosterV1: waitingForGuests() ? Math.max(0, Math.ceil(deadline - performance.now())) : 0 }
            : {}),
          ...(Number.isFinite(ms) ? { expiresInMs: Math.max(0, Math.ceil(ms)) } : {}),
          epoch,
          ...match.snapshot(slot, status.connected),
          ack: players[slot]?.sequence ?? 0,
          ...(names ? { names } : {}),
        };
        if (!stream) {
          socket.send(encode(frame));
          return;
        }
        const data = stream.encode(
          frame,
          socket.bufferedAmount,
          periodic,
          deliver,
          !atomic || players.every(open),
        );
        if (data === false) socket.terminate();
        else if (data) socket.send(data);
      });
    }

    // A failing game must not end the other matches on this host.
    function run(action: () => void) {
      if (closed) return;
      try {
        action();
      } catch {
        if (storageFailed) close(1012, "Room storage failed");
        else close(1011, "Game failed");
      }
    }

    function rosterChanged(event: RoomEvent) {
      const transition = options.roster;
      if (transition && event.type !== "closed") {
        // Retain private events for resume only. A replacement owns a new journal.
        if (streams && event.type === "joined") streams[event.slot] = partialStream();
        started = true;
        match.clear(event.slot, (state, slot) => transition(state, slot, event.type, match.tick));
      }
      if (!journal) report(event);
      match.clear();
      if (!roster || !active()) {
        stopTimer?.();
        stopTimer = undefined;
      }
      scheduleExpiry();
      if (closed || closing) return;
      // The expiry can publish a released seat, and each publication needs its own epoch.
      epoch++;
      if (!stopTimer && active()) {
        function advance() {
          run(() => {
            if (closing) return;
            players.forEach(vacate);
            if (closed || closing || !active()) return;
            if (busy) {
              // Serialize catch-up steps with roster and input events, up to one bounded backlog.
              if (owed < cadence.backlog) {
                const scheduledEpoch = epoch;
                owed++;
                batchWindow++;
                deferred.push(() => {
                  owed--;
                  if (scheduledEpoch === epoch) advance();
                });
              }
              return;
            }
            if (atomic) {
              match.begin();
              if (closed || closing || busy) return;
              const next = match.prepare();
              if (!next || closed || closing || busy) return;
              return checkpoint(() => {
                next.commit();
                publishStep();
              }, next);
            }
            // The observer runs after the step but before capture records the frame.
            match.advance(journal ? () => checkpoint() : step);
            publishStep();
          });
        }
        stopTimer = cadence.start(advance);
      }
      publish(journal ? event : undefined);
    }

    function offer(socket: WebSocket, slot: number, token: string, profile?: string, journalV1?: unknown) {
      const seat: Seat = {
        type: "seat",
        roomId,
        slot,
        token,
        reconnectMs,
        ...(!checks && slot === 0 && slots > 1 && waitingForGuests() ? { invite } : {}),
        ...(profile ? { profile } : {}),
      };
      socket.send(JSON.stringify({ ...seat, journalV1 }));
    }

    // A dropped response must not strand the only copy of a rotated credential.
    // Keep at most the presented and offered keys, both on the original deadline.
    // Until the client confirms, the slot remains paused with no game access.
    function reserve(socket: WebSocket, slot: number, presented?: string, profile?: SeatProfile<Progress>) {
      if (atomic && closing && presented) return socket.close(4010, "Room closure pending");
      if (presented) vacate(players[slot]);
      if (expired()) return socket.close(4003, "Room expired");
      const player = players[slot];
      if (roster && started && !presented && (!waitingForGuests() || performance.now() >= deadline))
        return socket.close(4003, "Invite expired");
      if (presented && !tokens.has(presented)) return socket.close(4003, "Seat unavailable");
      if (!player) return socket.close(4001, "Room unavailable");
      if (player.socket || player.confirming) {
        // Only the seat's own token, or its profile key in load(), can question its connection. The next attempt gets a lost seat.
        if (presented) checkLive(player.socket);
        return socket.close(4009, "Seat in use");
      }
      if (busy && presented) {
        if (deferred.length - owed >= slots * 3) return socket.close(4010, "Host busy");
        deferred.push(() => {
          if (socket.readyState !== WebSocket.OPEN) return;
          if (storageFailed) return socket.close(1012, "Room storage failed");
          if (tokens.get(presented)?.room !== room) return socket.close(4003, "Seat unavailable");
          reserve(socket, slot, presented, profile);
        });
        return;
      }
      confirm(socket, slot, player, presented, profile);
    }

    function confirm(
      socket: WebSocket,
      slot: number,
      player: Player<Progress>,
      presented?: string,
      profile?: SeatProfile<Progress>,
    ) {
      // One seat per profile, so two writers never race for one save.
      const claim = progress && !presented ? profile : undefined;
      if (atomic && claim && !claim.writable) {
        rejectProfile(socket, "unavailable");
        if (slot === 0) close(4013, "Saves unavailable");
        return;
      }
      if (claim && progress) {
        const failure = progress.claimSeat({
          profile: claim,
          roomId,
          live: () => !!atomic || (player.profile === claim && (open(player) || !!player.confirming)),
          check: () => checkLive(player.socket),
          end: transfer =>
            close(4004, "Match ended", () => {
              progress.release(claim);
              player.profile = undefined;
              transfer();
            }),
        });
        if (failure) return rejectProfile(socket, failure);
        player.profile = claim;
      }
      const offered = randomBytes(32).toString("base64url");
      if (presented) {
        tokens.delete(player.token);
        if (player.replacement) tokens.delete(player.replacement);
        player.token = presented;
        player.replacement = fingerprint(offered);
        tokens.set(presented, { room, slot });
        tokens.set(player.replacement, { room, slot });
        if (atomic) {
          player.confirming = socket;
          return checkpoint(() => {
            if (socket.readyState !== WebSocket.OPEN) {
              player.confirming = undefined;
              return;
            }
            handshake(socket, slot, player, presented, offered, claim);
          });
        }
        try {
          checkpoint();
        } catch {
          close(1012, "Room storage failed");
          return socket.close(1012, "Room storage failed");
        }
      }
      handshake(socket, slot, player, presented, offered, claim);
    }
    function handshake(
      socket: WebSocket,
      slot: number,
      player: Player<Progress>,
      presented: string | undefined,
      offered: string,
      claim?: SeatProfile<Progress>,
    ) {
      player.confirming = socket;
      // Do not wait for the peer to acknowledge a close before freeing the slot.
      const abandon = () => {
        clearTimeout(timeout);
        if (player.confirming !== socket) return;
        player.confirming = undefined;
        if (claim && player.profile === claim) {
          progress?.release(claim);
          player.profile = undefined;
        }
        if (!presented && slot === 0 && !checks && !started) close(4003, "Room expired");
      };
      const timeout = setTimeout(() => {
        socket.close(4000, "Confirmation timed out");
        abandon();
      }, 5000);
      // Drain a large journal before activation, under the original confirmation and seat deadlines.
      const stream = presented ? streams?.[slot] : undefined;
      const journal = stream?.resumeJournal();
      socket.once("close", abandon);
      socket.once("message", (data, binary) => {
        if (socket.readyState !== WebSocket.OPEN || expired() || player.confirming !== socket) return;
        if (roster && started && !presented && (!waitingForGuests() || performance.now() >= deadline))
          return socket.close(4003, "Invite expired");
        const message = binary ? undefined : read(data.toString());
        if (
          message?.type !== "ready" ||
          Object.keys(message).length !== (journal ? 2 : 1) ||
          (journal && message.receivedV1 !== journal.tick)
        ) {
          socket.close(4008, "Expected confirmation");
          return abandon();
        }
        clearTimeout(timeout);
        const ready = () => {
          // Check while the seat still names this socket, so a release here also ends this offer.
          if (!roster && expired()) return socket.close(4003, "Room expired");
          if (player.confirming !== socket || socket.readyState !== WebSocket.OPEN) return;
          if (journal) stream?.acknowledge(journal.tick);
          player.confirming = undefined;
          accept(socket, slot, offered);
        };
        if (busy) deferred.push(ready);
        else ready();
      });
      offer(socket, slot, offered, claim?.issued, journal);
      // Keep no copy of a new profile key after it leaves.
      if (claim) claim.issued = undefined;
    }

    /** Number a name that another seat has or shows by default, or that reads as the mark of the player's own seat. */
    function seatName(name: string | undefined, slot: number) {
      if (!name) return;
      const taken = new Set(
        players.flatMap((other, i) => (i === slot ? [] : [other.name?.toLowerCase(), `player ${i + 1}`])),
      );
      const used = (text: string) => taken.has(text) || text === "you" || text.endsWith("(you)");
      let free = name;
      for (let n = 2; used(free.toLowerCase()); n++) {
        const suffix = ` ${n}`;
        free = shorten(name, nameLength - suffix.length) + suffix;
      }
      return free;
    }

    function accept(socket: WebSocket, slot: number, offered: string) {
      const player = players[slot];
      if (!player) return socket.close(4001, "Room unavailable");
      if (player.socket || player.confirming) return socket.close(4009, "Seat in use");

      const admission = player.replacement ? "resumed" : "joined";
      if (admission === "joined") player.name = seatName(names.get(socket), slot);
      const check = checks?.[slot];
      if (check) {
        check.joined = true;
        if (admission === "resumed" && !waitingForGuests()) check.resumed = true;
      }
      tokens.delete(player.token);
      player.socket = socket;
      player.deadline = Infinity;
      player.sequence = 0;
      player.token = fingerprint(offered);
      player.replacement = undefined;
      tokens.set(player.token, { room, slot });
      filled ||= players.every(open);
      if (!roster && filled && waitingForGuests() && players.every(p => p.token)) invites.delete(invite);
      let held: { window: number; sequence: number; inputs: unknown[] } | undefined;
      let heldCount = 0;
      function afterCommit(action: () => void) {
        if (!busy) return run(action);
        deferred.push(() => run(action));
      }
      let pongWindow = -Infinity;
      let pongs = 0;
      let left = false;
      player.left = () => {
        if (left) return;
        left = true;
        // Nobody plays yet, so the creator can be away for as long as the invite lasts.
        const until = slot === 0 && !filled ? deadline : performance.now() + reconnectMs;
        afterCommit(() => {
          if (player.socket !== socket) return;
          player.socket = null;
          player.left = undefined;
          player.deadline = until;
          rosterChanged({ ...info(), type: "disconnected", slot });
        });
      };
      socket.on("close", player.left);
      socket.on("message", (data, binary) => {
        if (binary || player.socket !== socket || socket.readyState !== WebSocket.OPEN || expired()) return;
        const message = read(data.toString());
        if (!message) return;
        const fields = Object.keys(message).length;
        if (streams && message.version === 1 && message.epoch === epoch) {
          if (message.type === "resync" && fields === 3) return streams[slot]?.resync();
          if (message.type === "received" && fields === 4) return streams[slot]?.acknowledge(message.tick);
        }
        if (message.type === "ping" && fields === 1) {
          // The write costs far more than the read, so answer ten in each window of a second. A client pings after 15 seconds of silence.
          const now = performance.now();
          if (now - pongWindow >= 1000) {
            pongWindow = now;
            pongs = 0;
          }
          if (++pongs <= 10 && socket.bufferedAmount <= 65536) socket.send('{"type":"pong"}');
          return;
        }
        const leaves = message.type === "leave" && fields === 1;
        // A guest in an open roster must not end the match of the others.
        if (leaves && (!roster || slot === 0)) return close();
        if (leaves || (message.type === "release" && fields === 1)) {
          if (!roster) {
            // The match can start before this message arrives. The guest then stays in it.
            if (slot === 0 || info().phase !== "waiting") return;
            if (!releasable()) return close();
          }
          player.socket = null;
          player.left = undefined;
          release(player);
          socket.close(4004, "Seat released");
          return run(() => rosterChanged({ ...info(), type: "disconnected", slot }));
        }
        if (message.type === "remove" && fields === 3) {
          const target = message.slot;
          if (!roster || slot !== 0 || message.epoch !== epoch || typeof target !== "number" || !target)
            return;
          return run(() => remove(socket, target));
        }
        if (message.type !== "input" || fields !== 4 || !("input" in message) || message.epoch !== epoch)
          return;
        // The envelope can leave space for a larger command.
        if (tooLarge(message.input, (data as Buffer).length)) return socket.close(1009, "Command too large");
        const sequence = message.sequence;
        if (
          typeof sequence !== "number" ||
          !Number.isSafeInteger(sequence) ||
          sequence <= (held?.sequence ?? player.sequence)
        )
          return;
        const current = () => {
          return (
            player.socket === socket &&
            socket.readyState === WebSocket.OPEN &&
            !expired() &&
            message?.epoch === epoch &&
            active()
          );
        };
        // Reserve one callback per seat and queued tick. Overflow still advances the ack.
        if (busy) {
          if (!held || held.window !== batchWindow) {
            held = { window: batchWindow, sequence, inputs: [] };
            const batch = held;
            afterCommit(() => {
              if (held === batch) held = undefined;
              if (!match.batchLimit) heldCount -= batch.inputs.length;
              if (!current()) return;
              player.sequence = batch.sequence;
              for (const input of batch.inputs) match.queue(slot, input);
            });
          }
          held.sequence = sequence;
          const { inputs } = held;
          if (match.batchLimit) {
            if (inputs.length < match.batchLimit) inputs.push(message.input);
            return;
          }
          // The first or last legal input is unknown until the state commits, so hold several.
          run(() => {
            if (message.input === null || !game.accepts(message.input)) return;
            if (inputs.length && heldCount >= heldInputs) {
              if (game.inputPolicy === "first") return;
              inputs.shift();
              heldCount--;
            }
            inputs.push(message.input);
            heldCount++;
          });
          return;
        }
        run(() => {
          if (!current()) return;
          player.sequence = sequence;
          match.queue(slot, message.input);
        });
      });
      run(() => {
        if (admission === "joined" && player.profile) progress?.restore(player.profile, slot, match);
        if (atomic && !player.profile?.writable) return close(4013, "Saves unavailable");
        rosterChanged({ ...info(), type: admission, slot });
      });
    }

    function guestSlot() {
      if (roster || releasable()) expired();
      return !closed && waitingForGuests() && (checks || started || players[0]?.token)
        ? players.findIndex(p => !p.token && !p.confirming)
        : -1;
    }
    const room = {
      roomId,
      get invite() {
        return invite;
      },
      verification: !!checks,
      expired,
      guestSlot,
      vacate: () => players.forEach(vacate),
      reserveGuest(socket: WebSocket, slot: number, profile: SeatProfile<Progress>) {
        const player = players[slot];
        if (player) confirm(socket, slot, player, undefined, profile);
      },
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
        reserve(socket, guestSlot(), undefined, profile),
    };
    rooms.set(roomId, room);
    if (saved) {
      const wall = Date.now();
      const now = performance.now();
      players.forEach((player, slot) => {
        const seat = saved.seats[slot];
        if (!seat) throw new Error("Missing saved seat.");
        player.deadline = now + Math.min(reconnectMs, seat.expires - wall);
        if (atomic && progress && seat.profile) {
          const profile = { id: seat.profile, writable: true, version: seat.version };
          const check = () => checkLive(player.socket);
          if (progress.claimSeat({ profile, roomId, live: () => true, check, end: () => close() }))
            throw new Error("Duplicate persistent profile.");
          player.profile = profile;
        }
        player.token = seat.token;
        player.replacement = seat.replacement;
        tokens.set(player.token, { room, slot });
        if (player.replacement) tokens.set(player.replacement, { room, slot });
      });
    } else invites.set(invite, room);
    scheduleExpiry();
    return room;
  }

  if (recovery) {
    for (const saved of recovery.restored) openRoom(prepareMatch(undefined, saved));
    recovery.restored.length = 0;
  }

  const pendingPong = new WeakSet<WebSocket>();
  const heartbeat = setInterval(() => {
    // A waiting or paused match has no step that would free a closing seat.
    for (const room of rooms.values()) room.vacate();
    for (const socket of sockets.clients) {
      if (pendingPong.has(socket)) {
        // After a stall, a pong can still be unread. Read the sockets once before the decision.
        setImmediate(() => {
          if (pendingPong.has(socket)) socket.terminate();
        });
      } else if (socket.readyState === WebSocket.OPEN) {
        pendingPong.add(socket);
        socket.ping();
      }
    }
  }, heartbeatMs);
  heartbeat.unref();
  let authorized = 0;
  sockets.on("connection", (socket, request) => {
    limitMessages(socket, game);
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
        const key = fingerprint(request.token);
        const seat = tokens.get(key);
        if (!seat && (retryAfterRestart.get(key) ?? 0) > Date.now())
          return socket.close(1012, "Room storage failed");
        if (!seat) return socket.close(4003, "Seat unavailable");
        return seat.room.reserve(socket, seat.slot, key);
      }
      if (request.name) names.set(socket, cleanName(request.name));
      if (!profiles) return admit(socket, request);
      // Refuse an invalid request before any storage access.
      const refused = refuse(request);
      if (refused) return socket.close(...refused);
      const room = request.type === "join" ? invites.get(request.invite) : undefined;
      // Verification playtests never read or change player saves.
      if (room?.verification) return room.join(socket);
      if (!request.profile) return admit(socket, request, profiles.issue());
      profiles.load(request.profile, {
        waiting: () => socket.readyState === WebSocket.OPEN && !stopped,
        targetRoom: () => (request.type === "join" ? invites.get(request.invite)?.roomId : undefined),
        prepare() {
          const refused = refuse(request);
          if (refused) {
            socket.close(...refused);
            return;
          }
          if (request.type === "join") {
            // The deadline and slot check are the reservation point. No callback or
            // await separates this selection from the synchronous ownership transfer.
            const slot = room?.guestSlot() ?? -1;
            if (!room || slot < 0 || invites.get(request.invite) !== room) {
              socket.close(4001, "Room unavailable");
              return;
            }
            return seat => room.reserveGuest(socket, slot, seat);
          }
          try {
            const prepared = prepareMatch();
            if (stopped || socket.readyState !== WebSocket.OPEN) return;
            const changed = refuse(request);
            if (changed) {
              socket.close(...changed);
              return;
            }
            return seat => admit(socket, request, seat, prepared);
          } catch {
            socket.close(1011, "Game failed");
          }
        },
        reject(reason) {
          if (socket.readyState === WebSocket.OPEN) rejectProfile(socket, reason);
        },
      });
    });
  });

  function rejectProfile(socket: WebSocket, reason: "busy" | "unavailable") {
    if (reason === "busy") socket.close(4009, "Profile in use");
    else socket.close(4013, "Saves unavailable");
  }

  /** Check room limits before a save read. The admission checks again after the read. */
  function refuse(request: Exclude<Request, { type: "resume" }>): [number, string] | undefined {
    if (request.type === "create") {
      if (draining) return [4011, "New rooms paused"];
      if (rooms.size >= maxRooms) {
        const previous = request.profile && profiles?.replacementRoom(request.profile);
        if (!previous || !rooms.has(previous)) return [4010, "Host busy"];
      }
      return;
    }
    const target = invites.get(request.invite);
    if (!target || target.guestSlot() < 0) return [4001, "Room unavailable"];
    if (target.expired()) return [4003, "Room expired"];
  }

  function admit(
    socket: WebSocket,
    request: Exclude<Request, { type: "resume" }>,
    profile?: SeatProfile<Progress>,
    prepared?: ReturnType<typeof prepareMatch>,
  ) {
    if (request.type === "create") {
      if (draining) return socket.close(4011, "New rooms paused");
      if (rooms.size >= maxRooms) return socket.close(4010, "Host busy");
      try {
        const room = openRoom(prepared);
        room.reserve(socket, 0, undefined, profile);
        if (socket.readyState !== WebSocket.OPEN) room.close();
      } catch {
        socket.close(1011, "Game failed");
      }
    } else {
      const room = invites.get(request.invite);
      if (!room) return socket.close(4001, "Room unavailable");
      room.join(socket, profile);
    }
  }

  /** Persistent hosts wait for all room transactions before releasing the database. */
  function stop() {
    if (stopping) return stopping;
    // Publish one promise before close callbacks can re-enter stop. A room that called
    // stop from its closed event still has to register its final writes on this stack.
    stopping = Promise.resolve().then(async () => {
      while (transactions.size) await Promise.allSettled(transactions);
      await profiles?.stop();
      await combined?.close();
    });
    stopped = true;
    clearInterval(heartbeat);
    for (const room of rooms.values()) room.close(1001, "Server stopped");
    if (!combined) recovery?.close();
    for (const socket of sockets.clients) socket.close(1001, "Server stopped");
    return stopping;
  }
  function autoStop() {
    if (!stopping)
      void stop().catch(() => console.error("Could not release the room database. End the client."));
  }
  server.once("close", autoStop);
  sockets.once("close", autoStop);
  return {
    sockets,
    rooms: {
      capacity: maxRooms * slots,
      /** Reserve a dedicated match for two invite holders. It never reads or writes saves. The caller owns cleanup. */
      verify() {
        if (!options.verifyScore || slots !== 2) return { ok: false, code: "unsupported" } as const;
        if (stopped || draining) return { ok: false, code: "draining" } as const;
        if (rooms.size >= maxRooms) return { ok: false, code: "full" } as const;
        const room = openRoom(prepareMatch(options.verifyScore));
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
        draining = value || retryAfterRestart.size > 0;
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
