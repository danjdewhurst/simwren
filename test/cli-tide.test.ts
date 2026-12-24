import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import test from "node:test";
import { command, commandHere, temporaryTrace } from "./cli-process.ts";

const tideCall = ["playtest", "--game", "tide-call"];

test("Tide Call reports its seed and reproduces the same private trace across processes", async t => {
  const file = temporaryTrace(t);
  const copy = temporaryTrace(t);
  const summary = { ok: true, repeatable: true, seed: "port", ticks: 5, scores: [3, 2], winner: 0 };
  assert.deepEqual(command([...tideCall, "--seed", "port", "--record", file]), summary);
  assert.deepEqual(await commandHere([...tideCall, "--seed", "port", "--record", copy]), summary);
  if (process.platform !== "win32")
    for (const path of [file, copy]) assert.equal(statSync(path).mode & 0o777, 0o600);
  const trace = JSON.parse(readFileSync(file, "utf8"));
  assert.deepEqual(trace, JSON.parse(readFileSync(copy, "utf8")));
  assert.equal(trace.gameId, "tide-call");
  assert.equal(trace.initialState.seed, "port");
  assert.deepEqual(await commandHere(["replay", file]), {
    ok: true,
    ticks: 5,
    recordedRulesRevision: "2",
    rulesRevision: "2",
  });
  assert.deepEqual(await commandHere(["inspect", file, "--tick", "5"]), {
    ok: true,
    tick: 5,
    ...trace.steps[4],
  });
  assert.deepEqual(await commandHere(tideCall), await commandHere([...tideCall, "--seed", "harbour"]));
  assert.equal((await commandHere([...tideCall, "--seed", "A_0-".repeat(16)])).seed, "A_0-".repeat(16));
  assert.equal((await commandHere([...tideCall, "--seed=--json"])).seed, "--json");
});

test("playtest rejects invalid game and seed arguments before publication", async t => {
  const file = temporaryTrace(t);
  for (const args of [
    ["playtest", "--game", "unknown"],
    ["playtest", "--game", "seed-dash", "--seed", "port"],
    ["playtest", "--seed", "port"],
    [...tideCall, "--game", "seed-dash"],
    [...tideCall, "--seed"],
    [...tideCall, "--seed", "port", "--seed", "reef"],
    ...["", "a".repeat(65), "private seed", "é"].map(seed => [...tideCall, "--seed", seed]),
  ]) {
    const failure = await commandHere([...args, "--record", file], 2);
    assert.doesNotMatch(JSON.stringify(failure), /private seed/);
    assert(!existsSync(file));
  }
});

test("Tide Call replay validates the recorded seed and reconstructs the initial deal", async t => {
  const file = temporaryTrace(t);
  await commandHere([...tideCall, "--seed", "port", "--record", file]);
  const trace = JSON.parse(readFileSync(file, "utf8"));
  for (const initialState of [null, {}, { seed: 123 }, { seed: "private seed" }]) {
    writeFileSync(file, JSON.stringify({ ...trace, initialState }));
    const failure = await commandHere(["replay", file], 1);
    assert.equal(failure.code, "trace");
    assert.equal(failure.path, "$.initialState.seed");
    assert.doesNotMatch(JSON.stringify(failure), /private seed/);
    assert.deepEqual((await commandHere(["inspect", file, "--tick", "0"])).expectedState, initialState);
  }

  trace.initialState.seed = "reef";
  writeFileSync(file, JSON.stringify(trace));
  const initial = await commandHere(["replay", file], 1);
  assert.equal(initial.code, "initial");
  assert.equal(initial.tick, 0);
  assert.equal(initial.path, "$.dealId");
  assert.equal(initial.expected, trace.initialState.dealId);
  assert.notEqual(initial.actual, initial.expected);
});

test("Tide Call replay detects a rule change at the first affected round", async t => {
  const file = temporaryTrace(t);
  await commandHere([...tideCall, "--seed", "port", "--record", file]);
  const trace = JSON.parse(readFileSync(file, "utf8"));
  trace.rulesRevision = "old";
  writeFileSync(file, JSON.stringify(trace));
  assert.equal((await commandHere(["replay", file])).recordedRulesRevision, "old");

  const edited = `
    import { registerHooks } from "node:module";
    registerHooks({
      load(url, context, next) {
        if (!url.endsWith("/tide-call/game.ts")) return next(url, context);
        return { shortCircuit: true, format: "module", source: \`
          import { createTideCall as original } from "\${url}?original";
          export * from "\${url}?original";
          export function createTideCall(seed) {
            const game = original(seed);
            return { ...game, step(state, inputs) {
              const result = game.step(state, inputs);
              if (state.round === 2) result.scores[0]++;
              return result;
            }};
          }
        \` };
      }
    });
  `;
  const failure = command(["replay", file], 1, edited);
  assert.equal(failure.code, "divergence");
  assert.equal(failure.tick, 2);
  assert.equal(failure.path, "$.scores[0]");
  assert.equal(failure.expected, 0);
  assert.equal(failure.actual, 1);
  assert.equal(failure.recordedRulesRevision, "old");
  assert.equal(failure.rulesRevision, "2");
  assert.deepEqual(failure.inputs, trace.steps[1].inputs);
});
