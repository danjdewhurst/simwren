import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runBalance } from "simwren/balance";
import { createLocalSaveStore, upgradeSave } from "simwren/server";
import { createVehicle } from "simwren/vehicles";

const car = createVehicle(
  { kind: "car", seats: 1, acceleration: 12, drag: 0.5, suspension: 64, traction: 0.85 },
  { surface: () => 0, exitHeight: () => null },
);
const parked = car.initial({ x: 0, y: 0.85, z: 0 });
const seated = car.step(parked, [parked], [{ type: "seat", seat: 0 }]);
assert(car.step(seated, [parked], [{ type: "drive", throttle: 1, steer: 0, pitch: 0 }]).speed > 0);

const batch = await runBalance(new URL("./game.ts", import.meta.url), {
  gameId: "trial", rulesRevision: "1", variants: ["private"], strategies: ["a", "b"],
  firstSeed: 0, pairs: 1, maxTicks: 1,
});
assert.equal(batch.results[0].objectives, 2);

const original = readFileSync("save-v1.json", "utf8");
const { gameId, profile, progress } = JSON.parse(original);
const store = createLocalSaveStore("saves");
try {
  await store.write(gameId, profile, original);
  const options = { store, gameId, accepts: value => value?.points === progress.points };
  assert.equal(await upgradeSave(options, profile, 2), "upgraded");
  assert.equal(await upgradeSave(options, profile, 2), "unchanged");
  const restored = JSON.parse(await store.read(gameId, profile));
  assert.equal(restored.version, 2);
  assert.deepEqual(restored.progress, progress);
} finally {
  await store.close();
}
