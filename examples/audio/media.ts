// Write small synthetic clips for the audio example: an effect and two music loops as WAV files.
// Usage from the checkout: node examples/audio/media.ts GAME_DIRECTORY
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chime } from "../assets/media.ts";

const rate = 24_000;

/** Encode 16-bit mono PCM at 24 kHz. Each note plays for `beat` seconds at its frequency in Hz. */
export function loop(notes: readonly number[], beat: number) {
  const perNote = Math.round(rate * beat);
  const samples = perNote * notes.length;
  const data = Buffer.alloc(44 + samples * 2);
  data.write("RIFF", 0, "latin1");
  data.writeUInt32LE(36 + samples * 2, 4);
  data.write("WAVEfmt ", 8, "latin1");
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20);
  data.writeUInt16LE(1, 22);
  data.writeUInt32LE(rate, 24);
  data.writeUInt32LE(rate * 2, 28);
  data.writeUInt16LE(2, 32);
  data.writeUInt16LE(16, 34);
  data.write("data", 36, "latin1");
  data.writeUInt32LE(samples * 2, 40);
  for (let index = 0; index < samples; index++) {
    const note = notes[Math.floor(index / perNote)] as number;
    const within = (index % perNote) / perNote;
    // Fade each note in and out so the loop has no clicks.
    const envelope = Math.min(1, within * 20, (1 - within) * 20);
    const value = Math.sin((2 * Math.PI * note * index) / rate) * 6_000 * envelope;
    data.writeInt16LE(Math.round(value), 44 + index * 2);
  }
  return data;
}

/** A two-second loop for play. */
export const theme = () => loop([220, 277, 330, 277], 0.5);

/** A one-and-a-half-second loop after a win. */
export const finale = () => loop([440, 554, 659], 0.5);

/** Write the three files that examples/audio/assets.json declares. */
export function writeAudio(directory: string) {
  mkdirSync(join(directory, "assets"), { recursive: true });
  writeFileSync(join(directory, "assets/chime.wav"), chime());
  writeFileSync(join(directory, "assets/theme.wav"), theme());
  writeFileSync(join(directory, "assets/finale.wav"), finale());
}

if (import.meta.main) {
  const [directory] = process.argv.slice(2);
  if (!directory) {
    console.error("Usage: node examples/audio/media.ts GAME_DIRECTORY");
    process.exitCode = 2;
  } else writeAudio(directory);
}
