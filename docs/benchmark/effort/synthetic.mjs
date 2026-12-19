import { setTimeout as delay } from "node:timers/promises";
import { probe } from "./scenarios.mjs";

// The synthetic servers respond immediately. Scale both ends of the socket
// tests together so delayed defects still fall inside the probe's checks.
export function syntheticMs(ms) {
  return ms / 5;
}

export function syntheticProbe(kind, port) {
  return probe(kind, port, ms => delay(syntheticMs(ms)));
}
