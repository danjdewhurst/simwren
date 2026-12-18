import { fixtures, replay } from "./replay.ts";
const legal = new Set(["burst", "latency", "reconnect", "teleport"]);
const cases = Object.entries(fixtures).map(([name, frames]) => ({ name, ...replay(frames) }));
const falsePositives = cases
  .filter(c => legal.has(c.name) && c.evidence.some(e => e.decision === "review"))
  .map(c => c.name);
const withAllowance = Object.entries(fixtures)
  .filter(
    ([name, frames]) => legal.has(name) && replay(frames, 1).evidence.some(e => e.decision === "review"),
  )
  .map(([name]) => name);
console.log(JSON.stringify({ revision: 1, cases, legalCases: legal.size, falsePositives, withAllowance }));
