/**
 * Repeatable draws for game rules and tests. Store `state` in the game state and pass it back on the next tick.
 * Each generator owns its position, so one step can draw many times without editing the previous state.
 * The sequence is part of the public contract: the same seed always gives the same draws.
 *
 * Draws are predictable. Keep the seed and the position out of every player view, and never use them for secrets.
 *
 * @example
 * const random = createRandom(state.random);
 * const lane = random.integer(3);
 * return { ...state, lane, random: random.state };
 */
export function createRandom(seed: number) {
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff)
    throw new RangeError("Use an unsigned 32-bit integer seed.");
  // Adding 0 turns -0 into 0, which JSON can store.
  let state = seed + 0;

  // Mulberry32. The output mix separates nearby seeds, so 1, 2 and 3 give unrelated first draws.
  function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  }
  function integer(limit: number) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 4294967296)
      throw new RangeError("Use a whole limit from 1 to 4294967296.");
    return Math.floor(next() * limit);
  }

  return {
    /** The position to store. Pass it to createRandom to continue the sequence. */
    get state() {
      return state;
    },
    /** A number from 0 up to but not including 1. */
    next,
    /** A whole number from 0 up to but not including `limit`. */
    integer,
    /** One item from a nonempty list. */
    pick<T>(items: readonly T[]): T {
      if (!items.length) throw new RangeError("Pick from a nonempty list.");
      return items[integer(items.length)] as T;
    },
    /** A shuffled copy. Uses one draw for each item after the first. */
    shuffle<T>(items: readonly T[]): T[] {
      const result = [...items];
      for (let last = result.length - 1; last > 0; last--) {
        const other = integer(last + 1);
        [result[last], result[other]] = [result[other] as T, result[last] as T];
      }
      return result;
    },
  };
}
