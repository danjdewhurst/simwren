# Vehicle controllers

Use `simwren/vehicles` in a headless host. Each controller steps one vehicle at 60 Hz. The module adds no runtime dependencies and requires no renderer.

[Harbour Run](https://github.com/danjdewhurst/simwren/blob/main/examples/harbour/README.md) is a complete two-player boat race on this controller. It adds the parts that the controller leaves to the host: contacts with rocks, quays and other boats, prediction in the browser and a 3D view.

<!-- guide: sdk -->
```ts
import { createVehicle } from "simwren/vehicles";

const car = createVehicle(
  { kind: "car", seats: 3, acceleration: 12, drag: 0.5, suspension: 64, traction: 0.85 },
  { surface: () => 0, exitHeight: (x, z) => Math.abs(z) < 4 ? 0 : null },
);
const start = { x: 0, y: 0.85, z: 0 };
const occupied = car.step(car.initial(start), [start, start], [
  { type: "seat", seat: 0 }, { type: "seat", seat: 1 },
]);
const next = car.step(occupied, [start, start], [
  { type: "drive", throttle: 1, steer: 0, pitch: 0 }, null,
]);
```

## Host contract

Supply trusted state and two arrays in host slot order. The first array contains each connected player's foot position in metres (ignored for occupants) or null on disconnect. The second contains one command or null per slot. Use `accepts` as the structural predicate for JSON commands. The step checks it again, ignores invalid or unauthorized commands and returns fresh state. Never take the roster, slot number or exit coordinates from a client.

- A disconnect releases the seat before commands, even with a queued command. A null command keeps the seat. No driver command means zero throttle, steer and pitch. Drag still applies.
- A `seat` request claims a vacant zero-based index. The lowest eligible slot wins a conflict. New occupants must be within 2.5 m. Passengers and drivers can change seats in motion. A failed change preserves the old seat. Only seat 0 can drive, starting on the tick after a claim.
- Entry and `{ type: "exit" }` require forward and absolute vertical speeds at most 0.5 m/s. The controller tries both sides 2 m from the centre, negative local Z first. Supply a deterministic `exitHeight(x, z, slot, origin)` that checks walkable ground, clearance and obstacles along the path. Return null to veto. The controller rejects nonfinite heights, drops or rises over 1 m and footprint overlap with people on foot or earlier exits. If both fail, the occupant stays aboard. Apply each returned `exits` position to its slot before the next tick. The list lasts one tick.

The host must feed disconnects explicitly. Pass a null position for at least one step before a new player takes a reused slot. Otherwise the new player inherits the former occupant’s seat. Generic game input alone cannot distinguish silence from disconnect. Record roster changes and positions with commands for replay. For multiple vehicles, the host must enforce exclusive occupancy across vehicles and reserve exit space across steps.

## Motion and limits

All parameters are required. Set 1–32 whole seats, acceleration 0–100 m/s² and linear drag 0.1–10 per second. Positive drag lets an abandoned vehicle coast below the boarding speed. Use positive zero for neutral controls because JSON loses the sign of negative zero. Throttle spans 0–1. Steer and pitch span −1 to 1. Heading starts along +X in radians and turns toward +Z for positive steer. Y points up. Forward speed caps at 100 m/s and vertical speed at ±50 m/s. Gravity is 9.81 m/s². Supply a finite `surface(x, z)` height over the whole course. The same steps give the same state on every computer. If a surface needs a wave, use [`sin` from `simwren/physics`](sdk-rules.md#angles-and-directions), not `Math.sin`.

| Kind | Parameters | Model |
| --- | --- | --- |
| car | suspension 0–400 s⁻², traction 0–1 | A damped spring supports a body within 1 m of the road. Traction scales thrust and turn rate only in contact. |
| boat | buoyancy 0–400 s⁻² | A damped force scales with submerged depth below the water surface. Zero buoyancy lets the boat sink. |
| aircraft | lift 0–1 m⁻¹ | Upward acceleration equals lift times speed squared times (1 + pitch). The runway stops descent. |

These are point models for open courses. They omit obstacle impacts, roll and wheel geometry. The controller copies configuration. Invalid numeric settings, nonfinite spawn or surface coordinates and mismatched frame lengths throw RangeError. Unknown kinds throw TypeError.

## Headless replay and cost

Run `node examples/vehicles/run.ts` from the checkout. The example crosses a road hump, follows waves and takes off from a runway. Each course compares 480 live ticks with replay from JSON, then times 200 laps (96,000 ticks per vehicle) with two players and three seats. The JSON report includes mean microseconds per tick, including seat checks and physics, excluding serialization, assertions, network and display. Run `node --test test/vehicles.test.ts` for the host and motion regressions.

One Linux run on Node 26.15.1 measured 0.54 µs per car tick, 0.34 µs per boat tick and 0.49 µs per aircraft tick. These figures describe the sample courses only. Host load, terrain queries and runtime warmup affect the result.
