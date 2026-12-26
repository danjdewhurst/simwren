/** @internal The largest command that both live hosts accept, in UTF-8 bytes of its JSON text. */
export const maxCommandBytes = 2048;

/** @internal A private room message also names its type, epoch and sequence, in fewer than 128 bytes. */
export const maxRoomMessageBytes = maxCommandBytes + 128;
