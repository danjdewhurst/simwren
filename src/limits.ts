/** @internal The largest command that both live hosts accept, in UTF-8 bytes of its JSON text. */
export const maxCommandBytes = 2048;

/** @internal A private room message also names its type, epoch and sequence, in fewer than 128 bytes. */
export const maxRoomMessageBytes = maxCommandBytes + 128;

/**
 * @internal True if a decoded command exceeds the limit. `received` is the size of the message that held it.
 * JSON.stringify writes a number such as 1e20 with up to 21 digits, so the text can grow, but never sixfold.
 */
export function tooLarge(input: unknown, received: number) {
  return (
    received * 6 > maxCommandBytes && new TextEncoder().encode(JSON.stringify(input)).length > maxCommandBytes
  );
}

/** @internal Name the size of a command that a live host would refuse. */
export function oversize(text: string) {
  // A UTF-16 unit takes at most three bytes, so most commands need no count.
  if (text.length * 3 <= maxCommandBytes) return undefined;
  const bytes = new TextEncoder().encode(text).length;
  return bytes > maxCommandBytes
    ? `has ${bytes} bytes of JSON text. A live room accepts at most ${maxCommandBytes}`
    : undefined;
}
