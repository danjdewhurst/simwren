import { buoys, hull, litBuoy, type Move, rocks, type State } from "./game.ts";

/** Steer to the lit buoy and around the rocks. `pace` is the most throttle that this captain uses. */
function captain(slot: number, pace: number) {
  return (state: State): Move | null => {
    const boat = state.boats[slot];
    const buoy = buoys[litBuoy(state) ?? -1];
    if (!boat || !buoy) return null;
    let bearing = Math.atan2(buoy.z - boat.z, buoy.x - boat.x);
    const far = Math.hypot(buoy.x - boat.x, buoy.z - boat.z);
    for (const rock of rocks) {
      const dx = rock.x - boat.x;
      const dz = rock.z - boat.z;
      const ahead = dx * Math.cos(bearing) + dz * Math.sin(bearing);
      const side = dz * Math.cos(bearing) - dx * Math.sin(bearing);
      const room = rock.radius + hull + 1.5;
      if (ahead <= 0 || ahead > far || Math.abs(side) > room) continue;
      // Aim at the nearer edge of the rock.
      const wide = Math.asin(Math.min(1, room / Math.hypot(dx, dz)));
      bearing = Math.atan2(dz, dx) + (side > 0 ? -wide : wide);
    }
    const turn = Math.atan2(Math.sin(bearing - boat.heading), Math.cos(bearing - boat.heading));
    return {
      throttle: Math.abs(turn) > 1 ? Math.min(45, pace) : pace,
      steer: Math.max(-100, Math.min(100, Math.round(turn * 200))) + 0,
    };
  };
}
export const bots = [captain(0, 100), captain(1, 92)];
