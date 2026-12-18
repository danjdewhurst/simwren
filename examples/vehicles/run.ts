import assert from "node:assert/strict";
import { course, courses } from "./courses.ts";

const results = courses.map(config => {
  const { vehicle, spawn, frames } = course(config);
  let state = vehicle.initial(spawn);
  const live = frames.map(frame => {
    state = vehicle.step(state, frame.players, frame.inputs);
    return state;
  });
  const replay: typeof frames = JSON.parse(JSON.stringify(frames));
  let copy = vehicle.initial(spawn);
  for (const [tick, frame] of replay.entries()) {
    copy = vehicle.step(copy, frame.players, frame.inputs);
    assert.deepEqual(copy, live[tick], `${config.kind} replay tick ${tick + 1}`);
  }

  const laps = 200;
  const start = performance.now();
  for (let lap = 0; lap < laps; lap++) {
    state = vehicle.initial(spawn);
    for (const frame of frames) state = vehicle.step(state, frame.players, frame.inputs);
  }
  const usPerTick = ((performance.now() - start) * 1000) / (laps * frames.length);
  return { kind: config.kind, replayedTicks: frames.length, laps, usPerTick, final: state };
});
console.log(JSON.stringify(results, null, 2));
