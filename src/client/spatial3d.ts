type Point = { x: number; y: number; z: number };

/**
 * Stereo pan (-1 left to +1 right) and linear gain for a mono sound.
 * Use finite world coordinates and camera yaw in radians, from -Z toward -X.
 * Gain falls from 1 at the listener to 0.5 at halfDistance world units.
 * Vertical separation reduces the stereo spread. Coincident points are centred.
 */
export function spatialMix(listener: Point, yaw: number, source: Point, halfDistance = 6) {
  if (!Number.isFinite(halfDistance) || halfDistance <= 0) {
    throw new RangeError("Sound halfDistance must be finite and positive");
  }
  const x = source.x - listener.x;
  const y = source.y - listener.y;
  const z = source.z - listener.z;
  const distance = Math.hypot(x, y, z);
  const right = x * Math.cos(yaw) - z * Math.sin(yaw);
  return {
    pan: distance === 0 ? 0 : Math.max(-1, Math.min(1, right / distance)),
    gain: 1 / (1 + distance / halfDistance),
  };
}
