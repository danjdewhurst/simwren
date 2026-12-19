import { setTimeout as delay } from "node:timers/promises";
import { probe } from "./scenarios.mjs";

// The synthetic servers respond immediately. Scale both ends of the socket
// tests together so delayed defects still fall inside the probe's checks.
export function syntheticMs(ms) {
  return ms / 5;
}

export function syntheticProbe(kind, port) {
  // Retain the full stale-command observation window for delayed Chord frames.
  return probe(kind, port, ms => delay(kind === "chord" && ms === 650 ? ms : syntheticMs(ms)));
}
