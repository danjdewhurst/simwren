import assert from "node:assert/strict";
import test from "node:test";
import { pressCounter } from "../examples/press-counter.ts";

test("a press counter continues after the ID that the room handled and never goes back", () => {
  const presses = pressCounter();
  assert.equal(presses.last, 0);
  assert.equal(presses.next(), 1);
  assert.equal(presses.last, 1);
  // A reloaded page starts below the room.
  presses.resume(7);
  assert.equal(presses.next(), 8);
  // A new round or a late snapshot holds a lower ID.
  presses.resume(0);
  presses.resume(8);
  assert.equal(presses.last, 8);
  assert.equal(presses.next(), 9);
});
