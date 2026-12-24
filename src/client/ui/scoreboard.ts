import type { Snapshot } from "../../game.ts";

export interface MatchDisplay {
  scores: readonly number[];
  /** A zero-based slot, a shared win, a draw, or no result yet. */
  winner?: number | "all" | "draw" | null;
  turn?: number | null;
  /** Override the automatic message, for example during solo practice. */
  message?: string;
  /** One name per slot, for example `snapshot.names`. A null falls back to the fixed or default name. */
  names?: readonly (string | null)[] | undefined;
}

function setText(node: HTMLElement, value: string) {
  if (node.textContent !== value) node.textContent = value;
}

/** Own the contents of root and status. Render only data from the local player's view. */
export function scoreboard(root: HTMLElement, status: HTMLElement, names?: readonly string[]) {
  const doc = root.ownerDocument;
  const players: { row: HTMLElement; label: HTMLElement; score: HTMLElement }[] = [];
  status.setAttribute("role", "status");
  return (
    { slot, connected }: Pick<Snapshot<unknown>, "slot" | "connected">,
    { scores, winner = null, turn = null, message, names: given }: MatchDisplay,
  ) => {
    const valid = (i: number) => Number.isInteger(i) && i >= 0 && i < connected.length;
    if ([scores, names, given].some(list => list && list.length !== connected.length)) {
      throw new RangeError("Supply one score and one player name per slot, or omit names.");
    }
    if (!valid(slot) || (turn !== null && !valid(turn)) || (typeof winner === "number" && !valid(winner))) {
      throw new RangeError("Use a zero-based player slot for the local player, turn and winner.");
    }
    if (players.length !== connected.length) {
      players.length = 0;
      for (let i = 0; i < connected.length; i++) {
        const row = doc.createElement("div");
        const label = doc.createElement("span");
        const score = doc.createElement("strong");
        row.className = "player";
        row.dataset.slot = String(i);
        // A right-to-left name must not move the score.
        label.dir = "auto";
        row.append(label, " ", score);
        players.push({ row, label, score });
      }
      root.replaceChildren(...players.map(player => player.row));
    }
    const name = (i: number) => given?.[i] ?? names?.[i] ?? `Player ${i + 1}`;
    players.forEach(({ label, score }, i) => {
      setText(label, name(i) + (i === slot ? " (you)" : ""));
      setText(score, String(scores[i]));
    });
    function summary() {
      if (!connected.every(Boolean)) return "Waiting for players.";
      if (winner === "all") return "Everyone won!";
      if (winner === "draw") return "Draw.";
      if (winner !== null) return winner === slot ? "You won!" : name(winner) + " won.";
      if (turn === null) return "Playing";
      return turn === slot ? "Your turn" : name(turn) + "’s turn";
    }
    setText(status, message ?? summary());
  };
}
