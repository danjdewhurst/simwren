import assert from "node:assert/strict";
import test from "node:test";
import { course, courses } from "../examples/vehicles/courses.ts";
import { createVehicle, type VehicleConfig } from "../src/vehicles.ts";

const car = { kind: "car", seats: 3, acceleration: 10, drag: 1, traction: 1, suspension: 40 } as const;
const flat = { surface: () => 0, exitHeight: () => 0 };
const host = createVehicle(car, flat);
const here = { x: 0, y: 0.75, z: 0 };
const players = [here, here];
const seat = (seat: number) => ({ type: "seat", seat });
const exit = { type: "exit" };
const drive = { type: "drive", throttle: 1, steer: 1, pitch: 0 };
const parked = host.initial(here);
const full = host.step(parked, players, [seat(0), seat(1)]);

test("the host resolves conflicts by slot and only the driver supplies controls", () => {
  const contested = host.step(parked, players, [seat(0), seat(0)]);
  assert.deepEqual(contested.seats, [0, null, null]);
  assert.deepEqual(host.step(contested, players, [null, drive]), host.step(contested, players, [null, null]));
  assert.equal(host.step(full, players, [null, drive]).speed, 0);
  assert.ok(host.step(full, players, [drive, null]).speed > 0);
  assert.deepEqual(host.step(full, players, [seat(1), seat(0)]).seats, full.seats);
  assert.deepEqual(host.step(full, players, [null, seat(2)]).seats, [0, null, 1]);
  assert.deepEqual(host.step(parked, [{ ...here, x: 3 }], [seat(0)]).seats, parked.seats);
  assert.deepEqual(host.step({ ...parked, speed: 2 }, [here], [seat(0)]).seats, parked.seats);
});

test("disconnect drops queued commands and frees the seat without automatic promotion", () => {
  const moving = host.step(full, players, [drive, null]);
  const coast = host.step(moving, [null, here], [drive, drive]);
  assert.ok(coast.speed < moving.speed);
  assert.deepEqual(coast.seats, [null, 1, null]);
  assert.deepEqual(coast.exits, []);
  const switched = host.step(moving, [null, here], [drive, seat(0)]);
  assert.deepEqual(switched.seats, [1, null, null]);
  assert.equal(switched.speed, coast.speed);
  assert.equal(
    host.step(switched, players, [drive, null]).speed,
    host.step(switched, players, [null, null]).speed,
  );
  assert.ok(host.step(switched, players, [null, drive]).speed > coast.speed);
  assert.deepEqual(host.step(full, [here, null], [null, seat(2)]).seats, [0, null, null]);
});

test("exits require a slow vehicle, safe height and distinct free footprints", () => {
  const both = host.step(full, players, [exit, exit]);
  assert.deepEqual(both.exits, [
    { slot: 0, position: { x: 0, y: 0, z: -2 } },
    { slot: 1, position: { x: 0, y: 0, z: 2 } },
  ]);
  assert.deepEqual(host.step(both, players, [exit, null]).exits, []);
  for (const height of [null, NaN, 5]) {
    const blocked = createVehicle(car, { ...flat, exitHeight: () => height });
    assert.deepEqual(blocked.step(full, players, [exit, exit]).seats, full.seats);
  }
  const dock = createVehicle(car, { ...flat, exitHeight: (_, z) => (z < 0 ? null : 0) });
  assert.deepEqual(dock.step(full, players, [exit, exit]).seats, [null, 1, null]);
  assert.deepEqual(dock.step(full, [...players, { x: 0.5, z: 2.5, y: 0 }], [exit, null, null]).exits, []);
  for (const change of [{ speed: 1 }, { verticalSpeed: -2 }, { y: 10 }]) {
    assert.deepEqual(host.step({ ...full, ...change }, players, [exit, null]).seats, full.seats);
  }
});

test("reject malformed controls, spoofed authority, invalid tuning and mismatched frames", () => {
  for (const input of [
    null,
    [],
    seat(-1),
    seat(-0),
    { ...drive, steer: -0 },
    seat(0.5),
    seat(3),
    { ...exit, position: here },
    { ...seat(0), slot: 1 },
    { ...drive, throttle: -1 },
    { ...drive, pitch: NaN },
    { ...drive, steer: 2 },
    { ...drive, steer: "1" },
    { ...drive, slot: 0 },
  ]) {
    assert.equal(host.accepts(input), false);
    assert.deepEqual(host.step(full, players, [input, null]), host.step(full, players, [null, null]));
  }
  for (const change of [{ traction: 2 }, { suspension: Infinity }, { seats: 0 }, { drag: -1 }])
    assert.throws(() => createVehicle({ ...car, ...change }, flat), RangeError);
  assert.throws(() => host.step(full, players, []), RangeError);
});

test("contact, traction, suspension, displacement and lift change the motion", () => {
  function run(config: VehicleConfig, y: number, speed = 0) {
    return createVehicle(config, flat).step({ ...full, y, speed }, players, [drive, null]);
  }
  assert.equal(run(car, 2).speed, 0);
  assert.equal(run({ ...car, traction: 0 }, 0.7).speed, 0);
  assert.ok(run(car, 0.7).verticalSpeed > run({ ...car, suspension: 10 }, 0.7).verticalSpeed);
  const boat = { ...car, kind: "boat", buoyancy: 30 } as const;
  assert.ok(run(boat, -0.5).verticalSpeed > 0);
  assert.ok(run({ ...boat, buoyancy: 10 }, -0.5).verticalSpeed < 0);
  assert.ok(run(boat, 1).verticalSpeed < 0);
  const plane = { ...car, kind: "aircraft", lift: 0.03 } as const;
  assert.equal(run(plane, 0).y, 0);
  assert.ok(run(plane, 0, 20).y > 0);
  assert.equal(run({ ...plane, lift: 0 }, 0, 20).y, 0);
});

for (const config of courses)
  test(`${config.kind} repeats every course tick from JSON`, () => {
    const { vehicle, spawn, frames } = course(config);
    const replay: typeof frames = JSON.parse(JSON.stringify(frames));
    let state = vehicle.initial(spawn);
    let copy = vehicle.initial(spawn);
    const heights = [];
    for (const [tick, frame] of frames.entries()) {
      const before = structuredClone(state);
      const next = vehicle.step(state, frame.players, frame.inputs);
      assert.deepEqual(state, before);
      state = next;
      const recorded = replay[tick];
      assert.ok(recorded);
      copy = vehicle.step(copy, recorded.players, recorded.inputs);
      assert.deepEqual(copy, state);
      heights.push(state.y);
    }
    assert.deepEqual(frames, replay);
    assert.deepEqual(state.seats, [0, null, 1]);
    assert.ok(state.x > 70 && state.z > 25);
    if (config.kind === "car") assert.ok(Math.max(...heights) > 1.1 && state.y < 0.9);
    if (config.kind === "boat") assert.ok(Math.min(...heights) < -0.5 && Math.max(...heights) > -0.1);
    if (config.kind === "aircraft") assert.ok(state.y > 10);
  });

test("an abandoned car coasts to a safe passenger exit before slot reuse", () => {
  for (const drag of [0, Number.MIN_VALUE, 0.09])
    assert.throws(() => createVehicle({ ...car, drag }, flat), /drag/);
  const slow = createVehicle({ ...car, drag: 0.1 }, flat);
  let state = slow.step({ ...full, speed: 1 }, [null, here], [drive, exit]);
  assert.deepEqual(state.seats, [null, 1, null]);
  const stranger = { ...here, x: 100 };
  for (let i = 0; i < 480 && !state.exits.length; i++)
    state = slow.step(state, [stranger, here], [drive, exit]);
  assert.equal(state.exits[0]?.slot, 1);
  assert.deepEqual(state.seats, [null, null, null]);
});

test("a host can veto one approach to the same exit point", () => {
  const vehicle = createVehicle(car, {
    ...flat,
    exitHeight: (_, z, _slot, origin) => (z === 0 && origin.z < 0 ? 0 : null),
  });
  assert.equal(vehicle.step({ ...full, z: 2 }, players, [exit, null]).exits.length, 0);
  assert.equal(vehicle.step({ ...full, z: -2 }, players, [exit, null]).exits[0]?.position.z, 0);
});

test("a zero spring never multiplies an overflowing depth", () => {
  const boat = createVehicle(
    { ...car, kind: "boat", buoyancy: 0 },
    { ...flat, surface: () => Number.MAX_VALUE },
  );
  const next = boat.step({ ...full, y: -Number.MAX_VALUE }, players, [null, null]);
  assert(Number.isFinite(next.verticalSpeed) && Number.isFinite(next.y));
});

test("a world that returns negative zero never puts it in the state", () => {
  const zero = { surface: () => -0, exitHeight: () => -0 };
  const plane = createVehicle({ ...car, kind: "aircraft", lift: 0.1 }, zero);
  let state = plane.initial({ x: -0, y: -0, z: -0 });
  assert.deepEqual(state, JSON.parse(JSON.stringify(state)));
  for (const input of [seat(0), drive, exit]) {
    state = plane.step(state, [here], [input]);
    assert.deepEqual(state, JSON.parse(JSON.stringify(state)));
  }
  assert.deepEqual(state.exits[0]?.position.y, 0);
});
