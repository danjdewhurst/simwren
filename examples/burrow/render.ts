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
import { type Burrow, levels, player } from "./game.ts";

// Draw a Burrow Run snapshot. Animation time and the camera are display state: the caller owns them and
// game state never sees them. The same snapshot, time and camera always produce the same picture.

/** World units per tile. A 16-pixel sprite frame draws at twice its size. */
export const tile = 32;
/** Height of the fixed scoreboard strip at the top of the canvas. */
export const hud = 24;
export const names = ["Coral", "Sky"];
export const colors = ["#ff946c", "#82d5ff"];
/** Clips in the sprite sheet: one row per wren, then the seed row. */
export const clips: { wren: readonly Clip[]; seed: Clip } = {
  wren: [
    { frames: [0, 1, 2, 3], fps: 6 },
    { frames: [4, 5, 6, 7], fps: 6 },
  ],
  seed: { frames: [8, 9, 10, 11], fps: 4 },
};
/** Draw order. The scoreboard draws after the world, outside the camera. */
export const layer = { ground: 0, door: 1, seed: 2, wren: 3 } as const;

const palette: Record<string, [string, string]> = {
  wall: ["#3b2a20", "#4a3628"],
  grass: ["#2b5946", "#305f4b"],
  moss: ["#284636", "#2d4d3b"],
  water: ["#1d4f6b", "#225a78"],
};

type Art = ReturnType<typeof canvas2d>;

export function levelOf(state: Burrow): Level {
  const found = levels.get(state.world.level);
  if (!found) throw new Error(`Burrow Run has no level ${state.world.level}`);
  return found;
}

export function worldSize(level: Level) {
  return { width: (level.tiles[0]?.length ?? 0) * tile, height: level.tiles.length * tile };
}

/** The camera that centers the local wren below the scoreboard and keeps the level in view. */
export function cameraTarget(snapshot: Snapshot<Burrow>, view: { width: number; height: number }) {
  const me = player(snapshot.state, snapshot.slot);
  const point = { x: (me.x + 0.5) * tile, y: (me.y + 0.5) * tile };
  const camera = follow(
    point,
    { width: view.width, height: view.height - hud },
    worldSize(levelOf(snapshot.state)),
  );
  return { ...camera, y: camera.y - hud };
}

/** The wren's box in world units. The two wrens stand apart a little so both stay visible on one tile. */
export function wrenBox(x: number, y: number, slot: number) {
  return { x: x * tile + (slot ? 4 : -4), y: y * tile, width: tile, height: tile };
}

/**
 * Draw the level, doors, seeds and wrens through the camera, then the scoreboard in canvas pixels.
 * Wrens on a lower row draw first. On the same row the local wren draws on top.
 */
export function drawBurrow(
  art: Art,
  sheet: Sheet,
  snapshot: Snapshot<Burrow>,
  view: { time: number; camera: Camera },
) {
  const { slot, connected, state } = snapshot;
  const level = levelOf(state);
  const { width, height } = art.ctx.canvas;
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
        items.push({
          layer: layer.seed,
          depth: entity.y,
          draw: () => art.animate(sheet, clips.seed, view.time, { x, y, width: tile, height: tile }),
        });
      } else if (entity.kind === "player") {
        const index = Number(entity.id.slice("player-".length));
        const clip = clips.wren[index];
        if (!connected[index] || !clip) continue;
        const box = wrenBox(entity.x, entity.y, index);
        items.push({
          layer: layer.wren,
          depth: entity.y + (index === slot ? 0.5 : 0),
          draw() {
            art.animate(sheet, clip, view.time, box);
            if (index === slot) art.rect(box.x + 10, box.y, tile - 20, 3, "#fff7db");
          },
        });
      }
    }
    art.layers(items);
  });
  // The scoreboard stays in canvas pixels, so it keeps its place while the camera moves.
  art.layers([
    {
      layer: 0,
      draw() {
        art.rect(0, 0, width, hud, "#102b2a");
        names.forEach((name, i) => {
          const score = connected[i] ? String(state.scores[i] ?? 0) : "—";
          const label = `${name}${i === slot ? " (you)" : ""} ${score}`;
          art.text(label, (width * (2 * i + 1)) / 4, hud / 2, "bold 12px system-ui", colors[i] as string);
        });
      },
    },
    {
      layer: 1,
      draw() {
        if (state.winner === null) return;
        art.rect(0, height / 2 - 18, width, 36, "#102b2acc");
        const label =
          state.winner === "draw" ? "A shared harvest!" : `${names[state.winner]} gathers the most!`;
        art.text(label, width / 2, height / 2, "bold 16px system-ui", "#ffde89");
      },
    },
  ]);
}
