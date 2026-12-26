// JavaScript lets each engine choose the last digits of Math.sin, Math.cos and Math.atan2. In Node they differ
// between arm64 and x64, so a trace could fail to replay. These functions use only arithmetic and rounding that the
// language defines exactly.

// π/2 in three parts. A whole number below 2^20 times the first or the second part is exact.
const high = 1.5707963267341256,
  middle = 6.077100506303966e-11,
  low = 2.0222662487959506e-21;

/** The sine of `x`, or of `x` plus a number of quarter turns. */
function wave(x: number, quarters: number) {
  // A large angle has a coarse last digit. The remainder changes it by less than that.
  if (Math.abs(x) > 1e6) x %= 2 * Math.PI;
  const turns = Math.round(x * (2 / Math.PI));
  // The angle that remains is `r` plus the small `rest`, from -π/4 to π/4.
  const a = x - turns * high,
    b = turns * middle,
    c = a - b,
    d = a - c - b - turns * low,
    r = c + d,
    rest = c - r + d;
  const z = r * r;
  const quarter = (turns + quarters) & 3;
  let result: number;
  if (quarter & 1) {
    const half = z / 2,
      top = 1 - half;
    const series =
      1 / 24 +
      z *
        (-1 / 720 +
          z *
            (1 / 40320 +
              z * (-1 / 3628800 + z * (1 / 479001600 + z * (-1 / 87178291200 + z / 20922789888000)))));
    // Add the parts from small to large, so the result keeps the digits that 1 - half drops.
    result = top + (1 - top - half + (z * z * series - r * rest));
  } else {
    const series =
      -1 / 6 +
      z *
        (1 / 120 +
          z *
            (-1 / 5040 +
              z *
                (1 / 362880 +
                  z *
                    (-1 / 39916800 +
                      z * (1 / 6227020800 + z * (-1 / 1307674368000 + z / 355687428096000))))));
    result = r + (r * z * series + rest * (1 - z / 2));
  }
  // Adding 0 turns -0 into 0, which JSON can store.
  return (quarter & 2 ? -result : result) + 0;
}

/** The sine of an angle in radians. */
export function sin(angle: number) {
  return wave(angle, 0);
}

/** The cosine of an angle in radians. */
export function cos(angle: number) {
  return wave(angle, 1);
}

// The arctangent of 0, 1/4, 1/2, 3/4 and 1.
const steps = [0, 0.24497866312686414, 0.4636476090008061, 0.6435011087932844, Math.PI / 4];

/** The angle of the point (`x`, `y`) in radians, from -π to π. Note that `y` comes first. */
export function atan2(y: number, x: number) {
  const across = Math.abs(x),
    up = Math.abs(y);
  let long = Math.max(across, up),
    short = Math.min(across, up);
  if (long > 1e300 || long < 1e-300) {
    if (long === 0) return 0;
    // The sums below overflow or lose digits here. A power of two (2^64) moves the point and keeps its angle.
    const scale = long > 1 ? 1 / 4 : 0x10000000000000000;
    long *= scale;
    short *= scale;
  }
  // Turn the point by the nearest step, so the rest of the angle is small and its series is short.
  const step = Math.round((short / long) * 4);
  const t = (short - (step / 4) * long) / (long + (step / 4) * short);
  const z = t * t;
  const series =
    -1 / 3 +
    z *
      (1 / 5 +
        z * (-1 / 7 + z * (1 / 9 + z * (-1 / 11 + z * (1 / 13 + z * (-1 / 15 + z * (1 / 17 - z / 19)))))));
  let angle = (steps[step] as number) + (t + t * z * series);
  if (up > across) angle = Math.PI / 2 - angle;
  if (x < 0) angle = Math.PI - angle;
  return (y < 0 ? -angle : angle) + 0;
}
