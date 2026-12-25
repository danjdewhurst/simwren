import { applyInk, type Ink, type Line, type Stroke, strokePoints } from "./ink.ts";

export type Action = Ink | { guess: string };
type Mark = { turn: number; n: number };
type Command = Mark & (Line | { tool: "undo" | "clear" } | { guess: string });
type Frame = {
  slot: number;
  ack?: number;
  epoch?: number;
  state: { phase: string; turn: number; sent: number; found: boolean[] };
};

/**
 * Keep each action of this player until the room counts it. The room takes one command for each tick, and it
 * drops waiting ones when a player comes or goes. The view tells how many commands counted, so this sends one
 * at a time and sends a lost one again. The room refuses a second copy, because its number is then too old.
 */
export function createOutbox(send: (command: Command) => number | false) {
  let queue: Action[] = [];
  let turn = 0;
  let flight: { n: number; sequence: number; epoch: number | undefined } | undefined;
  function clear() {
    queue = [];
    flight = undefined;
  }
  return {
    clear,
    get size() {
      return queue.length;
    },
    /** Add one action. A line that continues joins the last one, unless that is already on its way. */
    add(action: Action) {
      const last = queue.at(-1);
      const line = typeof action === "object" && "line" in action ? action : undefined;
      if (
        line?.more &&
        typeof last === "object" &&
        "line" in last &&
        !(flight && queue.length === 1) &&
        last.line.length + line.line.length <= strokePoints * 4
      )
        queue[queue.length - 1] = { ...last, line: last.line + line.line };
      else queue.push(action);
    },
    /** Call this for each snapshot. It drops what counted and sends the next action, or the lost one. */
    receive({ slot, ack = 0, epoch, state }: Frame) {
      // The room refuses every guess after the correct one, so do not send the waiting ones.
      if (state.turn !== turn || state.phase !== "draw" || state.found[slot]) clear();
      turn = state.turn;
      if (flight && state.sent > flight.n) {
        queue.shift();
        flight = undefined;
      }
      if (flight && flight.epoch === epoch && ack < flight.sequence) return;
      flight = undefined;
      const [next] = queue;
      if (!next) return;
      const mark = { turn, n: state.sent };
      const sequence = send(typeof next === "string" ? { ...mark, tool: next } : { ...mark, ...next });
      if (sequence) flight = { n: state.sent, sequence, epoch };
    },
    /** The strokes of the room with this player's waiting ink on top. */
    preview: (strokes: readonly Stroke[]) =>
      queue.reduce(
        (shown, action) =>
          typeof action === "object" && "guess" in action ? shown : applyInk(shown, action),
        strokes,
      ),
  };
}
