import type { Move } from "./game.ts";

/**
 * Turn the direction from bindMovement into one of four moves. A stick follows its longer axis. With two keys
 * down, the newer one wins, so a player can turn before they release the old key. The direction does not show
 * the order of two keys that go down within one tick. Then the move turns off the axis of the last single key.
 */
export function createSteer() {
  let alone: "x" | "y" = "x";
  return ({ x, y }: { x: number; y: number }): Move | null => {
    if (!x && !y) return null;
    const difference = Math.abs(x) - Math.abs(y);
    if (!x || !y) alone = x ? "x" : "y";
    const across = difference ? difference > 0 : alone === "y";
    if (across) return x > 0 ? "right" : "left";
    return y > 0 ? "down" : "up";
  };
}
