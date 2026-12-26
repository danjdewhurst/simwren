import type { Snapshot } from "./game.ts";

/**
 * Send one request as the first text frame. Never put credentials in a URL.
 * `profile` is an optional secret profile key for hosts that save progress. A host of this
 * version without saves ignores it. Older hosts close a request that carries it with 4008.
 * `name` is an optional display name of at most 80 UTF-16 units. Other players see it after the host cleans it.
 */
export type Admission =
  | { type: "create"; profile?: string; name?: string }
  | { type: "join"; invite: string; profile?: string; name?: string }
  | { type: "resume"; token: string };

/** Private to the receiving player. A confirmed resume replaces the previous token. */
export interface Seat {
  type: "seat";
  roomId: string;
  slot: number;
  token: string;
  reconnectMs: number;
  /** Only the creator sees this, and only until all seats are connected together. */
  invite?: string;
  /** A new secret profile key from a host that saves progress. Store it apart from the seat token. */
  profile?: string;
}

export interface RoomSnapshot<View> extends Snapshot<View> {
  type: "snapshot";
  roomId: string;
  /** Absent on fixed rosters. Milliseconds left for a late join, zero after expiry. */
  rosterV1?: number;
  phase: "waiting" | "playing" | "paused";
  /** Time to the earliest outstanding deadline when the host sent this snapshot. */
  expiresInMs?: number;
  /** Number of game steps, including steps that accepted no commands. */
  tick: number;
  /** Changes whenever a socket joins, leaves or resumes. */
  epoch: number;
}

export type RoomCommand<Input> =
  | { type: "input"; epoch: number; sequence: number; input: Input }
  /** End the match for every player. From a guest in an open roster, this only gives up the seat. */
  | { type: "leave" }
  /** Give up only this seat. With fixed seats, the host ignores it from the creator and after the start. */
  | { type: "release" }
  /**
   * Take the seat of another player in an open roster. Only the first seat can. The host ignores an epoch
   * that is not current, so a late request cannot remove a new player.
   */
  | { type: "remove"; slot: number; epoch: number }
  | { type: "ready" }
  | { type: "ping" };

/**
 * One bot per slot, as in `defineProject`. Each gets only the view of its own slot and the tick of the next step,
 * which is 1 for the first step.
 */
export type PracticeBots<View, Input> = readonly ((view: View, tick: number) => Input | null)[];

/** The same object on a single-room host and in the lobby of a private host. */
export interface Practice {
  /** Give one free seat to a bot. False if the room is full or cannot take a bot now. */
  start(): boolean;
  /** Close every bot of this page. */
  stop(): void;
  /** The bots that play or still connect. */
  readonly active: number;
}
