import {
  type Camera,
  type Clip,
  type canvas2d,
  follow,
  type Layered,
  type Sheet,
} from "../../src/client/ui.ts";
import type { Snapshot } from "../../src/game.ts";
import { type Level, tileAt } from "../../src/level.ts";
import { isolate } from "../player-names.ts";
import { type Burrow, levels, player, seedTotal } from "./game.ts";

// Draw a Burrow Run snapshot and describe it in text. Animation time and the camera are display state: the
// caller owns them and game state never sees them. The same snapshot, time and camera give the same picture.

/** World units per tile. A 16-pixel sprite frame draws at twice its size. */
export const tile = 32;
export const names = ["Coral", "Sky"];
/** The partner's own name in a private room, or the name of the wren. */
const nameOf = (slot: number, given: Snapshot<Burrow>["names"]) => {
  const name = given?.[slot];
  return name ? isolate(name) : names[slot];
};
export const colors = ["#ff946c", "#82d5ff"];
export const titles: Record<string, string> = { meadow: "The Meadow", hollow: "The Hollow" };
/** The sprite sheet layout. `sprites.ts` paints it and the clips below read it. */
export const sheetLayout = { frameSize: 16, columns: 4, rows: { coral: 0, sky: 1, seed: 2 } } as const;
const row = (index: number, fps: number): Clip => ({
  frames: Array.from({ length: sheetLayout.columns }, (_, column) => index * sheetLayout.columns + column),
  fps,
});
/** Clips in the sprite sheet: one row per wren, then the seed row. */
export const clips: { wren: readonly Clip[]; seed: Clip } = {
  wren: [row(sheetLayout.rows.coral, 6), row(sheetLayout.rows.sky, 6)],
  seed: row(sheetLayout.rows.seed, 4),
};
/** Draw order. The edge markers draw after the world, outside the camera. */
export const layer = { ground: 0, door: 1, seed: 2, wren: 3 } as const;
/** A reduced-motion camera moves only when the local wren comes this many tiles from the view edge. */
export const edgeTiles = 1.5;

const palette: Record<string, [string, string]> = {
  wall: ["#3b2a20", "#4a3628"],
  grass: ["#2b5946", "#305f4b"],
  moss: ["#284636", "#2d4d3b"],
  water: ["#1d4f6b", "#225a78"],
};

type Art = ReturnType<typeof canvas2d>;
type Size = { readonly width: number; readonly height: number };

export function levelOf(state: Burrow): Level {
  const found = levels.get(state.world.level);
  if (!found) throw new Error(`Burrow Run has no level ${state.world.level}`);
  return found;
}

export function worldSize(level: Level) {
  return { width: (level.tiles[0]?.length ?? 0) * tile, height: level.tiles.length * tile };
}

const center = (x: number, y: number) => ({ x: (x + 0.5) * tile, y: (y + 0.5) * tile });
const slotOf = (id: string) => Number(id.slice("player-".length));

/** The center of the local wren's tile in world units. */
export function focus(snapshot: Snapshot<Burrow>) {
  const me = player(snapshot.state, snapshot.slot);
  return center(me.x, me.y);
}

/** The camera that centers the local wren and keeps the level in view. `canvas` is the canvas size. */
export function cameraTarget(snapshot: Snapshot<Burrow>, canvas: Size) {
  return follow(focus(snapshot), canvas, worldSize(levelOf(snapshot.state)));
}

/**
 * Move the camera one animation frame toward `target`. The first frame and a level change jump to the target.
 * Otherwise the camera eases toward it. With reduced motion the camera stays still until the local wren, at
 * `focus`, comes within `edgeTiles` of the view edge. Then it centers the wren again in one move.
 */
export function nextCamera(
  previous: Required<Camera> | undefined,
  target: Required<Camera>,
  step: {
    levelChanged: boolean;
    /** Milliseconds since the previous frame. */
    elapsed: number;
    reduced: boolean;
    focus: { x: number; y: number };
    canvas: Size;
  },
): Required<Camera> {
  if (!previous || step.levelChanged || previous.zoom !== target.zoom) return target;
  const { zoom } = target;
  if (step.reduced) {
    const margin = edgeTiles * tile * zoom;
    const axis = (from: number, to: number, at: number, size: number) => {
      const offset = (at - from) * zoom;
      return offset < margin || offset > size - margin ? to : from;
    };
    return {
      x: axis(previous.x, target.x, step.focus.x, step.canvas.width),
      y: axis(previous.y, target.y, step.focus.y, step.canvas.height),
      zoom,
    };
  }
  const k = 1 - Math.exp(-Math.max(0, step.elapsed) / 120);
  // Settle on the target once the camera is within half a canvas pixel of it.
  const ease = (from: number, to: number) => (Math.abs(to - from) * zoom < 0.5 ? to : from + (to - from) * k);
  return { x: ease(previous.x, target.x), y: ease(previous.y, target.y), zoom };
}

/** The wren's box in world units. The two wrens stand apart a little so both stay visible on one tile. */
export function wrenBox(x: number, y: number, slot: number) {
  return { x: x * tile + (slot ? 4 : -4), y: y * tile, width: tile, height: tile };
}

/** The end-of-round result from the local player's view, or null during play. */
export function result(state: Burrow, slot: number, given?: Snapshot<Burrow>["names"]): string | null {
  if (state.winner === null) return null;
  if (state.winner === "draw") return "A shared harvest!";
  if (state.winner === slot) return "You gather the most seeds!";
  return `${nameOf(state.winner, given)} gathers the most seeds.`;
}

/** The text equivalent of the picture: one line per wren, then the seeds left in all levels and here. */
export function describe({ slot, connected, state, names: given }: Snapshot<Burrow>): string[] {
  const place = titles[state.world.level] ?? state.world.level;
  const count = (n: number) => `${n} ${n === 1 ? "seed" : "seeds"}`;
  const wrens = names.map((name, i) => {
    const label = i === slot ? `${name} (you)` : nameOf(i, given);
    if (!connected[i]) return `${label}: not joined`;
    // Both wrens are always in the same level. Name it for the partner, whom the camera can leave off screen.
    return `${label}: ${count(state.scores[i] ?? 0)}${i === slot ? "" : `, in ${place}`}`;
  });
  const here = state.world.entities.filter(entity => entity.kind === "seed").length;
  return [...wrens, `Seeds left: ${seedTotal - state.collected.length}, ${here} in ${place}`];
}

export type Marker = { kind: "partner" | "seed"; x: number; y: number };

/** The inset of an edge marker from the canvas edge, in canvas units. */
export const markerInset = 8;

/**
 * Markers in canvas units for the partner wren and each seed outside the view. Each marker sits at the canvas
 * edge nearest the hidden item, on the line from the view toward it. Seeds come first, then the partner.
 */
export function markers({ slot, connected, state }: Snapshot<Burrow>, camera: Camera, canvas: Size) {
  const { x, y, zoom = 1 } = camera;
  const found: Marker[] = [];
  const clamp = (value: number, size: number) => Math.min(Math.max(value, markerInset), size - markerInset);
  const add = (kind: Marker["kind"], tx: number, ty: number) => {
    // A tile in canvas units. It is off screen when no part of it overlaps the canvas.
    const left = (tx * tile - x) * zoom,
      top = (ty * tile - y) * zoom,
      size = tile * zoom;
    if (left < canvas.width && left + size > 0 && top < canvas.height && top + size > 0) return;
    found.push({ kind, x: clamp(left + size / 2, canvas.width), y: clamp(top + size / 2, canvas.height) });
  };
  for (const entity of state.world.entities) if (entity.kind === "seed") add("seed", entity.x, entity.y);
  for (const entity of state.world.entities) {
    const index = slotOf(entity.id);
    if (entity.kind === "player" && index !== slot && connected[index]) add("partner", entity.x, entity.y);
  }
  return found;
}

/**
 * Draw the level, doors, seeds and wrens through the camera, then the edge markers and any result banner in
 * canvas units. Without a sheet, for example after the sprites fail to load, simple shapes stand in for the
 * sprites. Wrens on a smaller y draw first, so a wren nearer the bottom draws on top. On the same row the local
 * wren draws on top.
 */
export function drawBurrow(
  art: Art,
  sheet: Sheet | null,
  snapshot: Snapshot<Burrow>,
  view: { time: number; camera: Camera },
) {
  const { slot, connected, state } = snapshot;
  const level = levelOf(state);
  const canvas = art.ctx.canvas;
  art.clear();
  art.camera(view.camera, () => {
    const items: Layered[] = [
      {
        layer: layer.ground,
        draw() {
          level.tiles.forEach((row, y) => {
            for (let x = 0; x < row.length; x++) {
              const shades = palette[tileAt(level, x, y)?.name ?? "wall"] ?? ["#000", "#000"];
              art.rect(x * tile, y * tile, tile, tile, shades[(x + y) % 2] as string);
            }
          });
        },
      },
    ];
    for (const entity of state.world.entities) {
      const x = entity.x * tile,
        y = entity.y * tile;
      if (entity.kind === "door") {
        items.push({
          layer: layer.door,
          draw() {
            art.rect(x + 5, y + 3, tile - 10, tile - 3, "#1a120c");
            art.rect(x + 8, y + 6, tile - 16, tile - 6, "#7a4d2b");
          },
        });
      } else if (entity.kind === "seed") {
        const box = { x, y, width: tile, height: tile };
        items.push({
          layer: layer.seed,
          depth: entity.y,
          draw: () =>
            sheet
              ? art.animate(sheet, box, clips.seed, view.time)
              : art.circle(x + tile / 2, y + tile / 2, 6, "#d78132"),
        });
      } else if (entity.kind === "player") {
        const index = slotOf(entity.id);
        const clip = clips.wren[index];
        if (!connected[index] || !clip) continue;
        const box = wrenBox(entity.x, entity.y, index);
        items.push({
          layer: layer.wren,
          depth: entity.y + (index === slot ? 0.5 : 0),
          draw() {
            if (sheet) art.animate(sheet, box, clip, view.time);
            else art.circle(box.x + tile / 2, box.y + tile / 2 + 2, 10, colors[index] as string);
            if (index === slot) art.rect(box.x + 10, box.y, tile - 20, 3, "#fff7db");
          },
        });
      }
    }
    art.layers(items);
  });
  // Fixed overlays stay in canvas units, so they keep their place while the camera moves.
  for (const marker of markers(snapshot, view.camera, canvas)) {
    const partner = marker.kind === "partner";
    art.circle(marker.x, marker.y, partner ? 7 : 5, "#1a120c");
    art.circle(marker.x, marker.y, partner ? 5 : 3, partner ? (colors[1 - slot] as string) : "#ffde89");
  }
  const message = result(state, slot, snapshot.names);
  if (message) {
    // Decoration only: #status carries the same words as text.
    art.rect(0, canvas.height / 2 - 18, canvas.width, 36, "#102b2acc");
    const { ctx } = art;
    ctx.save();
    ctx.font = "bold 14px system-ui";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#ffde89";
    // The browser makes the letters narrower if a long name needs more space.
    ctx.fillText(message, canvas.width / 2, canvas.height / 2, canvas.width - 16);
    ctx.restore();
  }
}
