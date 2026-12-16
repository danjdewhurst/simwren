import { randomBytes, randomUUID } from "node:crypto";
import type { IncomingMessage, Server } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import type { Game, PrivateGame } from "../game.ts";
import type { RoomSnapshot, Seat } from "../room.ts";
import { admitSocket } from "../server.ts";
import { createMatch, type RoomCapture } from "./match.ts";

export interface RoomOptions<State, Input> {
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

interface Player {
  socket: WebSocket | null;
  token: string;
  replacement?: string;
  confirming?: WebSocket;
  deadline: number;
  sequence: number;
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
export function attachRooms<State, Input, View = State>(
  server: Server,
  game: Game<State, Input> | PrivateGame<State, Input, View>,
  options: RoomOptions<State, Input> = {},
) {
  const maxRooms = limit(options.maxRooms ?? 32, "maxRooms", 1024);
  const inviteMs = limit(options.inviteMs ?? 300_000, "inviteMs");
  const reconnectMs = limit(options.reconnectMs ?? 60_000, "reconnectMs");
  const heartbeatMs = limit(options.heartbeatMs ?? 15_000, "heartbeatMs");
  const slots = limit(game.slots, "slots", 64);
  const tickMs = limit(game.tickMs, "tickMs");
  const sockets = new WebSocketServer({ server, path: "/play", maxPayload: 2048 });
  interface Room {
    invite: string;
    info(): RoomInfo;
    progress(): {
      closeCode?: number;
      players: VerificationPlayer[];
    };
    close(code?: number, reason?: string): void;
    reserve(socket: WebSocket, slot: number, presented?: string): void;
    join(socket: WebSocket): void;
  }
  const rooms = new Map<string, Room>();
  const invites = new Map<string, Room>();
  const tokens = new Map<string, { room: Room; slot: number }>();
  let stopped = false;
  let draining = false;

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
    const match = createMatch(game, capture && (initial => capture(initial, roomId)));
    const players = Array.from(
      { length: slots },
      (): Player => ({ socket: null, token: "", deadline: Infinity, sequence: 0 }),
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
    const open = (player: Player | undefined) => player?.socket?.readyState === WebSocket.OPEN;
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
              match.advance(observe);
              publish();
            }),
          tickMs,
        );
      }
      publish();
    }

    function offer(socket: WebSocket, slot: number, token: string) {
      const seat: Seat = {
        type: "seat",
        roomId,
        slot,
        token,
        reconnectMs,
        ...(!checks && slot === 0 && slots > 1 && waitingForGuests() ? { invite } : {}),
      };
      socket.send(JSON.stringify(seat));
    }

    // A dropped response must not strand the only copy of a rotated credential.
    // Keep at most the presented and offered keys, both on the original deadline.
    // Until the client confirms, the slot remains paused with no game access.
    function reserve(socket: WebSocket, slot: number, presented?: string) {
      if (expired()) return socket.close(4003, "Room expired");
      const player = players[slot];
      if (!player) return socket.close(4001, "Room unavailable");
      if (player.socket || player.confirming) return socket.close(4009, "Seat in use");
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
      offer(socket, slot, offered);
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
      join: (socket: WebSocket) =>
        reserve(socket, checks || players[0]?.token ? players.findIndex(p => !p.token && !p.confirming) : -1),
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
      const message = binary ? undefined : read(data.toString());
      const fields = message && Object.keys(message).length;
      if (message?.type === "create" && fields === 1) {
        if (draining) return socket.close(4011, "New rooms paused");
        if (rooms.size >= maxRooms) return socket.close(4010, "Host busy");
        try {
          openRoom().reserve(socket, 0);
        } catch {
          socket.close(1011, "Game failed");
        }
      } else if (message?.type === "join" && fields === 2 && typeof message.invite === "string") {
        const room = invites.get(message.invite);
        if (!room) return socket.close(4001, "Room unavailable");
        room.join(socket);
      } else if (message?.type === "resume" && fields === 2 && typeof message.token === "string") {
        const seat = tokens.get(message.token);
        if (!seat) return socket.close(4003, "Seat unavailable");
        seat.room.reserve(socket, seat.slot, message.token);
      } else socket.close(4008, "Invalid admission");
    });
  });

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
