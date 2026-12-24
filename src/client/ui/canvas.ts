/** A rectangle: the top left corner, then the size. */
export type Box = { readonly x: number; readonly y: number; readonly width: number; readonly height: number };

/** A sprite sheet, such as `SpriteSheet` from simwren/assets. `frame` returns a source box in image pixels. */
export interface Sheet {
  readonly image: CanvasImageSource;
  /** The number of frames: a positive integer. */
  readonly count: number;
  frame(index: number): Box;
}

/** A browser-side animation: zero-based sheet frame indices shown at `fps`. `loop` defaults to true. */
export interface Clip {
  readonly frames: readonly number[];
  readonly fps: number;
  readonly loop?: boolean;
}

/** A 2D view: the world point at the canvas top left and the canvas units per world unit. */
export interface Camera {
  readonly x: number;
  readonly y: number;
  /** Canvas units per world unit. Defaults to 1. */
  readonly zoom?: number;
}

/** One draw call in `layers`. Lower layers draw first, then lower depths, then earlier items. */
export interface Layered {
  readonly layer: number;
  /** Order within a layer, for example the world y coordinate. Defaults to 0. */
  readonly depth?: number;
  readonly draw: () => void;
}

const finite = (...values: number[]) => values.every(Number.isFinite);

function checkClip({ frames, fps, loop }: Clip, count = Number.POSITIVE_INFINITY) {
  if (!Array.isArray(frames) || frames.length === 0) throw new RangeError("Give a clip at least one frame.");
  // Array.find also visits missing entries. Their value is undefined, so search for the position.
  const bad = frames.findIndex(index => !Number.isSafeInteger(index) || index < 0 || index >= count);
  if (bad !== -1) {
    const range = Number.isFinite(count) ? `from 0 to ${count - 1}` : "that are non-negative integers";
    throw new RangeError(`Clip frame ${String(frames[bad])} is invalid. Use sheet frame indices ${range}.`);
  }
  if (!(Number.isFinite(fps) && fps > 0)) throw new RangeError("Use a positive, finite clip fps.");
  if (loop !== undefined && typeof loop !== "boolean") {
    throw new RangeError("Use true or false for the clip loop, or omit it.");
  }
}

/**
 * Return the sheet frame index that `clip` shows `ms` milliseconds after it starts. Frame k of the clip starts
 * at k × 1000 / fps ms, computed exactly as that expression. A looping clip repeats. Otherwise the last frame
 * stays. A negative time shows the first frame, because an animation frame timestamp can come slightly before
 * the start time. Pass the elapsed time from the browser clock: animation is display state and never enters
 * game state.
 */
export function frameAt(clip: Clip, ms: number): number {
  checkClip(clip);
  if (!Number.isFinite(ms) || ms > Number.MAX_SAFE_INTEGER)
    throw new RangeError("Use a finite animation time in milliseconds, at most Number.MAX_SAFE_INTEGER.");
  const { frames, fps, loop = true } = clip;
  const time = Math.max(0, ms);
  const start = (k: number) => (k * 1000) / fps;
  // The quotient can round to either side of a whole number, so correct it against the start times.
  let step = Math.floor((time * fps) / 1000);
  if (start(step + 1) <= time) step++;
  else if (step > 0 && start(step) > time) step--;
  return frames[loop ? step % frames.length : Math.min(step, frames.length - 1)] as number;
}

/**
 * Center a camera on a world point and keep the view inside the world from (0, 0) to its width and height.
 * `canvas` is the drawing size in the canvas units that `camera` uses: canvas pixels when no other transform
 * is active. A world smaller than the view stays centered on that axis.
 */
export function follow(
  point: { readonly x: number; readonly y: number },
  canvas: { readonly width: number; readonly height: number; readonly zoom?: number },
  world: { readonly width: number; readonly height: number },
): Required<Camera> {
  const zoom = canvas.zoom ?? 1;
  if (
    !finite(point.x, point.y, canvas.width, canvas.height, world.width, world.height, zoom) ||
    !(zoom > 0)
  ) {
    throw new RangeError("Use finite camera inputs and a positive, finite zoom.");
  }
  if (!(canvas.width > 0 && canvas.height > 0 && world.width > 0 && world.height > 0)) {
    throw new RangeError("Use a positive canvas and world width and height.");
  }
  const axis = (at: number, size: number, extent: number) => {
    const visible = size / zoom;
    if (extent <= visible) return (extent - visible) / 2;
    return Math.min(Math.max(at - visible / 2, 0), extent - visible);
  };
  return { x: axis(point.x, canvas.width, world.width), y: axis(point.y, canvas.height, world.height), zoom };
}

/**
 * Draw in the context's current coordinates: canvas pixels unless the caller or `camera` sets a transform.
 * Each operation preserves the caller's styles and current path.
 */
export function canvas2d(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("This game needs a 2D canvas.");
  const paint = (color: string, draw: (context: CanvasRenderingContext2D) => void) => {
    ctx.save();
    try {
      ctx.fillStyle = color;
      draw(ctx);
    } finally {
      ctx.restore();
    }
  };
  function rect(x: number, y: number, width: number, height: number, color: string) {
    paint(color, c => c.fillRect(x, y, width, height));
  }
  const sprite = (image: CanvasImageSource, box: Box, source?: Box) => {
    const { x, y, width, height } = box;
    if (source) ctx.drawImage(image, source.x, source.y, source.width, source.height, x, y, width, height);
    else ctx.drawImage(image, x, y, width, height);
  };
  return {
    ctx,
    clear() {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    },
    rect,
    circle(x: number, y: number, radius: number, color: string) {
      const path = new Path2D();
      path.arc(x, y, radius, 0, 2 * Math.PI);
      paint(color, c => c.fill(path));
    },
    text(value: string, x: number, y: number, font: string, color: string) {
      paint(color, c => {
        c.font = font;
        c.textAlign = "center";
        c.textBaseline = "middle";
        c.fillText(value, x, y);
      });
    },
    grid(columns: number, rows: number, draw: (cell: Box & { column: number; row: number }) => void) {
      if (![columns, rows].every(n => Number.isSafeInteger(n) && n > 0)) {
        throw new RangeError("Use positive integer grid dimensions.");
      }
      const width = canvas.width / columns;
      const height = canvas.height / rows;
      for (let row = 0; row < rows; row++) {
        for (let column = 0; column < columns; column++) {
          draw({ column, row, x: column * width, y: row * height, width, height });
        }
      }
    },
    bar(box: Box, fraction: number, color: string, track: string) {
      if (!Number.isFinite(fraction)) throw new RangeError("Use a finite progress fraction.");
      const { x, y, width, height } = box;
      rect(x, y, width, height, track);
      rect(x, y, width * Math.min(1, Math.max(0, fraction)), height, color);
    },
    sprite,
    /**
     * Draw the frame of `clip` at `ms` from `sheet` into `box`, like `sprite(image, box, source)`. Every clip frame
     * must exist in the sheet.
     */
    animate(sheet: Sheet, box: Box, clip: Clip, ms: number) {
      if (!(Number.isSafeInteger(sheet.count) && sheet.count > 0)) {
        throw new RangeError("Use a sprite sheet with a positive integer frame count.");
      }
      checkClip(clip, sheet.count);
      sprite(sheet.image, box, sheet.frame(frameAt(clip, ms)));
    },
    /**
     * Draw in world coordinates. The offset rounds to whole units of the current coordinates, which are canvas
     * pixels when no other transform is active. A callback that calls `ctx.save()` must restore it before it
     * returns or throws, or its state stays on the stack.
     */
    camera(view: Camera, draw: () => void) {
      const zoom = view.zoom ?? 1;
      if (!finite(view.x, view.y) || !(Number.isFinite(zoom) && zoom > 0)) {
        throw new RangeError("Use a finite camera position and a positive, finite zoom.");
      }
      ctx.save();
      try {
        ctx.translate(-Math.round(view.x * zoom), -Math.round(view.y * zoom));
        ctx.scale(zoom, zoom);
        draw();
      } finally {
        ctx.restore();
      }
    },
    /**
     * Draw items by layer, then depth, then list order. Each draw starts with the canvas state from before the
     * call. Like `camera`, an item that calls `ctx.save()` must restore it before it returns or throws.
     */
    layers(items: readonly Layered[]) {
      const order = items.map((item, index) => {
        const depth = item.depth ?? 0;
        if (!finite(item.layer, depth)) throw new RangeError("Use a finite layer and depth for each item.");
        return { item, index, depth };
      });
      order.sort((a, b) => a.item.layer - b.item.layer || a.depth - b.depth || a.index - b.index);
      for (const { item } of order) {
        ctx.save();
        try {
          item.draw();
        } finally {
          ctx.restore();
        }
      }
    },
  };
}
