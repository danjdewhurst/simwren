import { createRandom } from "./random.ts";

export type Calendar = {
  ticksPerDay: number;
  daysPerSeason: number;
  weatherTicks: number;
  seed: number;
  westWind: number;
  eastWind: number;
};

export function parseCalendar(value: unknown): Calendar {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("Expected an environment calendar");
  const data: Record<string, unknown> = Object.fromEntries(Object.entries(value));
  function integer(key: keyof Calendar, min: number, max: number) {
    const n = data[key];
    if (typeof n !== "number" || !Number.isInteger(n) || n < min || n > max)
      throw new RangeError(`Expected environment.${key} from ${min} to ${max} (integer)`);
    return n || 0;
  }
  return {
    ticksPerDay: integer("ticksPerDay", 4, 1000000),
    daysPerSeason: integer("daysPerSeason", 1, 1000),
    weatherTicks: integer("weatherTicks", 1, 1000000),
    seed: integer("seed", 0, 0xffffffff),
    westWind: integer("westWind", -10, 10),
    eastWind: integer("eastWind", -10, 10),
  };
}

const phases = ["dawn", "day", "dusk", "night"] as const;
const seasons = ["spring", "summer", "autumn", "winter"] as const;
const skies = ["clear", "mist", "snow"] as const;
const transitions = ["day", "season", "phase", "weather", "wind"] as const;
export type Environment = {
  tick: number;
  day: number;
  season: (typeof seasons)[number];
  phase: (typeof phases)[number];
  weather: (typeof skies)[number];
  wind: { west: number; east: number };
  events: (typeof transitions)[number][];
};

// Hash each forecast interval directly. Seeking a saved tick needs no random stream.
function sample(c: Calendar, tick: number) {
  const day = Math.floor(tick / c.ticksPerDay);
  const interval = Math.floor(tick / c.weatherTicks);
  // Mix the seed first. Without this, seeds 42 and 43 give the same forecast with each pair of intervals swapped.
  let hash = Math.imul(interval ^ createRandom(c.seed).integer(2 ** 32), 0x9e3779b1);
  hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
  const bits = (hash ^ (hash >>> 13)) >>> 0;
  return {
    tick,
    day: day + 1,
    season: seasons[Math.floor(day / c.daysPerSeason) % 4] ?? "spring",
    phase: phases[Math.floor(((tick % c.ticksPerDay) * 4) / c.ticksPerDay)] ?? "dawn",
    weather: skies[bits % skies.length] ?? "clear",
    wind: {
      west: (c.westWind * (1 + ((bits >>> 8) % 3))) / 3,
      east: (c.eastWind * (1 + ((bits >>> 16) % 3))) / 3,
    },
  };
}

/** Restore a phase or advance to any absolute tick. Events describe just that tick. */
export function environmentAt(calendar: Calendar, tick: number): Environment {
  if (!Number.isSafeInteger(tick) || tick < 0)
    throw new RangeError("Expected a non-negative safe environment tick");
  const config = parseCalendar(calendar);
  const now = sample(config, tick || 0);
  const prior = tick ? sample(config, tick - 1) : now;
  const events = transitions.filter(key =>
    key === "wind"
      ? prior.wind.west !== now.wind.west || prior.wind.east !== now.wind.east
      : prior[key] !== now[key],
  );
  return { ...now, events };
}
