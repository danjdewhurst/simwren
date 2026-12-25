export const tickMs = 40;
const second = 1000 / tickMs;
export const startTicks = 2 * second;
export const roundTicks = 90 * second;
export const restTicks = 6 * second;
/** A courier is safe for this long after a hit. */
export const safeTicks = second;

/** The hits that win a duel, and the lanterns that finish a solo round. */
export const goalOf = ({ solo }: { solo: boolean }) => (solo ? 10 : 5);
