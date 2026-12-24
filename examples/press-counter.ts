/**
 * Number the presses of one player. The rules act on an ID only once and ignore an older one, so a delayed or
 * repeated command cannot act twice. The room keeps that ID with the seat, but a reloaded page counts from zero.
 */
export function pressCounter() {
  let last = 0;
  return {
    /** The latest ID, or 0 before the first press. */
    get last() {
      return last;
    },
    next: () => ++last,
    /** Continue after the ID that the room handled for this seat. */
    resume(handled: number) {
      last = Math.max(last, handled);
    },
  };
}
