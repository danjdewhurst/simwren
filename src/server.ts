import { createChat, type ChatPolicy } from "./server/chat.ts";
import type { IncomingMessage, Server } from "node:http";
import { WebSocketServer, WebSocket } from "ws";
import { type Game, playerView, type PrivateGame, type Rules } from "./game.ts";
import { maxCommandBytes, tooLarge } from "./limits.ts";
import { decode, roomTimer, createMatch, type RoomCapture, snapshotEncoder } from "./server/match.ts";

// Internal to the SDK. Only dev hosts opt in, so deployed hosts keep their own proxy policy.
// Resolve the same key even if a local SDK link loads two module instances.
const localOnly = Symbol.for("simwren.dev.localOnly");
const boundAddress = Symbol.for("simwren.dev.address");
const persistent = new WeakSet<Server>();
/** @internal Keep a local match across seat changes. Private games must reset the changed seat. Empty rooms pause. */
export function retainMatch(server: Server) {
  persistent.add(server);
}
/** @internal The time between liveness checks. Tests shorten it before they attach a room. */
export const heartbeat = { ms: 15000 };
const stepObserver = Symbol.for("simwren.dev.stepObserver");
const roomSlots = Symbol.for("simwren.dev.roomSlots");
const seatBots = Symbol.for("simwren.dev.seatBots");
const reportsMatch = Symbol.for("simwren.dev.reportsMatch");
const reportsTraffic = Symbol.for("simwren.dev.reportsTraffic");
const seatChooser = Symbol.for("simwren.dev.seatChooser");
const roomMatch = Symbol.for("simwren.dev.roomMatch");

/** A dev host can route requests to a server that does not listen. `listener` owns the port. */
export function requireLocalHost(server: Server, listener: Server = server) {
  Object.defineProperty(server, localOnly, { value: listener });
}

/** @internal Make a local host accept only this IPv4 address and its port, and no loopback name. */
export function permitAddress(server: Server, address: string) {
  Object.defineProperty(server, boundAddress, { value: address });
}

/** @internal Only the dev host watches a room. Deployed hosts never set an observer. */
export interface StepObserver {
  /** One room step: the rules step and the snapshot publish, in milliseconds. */
  step(stepMs: number, publishMs: number, tick: number): void;
  /** The tick timer fired, but the room waits for players. */
  idle(): void;
  /** A game callback threw, so the room stopped. The error can hold private state. */
  failed(reason: string, error: unknown): void;
  /** A player joined or left, also when the room is empty now. */
  rosterChanged?(): void;
  /** A new roster replaces the match. If the next match cannot start, `failed` follows. */
  matchReset?(): void;
  /**
   * A new roster started a match, or a kept match goes on from `tick`. Read the state now and keep no reference.
   * Never throw.
   */
  matchStarted?(initialState: unknown, tickMs: number, tick: number): void;
  /** One step ended and the players have its snapshot. Read the values now and never throw. */
  matchStepped?(inputs: readonly unknown[], state: unknown): void;
  /** One snapshot goes to one player. `bytes` is the length of its JSON text in UTF-8. */
  published?(slot: number, bytes: number): void;
}

/** @internal False for a custom host and an older SDK copy, which never call `published`. */
export function canReportTraffic(server: Server) {
  return reportsTraffic in server;
}

/** @internal False for a custom host, an older SDK copy and a match that outlives its roster. */
export function canRecordMatch(server: Server) {
  return reportsMatch in server && !persistent.has(server);
}

/** @internal */
export function observeSteps(server: Server, observer: StepObserver) {
  Object.defineProperty(server, stepObserver, { value: observer });
}

/** @internal The number of seats, or undefined for a custom host or an older SDK copy. */
export function slotsOf(server: Server) {
  return (server as Server & { [roomSlots]?: number })[roomSlots];
}

type SeatBot = (view: unknown, tick: number) => unknown;

/** @internal The project's bots cannot fill the seats of the room. */
export class SeatBotsError extends Error {
  readonly code = "project";
  readonly nextStep: string;
  constructor(reason: string, nextStep: string) {
    super(reason);
    this.nextStep = nextStep;
  }
}

/**
 * @internal Only the dev host fills seats. A bot plays each seat without a socket while a player is connected.
 * Pass one bot per slot. Deployed hosts never set bots.
 */
export function fillSeats(
  server: Server,
  bots: readonly ((view: never, tick: number) => unknown)[] | undefined,
) {
  if (!bots)
    throw new SeatBotsError(
      "The project does not expose its bots.",
      "Use defineProject from the current SDK and keep its bots in the default export, or run dev without --bots.",
    );
  const slots = slotsOf(server);
  if (slots === undefined)
    throw new SeatBotsError(
      "The room of this project does not support bots.",
      "Use createHost or attachRoom from the current SDK, or run dev without --bots.",
    );
  // The room gives each bot the view of its own slot.
  const filled = Array.from(bots) as SeatBot[];
  if (filled.length !== slots || filled.some(bot => typeof bot !== "function"))
    throw new SeatBotsError(
      `The room needs one bot function for each of its ${slots} slots.`,
      "Correct bots in simwren.ts or run dev without --bots.",
    );
  Object.defineProperty(server, seatBots, { value: filled });
}

/** @internal Return one of the free slots, which are in order, or undefined for a full room. */
export type SeatChooser = (
  free: readonly number[],
  socket: WebSocket,
  request: IncomingMessage,
) => number | undefined;

/** @internal Only the dev host chooses seats. Other hosts give each player the lowest free slot. */
export function chooseSeats(server: Server, chooser: SeatChooser) {
  Object.defineProperty(server, seatChooser, { value: chooser });
}

/** @internal The match of a replaced room, for the room that replaces it. */
export interface KeptMatch {
  readonly tick: number;
  /** Return a new copy each time. */
  state(): unknown;
  /** The match waits for these players. */
  readonly slots: readonly number[];
  readonly waitMs: number;
  /**
   * False unless the player had this slot. Another player must not see the view of the slot. `outdated` is a page of
   * an earlier build. It reloads soon, so the match goes on waiting for this player.
   */
  returns(slot: number, request: IncomingMessage): boolean | "outdated";
  /** The match took its first step, or a new match replaced it for a reason. */
  settled(reason?: string, error?: unknown): void;
}

/** @internal Only the dev host uses this. Nothing here runs or copies a state until it asks. */
export interface RoomMatch {
  read(): { state: unknown; tick: number; failed: boolean; slots: number[] };
  /** The initial state of the rules, for a comparison. */
  initial(): unknown;
  /** Continue a match. Call this before the first player joins. */
  keep(kept: KeptMatch): void;
  /** Start a new match for the same players. Return false if the room stopped. */
  restart(): boolean;
}

/** @internal Undefined for a custom host, an older SDK copy and a match that outlives its roster. */
export function matchOf(server: Server) {
  return persistent.has(server) ? undefined : (server as Server & { [roomMatch]?: RoomMatch })[roomMatch];
}

export function acceptsHost(server: Server, host: string | undefined) {
  if (!(localOnly in server)) return true;
  // Older SDK copies store true. Newer ones store the listening server.
  const listener = (server as Server & { [localOnly]: unknown })[localOnly];
  const address = (typeof listener === "object" && listener ? (listener as Server) : server).address();
  if (!address || typeof address === "string") return false;
  const permitted = (server as Server & { [boundAddress]?: string })[boundAddress];
  const names = permitted === undefined ? ["127.0.0.1", "localhost"] : [permitted];
  const name = host?.toLowerCase();
  // A browser omits the default port.
  return names.some(own => name === `${own}:${address.port}` || (address.port === 80 && name === own));
}

/** Apply the same host and origin policy before either transport accepts commands. */
export function admitSocket(server: Server, socket: WebSocket, request: IncomingMessage) {
  socket.on("error", () => socket.terminate());
  const { host, origin } = request.headers;
  if (!acceptsHost(server, host)) {
    socket.close(1008, "Host mismatch");
    return false;
  }
  if (origin && origin !== "http://" + host && origin !== "https://" + host) {
    socket.close(1008, "Origin mismatch");
    return false;
  }
  return true;
}

/**
 * @internal The most fragments of one message. An empty fragment never counts against the message budget. The longest
 * message has 2048 bytes, and browsers send that in one piece.
 */
export const maxFragments = 8;

/**
 * @internal Drop a connection that floods the host, because its reads would hold back every tick timer in the process.
 * Call this before admission. One seat can send a full batch and a snapshot receipt in each step. The budget is four
 * times that, with a floor of 2000 messages a second. An idle connection saves up eight seconds of it, so a seat can
 * send at its full rate for the 25 seconds of host silence that the client allows, and all of it can arrive at once.
 */
export function limitMessages(
  socket: WebSocket,
  { tickMs, batch }: Pick<Rules<unknown, never>, "tickMs"> & { readonly batch?: { limit: number } },
) {
  const perMs = Math.max(2, (4 * ((batch?.limit ?? 1) + 1)) / Math.max(1, tickMs));
  const burst = perMs * 8000;
  let left = burst;
  let last = performance.now();
  function count() {
    const now = performance.now();
    left = Math.min(burst, left + (now - last) * perMs) - 1;
    last = now;
    // A closing socket still reads, so close() would not stop the flood.
    if (left < 0) socket.terminate();
  }
  // Control frames cost a read too, but never raise a message event.
  for (const event of ["message", "ping", "pong"]) socket.on(event, count);
}

/**
 * @internal Ping each connection at this interval. Drop one that did not answer the previous ping. Call this before
 * the first connection, and clear the returned timer at the end. `before` runs ahead of each check.
 */
export function dropSilent(sockets: WebSocketServer, ms: number, before?: () => void) {
  const pending = new WeakSet<WebSocket>();
  sockets.on("connection", socket => socket.on("pong", () => pending.delete(socket)));
  const timer = setInterval(() => {
    before?.();
    for (const socket of sockets.clients) {
      if (pending.has(socket)) {
        // After a stall, a pong can still be unread. Read the sockets once before the decision.
        setImmediate(() => {
          if (pending.has(socket)) socket.terminate();
        });
      } else if (socket.readyState === WebSocket.OPEN) {
        pending.add(socket);
        socket.ping();
      }
    }
  }, ms);
  return timer.unref();
}

/**
 * One room per server. Each nonempty roster starts a fresh capture until the next join or leave.
 * Hooks run synchronously and must leave the game's inputs and states unchanged.
 * A runtime game failure stops this room until the host is replaced.
 * A failed record discards the capture without calling finish.
 */
export function attachRoom<State, Input, View = State>(
  server: Server,
  game: (Game<State, Input> | PrivateGame<State, Input, View>) & {
    resetSeat?: (state: State, slot: number) => State;
  },
  startCapture?: (initialState: State) => RoomCapture<State, Input>,
  policy?: ChatPolicy<State>,
) {
  const cadence = roomTimer(game);
  const sockets = new WebSocketServer({ server, path: "/play", maxPayload: maxCommandBytes, maxFragments });
  const players = Array<WebSocket | null>(game.slots).fill(null);
  let chatRevision = 0;
  const chat = policy && createChat(policy, players);
  // Each connection numbers its commands from 1. The room handles them in order.
  const handled = Array<number>(game.slots).fill(0);
  const applied = handled.slice();
  let match = createMatch(game);
  /** A kept match waits for its players and then for its first step. */
  let hold: { kept: KeptMatch; until: number; waiting: boolean; timer: NodeJS.Timeout } | undefined;
  /** Pages of an earlier build that joined a kept match. */
  const outdated = new WeakSet<WebSocket>();
  /** End the hold and its timer. */
  function release() {
    const kept = hold?.kept;
    clearTimeout(hold?.timer);
    hold = undefined;
    return kept;
  }
  Object.assign(server, { [roomSlots]: game.slots, [reportsMatch]: true, [reportsTraffic]: true });

  const bots = () => (server as Server & { [seatBots]?: readonly SeatBot[] })[seatBots];
  const isOpen = (player: WebSocket | null) => player?.readyState === WebSocket.OPEN;
  function waiting() {
    if (hold?.waiting) return true;
    return game.requireFullRoom && !players.every(player => isOpen(player) || (!player && bots()));
  }

  function publish(advanced = false) {
    if (advanced && persistent.has(server))
      handled.forEach((ack, i) => {
        applied[i] = ack;
      });
    if (advanced && !cadence.due(match.tick, match.state)) return;
    const filled = !!bots();
    const connected = players.map(player => (player ? !game.requireFullRoom || isOpen(player) : filled));
    const encode = snapshotEncoder(game);
    players.forEach((player, slot) => {
      if (player?.readyState !== WebSocket.OPEN) return;
      if (player.bufferedAmount > 65536) {
        if (game.cadence) player.terminate();
        return;
      }
      const frame = {
        ...match.snapshot(slot, connected),
        ...(chat && { chatRevision }),
        tick: match.tick,
        ack: persistent.has(server) ? applied[slot] : handled[slot],
      };
      send(player, slot, encode(frame));
    });
  }

  /** The last snapshot of each connection. `quiet` is true if none left since the last liveness check. */
  const sent = new WeakMap<WebSocket, { text: string; quiet: boolean }>();
  function send(player: WebSocket, slot: number, text: string) {
    sent.set(player, { text, quiet: false });
    player.send(text);
    watcher()?.published?.(slot, Buffer.byteLength(text));
  }
  /**
   * A page cannot see a ping, and a room that waits or has a slow cadence can send nothing for minutes. Repeat the
   * last snapshot there, so the page can tell a quiet room from a lost connection.
   */
  function repeat() {
    players.forEach((player, slot) => {
      const last = player && sent.get(player);
      if (!last) return;
      if (last.quiet && isOpen(player) && !player.bufferedAmount) send(player, slot, last.text);
      last.quiet = true;
    });
  }

  let idleTicks = 0;
  function reset(slot?: number, reason = "the players changed") {
    release()?.settled(reason);
    idleTicks = 0;
    watcher()?.rosterChanged?.();
    // An empty room starts no recording, so the last match stays open to the debugger.
    const observer = players.some(Boolean) ? watcher() : undefined;
    observer?.matchReset?.();
    if (slot !== undefined) chat?.reset(slot, ++chatRevision);
    if (slot !== undefined && persistent.has(server)) {
      match.clear(slot, game.resetSeat);
      applied[slot] = 0;
      publish();
      return;
    }
    match.finish();
    // Pass only the initial state. A single room never restores saved progress.
    match = createMatch(
      game,
      startCapture && players.some(Boolean) ? initial => startCapture(initial) : undefined,
    );
    observer?.matchStarted?.(match.state, game.tickMs, 0);
    publish();
  }

  const lostPlayer = "a player did not come back";
  function join(slot: number, request: IncomingMessage) {
    if (!hold?.waiting) return reset(slot);
    // The timer can be late.
    if (performance.now() >= hold.until) return reset(slot, lostPlayer);
    const back = hold.kept.returns(slot, request);
    if (!back) return reset(slot, "another player joined");
    const joined = players[slot];
    if (joined && back === "outdated") outdated.add(joined);
    hold.waiting = !hold.kept.slots.every(slot => {
      const player = players[slot];
      return player && isOpen(player) && !outdated.has(player);
    });
    // The next player to join would replace the match, so it could never go on.
    if (!hold.waiting && waiting()) return reset(slot, "the new rules wait for more players");
    chat?.reset(slot, ++chatRevision);
    watcher()?.rosterChanged?.();
    if (!hold.waiting) {
      clearTimeout(hold.timer);
      const observer = watcher();
      observer?.matchReset?.();
      observer?.matchStarted?.(match.state, game.tickMs, match.tick);
    }
    publish();
  }

  const access: RoomMatch = {
    read: () => ({
      state: match.state,
      tick: match.tick,
      failed,
      slots: players.flatMap((player, slot) => (player ? [slot] : [])),
    }),
    initial: () => game.initial(),
    keep(kept) {
      // The capture of a single room records a match from its initial state, so it cannot record a kept one.
      match = createMatch(game, undefined, true, { state: kept.state() as State, tick: kept.tick });
      // A tick can be longer than this wait.
      const expire = () => run("restart", () => reset(undefined, lostPlayer));
      const timer = setTimeout(expire, kept.waitMs);
      hold = { kept, until: performance.now() + kept.waitMs, waiting: true, timer };
    },
    restart() {
      release();
      run("restart", () => reset());
      return !failed;
    },
  };
  Object.assign(server, { [roomMatch]: access });

  const watcher = () => (server as Server & { [stepObserver]?: StepObserver })[stepObserver];
  let failed = false;
  function run(operation: string, action: () => void) {
    if (failed) return;
    try {
      action();
    } catch (error) {
      const kept = release();
      if (kept) {
        // The new rules do not fit the kept state. Try once from the start.
        kept.settled(`the new rules failed on the kept state during ${operation}`, error);
        return run(operation, () => reset());
      }
      // A callback may have partially changed the state. Never reuse this match.
      failed = true;
      stopTimer();
      match.clear();
      match.finish();
      for (const player of players) player?.close(1011, "Game failed");
      players.fill(null);
      const reason = `Room failed during ${operation} at tick ${match.tick}.`;
      const observer = watcher();
      // Without an observer, never print the error. It can hold the state of a player.
      if (observer) observer.failed(reason, error);
      else console.error(`${reason} Check game callbacks and restart the affected host.`);
    }
  }

  sockets.on("connection", (socket, request) => {
    limitMessages(socket, game);
    if (!admitSocket(server, socket, request)) return;
    if (failed) return socket.close(1011, "Game failed");
    const free = players.flatMap((player, slot) => (player ? [] : [slot]));
    const choose = (server as Server & { [seatChooser]?: SeatChooser })[seatChooser];
    const slot = choose ? choose(free, socket, request) : free[0];
    if (slot === undefined) return socket.close(4001, "Room full");
    players[slot] = socket;
    handled[slot] = 0;
    run("roster reset", () => join(slot, request));
    if (failed) return;

    socket.on("message", (data, binary) =>
      run("message", () => {
        // A closing connection can still deliver messages after another player takes the seat.
        if (players[slot] !== socket || !isOpen(socket)) return;
        if (binary && chat) return chat.receive(match.state, slot, data.toString(), chatRevision);
        handled[slot] = (handled[slot] ?? 0) + 1;
        if (binary || waiting()) return;
        let input: unknown;
        try {
          input = decode(data.toString());
        } catch {
          return;
        }
        if (tooLarge(input, (data as Buffer).length)) return socket.close(1009, "Command too large");
        match.queue(slot, input);
      }),
    );
    socket.on("close", () => vacate(socket, slot));
  });

  function vacate(socket: WebSocket, slot: number) {
    if (players[slot] !== socket) return;
    players[slot] = null;
    // The page of a kept match can load twice.
    if (hold?.waiting) watcher()?.rosterChanged?.();
    else run("roster reset", () => reset(slot));
  }

  function tick() {
    const observer = watcher();
    // A peer can start to close and never finish. Its close event then comes only after a long timeout.
    players.forEach((player, slot) => {
      if (player && !isOpen(player)) vacate(player, slot);
    });
    if (failed) return;
    if (!players.some(Boolean) || hold?.waiting) return observer?.idle();
    if (waiting()) {
      observer?.idle();
      if (game.cadence && ++idleTicks % game.cadence.every !== 0) return;
      return publish();
    }
    // Bots choose before the step timer starts. Copies keep them away from the state of the room.
    bots()?.forEach((bot, slot) => {
      if (players[slot]) return;
      const view = structuredClone(playerView(game, match.state, slot));
      match.queue(slot, structuredClone(bot(view, match.tick + 1)));
    });
    if (!observer) {
      match.advance();
      return publish(true);
    }
    let frame: readonly (Input | null)[] | undefined;
    const started = performance.now();
    match.advance((_before, _after, inputs) => {
      frame = inputs;
    });
    const stepped = performance.now();
    try {
      publish(true);
      observer.step(stepped - started, performance.now() - stepped, match.tick);
    } finally {
      // Record outside the measured time. If a view throws, its tick is complete and still counts.
      if (frame) observer.matchStepped?.(frame, match.state);
    }
    release()?.settled();
  }

  const stopTimer = cadence.start(() => run("tick", tick));

  // This timer outlives a game failure, so silent peers cannot hold their sockets open.
  const liveness = dropSilent(sockets, heartbeat.ms, repeat);

  server.once("close", () => {
    stopTimer();
    release();
    clearInterval(liveness);
  });
  return sockets;
}
