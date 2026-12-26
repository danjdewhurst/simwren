import { sin } from "../../src/trig.ts";
import { createVehicle, type VehicleConfig, type VehicleInput } from "../../src/vehicles.ts";

export const courses: VehicleConfig[] = [
  { kind: "car", seats: 3, acceleration: 12, drag: 0.5, suspension: 64, traction: 0.85 },
  { kind: "boat", seats: 3, acceleration: 8, drag: 0.6, buoyancy: 32 },
  { kind: "aircraft", seats: 3, acceleration: 10, drag: 0.4, lift: 0.018 },
];

export function course(config: VehicleConfig) {
  const vehicle = createVehicle(config, {
    surface(x) {
      if (config.kind === "boat") return 0.3 * sin(x / 3);
      if (config.kind === "car" && x > 8 && x < 16) return 0.4 * sin((Math.PI * (x - 8)) / 8);
      return 0;
    },
    // Only the start area has a clear verge, dock or apron.
    exitHeight: (x, z) => (Math.abs(x) < 4 && Math.abs(z) < 3 ? 0 : null),
  });
  const spawn = { x: 0, y: config.kind === "car" ? 0.85 : config.kind === "boat" ? -0.3 : 0, z: 0 };
  const frames = Array.from({ length: 480 }, (_, tick) => {
    const driver: VehicleInput =
      tick === 0
        ? { type: "seat", seat: 0 }
        : {
            type: "drive",
            throttle: tick < 420 ? 1 : 0,
            steer: tick >= 150 && tick < 240 ? 0.35 : 0,
            pitch: tick < 320 ? 0.6 : 0,
          };
    const passenger: VehicleInput | null =
      tick === 0 ? { type: "seat", seat: 1 } : tick === 100 ? { type: "seat", seat: 2 } : null;
    return { players: [spawn, spawn], inputs: [driver, passenger] };
  });
  return { vehicle, spawn, frames };
}
