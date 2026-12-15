import assert from "node:assert/strict";
import { type PrivateGame, simulate, playerView } from "simwren";
import { connect } from "simwren/client";
import { createHost, attachRoom } from "simwren/server";
import { createTraceRecorder, runBots, replayTrace, inspectTick } from "simwren/testing";

const game: PrivateGame<{ hidden: number }, number, string> = {
  slots: 2,
  tickMs: 100,
  initial: () => ({ hidden: 0 }),
  accepts: (v): v is number => v === 1,
  view: (_state, slot) => String(slot),
  step: (s, inputs) => ({ hidden: s.hidden + (inputs[0] ?? 0) }),
};
const recorder = createTraceRecorder<{ hidden: number }, number>("test", "1", game.initial());
const result = runBots(game, {
  bots: [view => Number(view) + 1, () => null],
  done: state => state.hidden === 1,
  maxTicks: 2,
  onStep: recorder.record,
});
const trace = recorder.snapshot();
assert(result.ok);
assert(replayTrace(game, trace, "1").ok);
assert.deepEqual(inspectTick(trace, 1).expectedState, result.state);
assert.deepEqual(simulate(game, [[1, null]]), result.state);
assert.equal(playerView(game, result.state, 0), "0");
assert.equal(typeof connect, "function");
assert.equal(typeof attachRoom, "function");
const { server, sockets } = createHost(game, {});
sockets.close();
server.close();

// The public API does not promise the location or signature of the internal validator.
const internal = "simwren/dist/src/testing/trace.js";
await assert.rejects(import(internal), { code: "ERR_PACKAGE_PATH_NOT_EXPORTED" });
