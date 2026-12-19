import assert from "node:assert/strict";

// JSON.parse diagnostics can contain part of the payload, including the match ID.
export function readFrame(payload: string | Buffer, label: string) {
  try {
    return JSON.parse(payload.toString());
  } catch {
    throw new Error(`${label}: invalid JSON`);
  }
}

export function checkOpeningMove(payload: string | Buffer, match: string) {
  const move = readFrame(payload, "Player 1 command");
  assert(move?.match === match, "Player 1 sent a missing or stale match ID");
  assert(move.take === 2 && move.step === 0, "Player 1 must send Take 2 at step 0");
}
