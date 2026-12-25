/** What the page and the rules share. The page must not import `game.ts`, because that brings the words. */
export const slots = 8;
export const tickMs = 100;
export const needed = 3;
export const maxGuess = 24;
/** A longer line continues in a new entity, so a change stays small. */
export const strokePoints = 64;
export const maxPoints = 3000;
export const maxStrokes = 500;
/** A point has two whole numbers from 0 to 4095: the part of the width and the part of the height. */
export const grid = 4096;

export type Point = { x: number; y: number };
export type Line = { line: string; wide: boolean; more: boolean };
export type Ink = Line | "undo" | "clear";
/** `more` means that this stroke continues the one before it. */
export type Stroke = { id: number; wide: boolean; more: boolean; points: string };

const digits = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_";
const pointSize = 4;

/** Write each point as four characters, two for each number. Every such text is a valid point. */
export const encode = (points: readonly Point[]) =>
  points
    .flatMap(({ x, y }) => [x, y])
    .map(value => `${digits[value >> 6]}${digits[value & 63]}`)
    .join("");

export function decode(text: string): Point[] {
  const number = (at: number) => digits.indexOf(text[at] ?? "") * 64 + digits.indexOf(text[at + 1] ?? "");
  return Array.from({ length: text.length / pointSize }, (_, i) => ({
    x: number(i * pointSize),
    y: number(i * pointSize + 2),
  }));
}

export const pointsIn = (strokes: readonly Stroke[]) =>
  strokes.reduce((sum, { points }) => sum + points.length / pointSize, 0);

/** A full pane takes no more ink until the drawer removes some. */
export const isFull = (strokes: readonly Stroke[]) =>
  strokes.length >= maxStrokes || pointsIn(strokes) >= maxPoints;

/** The rules and the page both apply ink with this function, so the local picture equals the later one. */
export function applyInk(strokes: readonly Stroke[], ink: Ink): readonly Stroke[] {
  if (ink === "clear") return [];
  const last = strokes.at(-1);
  if (ink === "undo") {
    const start = strokes.findLastIndex(stroke => !stroke.more);
    return strokes.slice(0, Math.max(0, start));
  }
  // Refuse every line here, or the rest of a refused new line would join the last one.
  // The command still counts, so the page never sends it again.
  if (isFull(strokes)) return strokes;
  let points = ink.line.slice(0, Math.max(0, maxPoints - pointsIn(strokes)) * pointSize);
  const more = ink.more && !!last;
  const result = [...strokes];
  if (more) {
    const space = strokePoints * pointSize - last.points.length;
    if (space) result[result.length - 1] = { ...last, points: last.points + points.slice(0, space) };
    points = points.slice(space);
  }
  if (points) result.push({ id: (last?.id ?? 0) + 1, wide: more ? last.wide : ink.wide, more, points });
  return result;
}
