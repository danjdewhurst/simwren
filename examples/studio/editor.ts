import type { Asset, Cell, Level } from "../../src/level3d.ts";
import { load, release } from "./gltf.ts";
import { createViewport } from "./viewport.ts";

/** A terrain brush. While it has cells, a press paints and does not select or drag. */
export interface Brush {
  /** The cells under the brush, or undefined while another tool is active. */
  cells(cell: Cell): Cell[] | undefined;
  /** Paint from one cell to another. The first call of a stroke has the same cell twice. */
  paint(from: Cell, to: Cell): void;
  finish(): void;
  cancel(): void;
}

export function editorViewport(
  canvas: HTMLCanvasElement,
  onPick: (cell: Cell) => void,
  onDrag: (from: Cell, to: Cell) => boolean,
  brush: Brush,
) {
  const view = createViewport(canvas);
  const { pick } = view;
  let level: Level;
  // The last cell is undefined while the pointer is off the map, so a stroke does not cross that gap.
  let stroke: { pointer: number; last: Cell | undefined; x: number; y: number } | undefined;
  let over: Cell | undefined;
  const painting = () => !!brush.cells({ x: 0, z: 0 });
  function hover(cell?: Cell) {
    over = cell;
    view.highlight(cell, cell && brush.cells(cell));
  }
  function visit(cell?: Cell) {
    if (!stroke) return;
    if (cell) brush.paint(stroke.last ?? cell, cell);
    stroke.last = cell;
  }
  function extend(event: PointerEvent) {
    const cell = pick(event, true);
    if (stroke) {
      const { x, y } = stroke;
      const right = event.clientX - x;
      const down = event.clientY - y;
      // One event can cross the edge of the map. Follow the pointer to find where.
      const steps = cell && stroke.last ? 1 : Math.min(100, Math.ceil(Math.hypot(right, down) / 4));
      for (let i = 1; i < steps; i++)
        visit(pick({ clientX: x + (right * i) / steps, clientY: y + (down * i) / steps }, true));
      visit(cell);
      stroke.x = event.clientX;
      stroke.y = event.clientY;
    }
    hover(cell);
  }
  function cancel() {
    if (!stroke) return false;
    stroke = undefined;
    brush.cancel();
    // The brush still shows the heights that are gone.
    hover(over);
    return true;
  }
  canvas.addEventListener("pointermove", event => {
    if (stroke) {
      if (event.pointerId === stroke.pointer) extend(event);
    } else hover(pick(event, painting()));
  });
  canvas.addEventListener("pointerleave", () => {
    if (!stroke) hover();
  });
  let drag: { from: Cell; start: PointerEvent } | undefined;
  let suppressClick = false;
  canvas.addEventListener("pointerdown", event => {
    if (event.button !== 0 || !event.isPrimary || stroke) return;
    suppressClick = false;
    if (painting()) {
      suppressClick = true;
      if (!pick(event, true)) return;
      stroke = { pointer: event.pointerId, last: undefined, x: event.clientX, y: event.clientY };
      canvas.setPointerCapture(event.pointerId);
      extend(event);
      return;
    }
    const from = pick(event);
    if (
      !from ||
      ![...level.objects, ...level.gems, ...level.spawns].some(p => p.x === from.x && p.z === from.z)
    )
      return;
    drag = { from, start: event };
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener("lostpointercapture", event => {
    if (drag?.start.pointerId === event.pointerId) drag = undefined;
    // A normal release ends the stroke before this event.
    if (stroke?.pointer === event.pointerId) cancel();
  });
  canvas.addEventListener("pointerup", event => {
    if (stroke?.pointer === event.pointerId) {
      extend(event);
      stroke = undefined;
      brush.finish();
      hover(over);
      return;
    }
    if (!drag || drag.start.pointerId !== event.pointerId) return;
    const { from, start } = drag;
    drag = undefined;
    const to = pick(event);
    if (!to || (to.x === from.x && to.z === from.z)) return;
    if (Math.hypot(start.clientX - event.clientX, start.clientY - event.clientY) < 5) return;
    suppressClick = onDrag(from, to);
  });
  canvas.addEventListener("click", event => {
    if (suppressClick) {
      suppressClick = false;
      return;
    }
    const cell = pick(event);
    if (cell) onPick(cell);
  });
  return {
    ...view,
    /** Drop an open stroke. Return false if there is none. */
    cancel,
    /** Show the brush again after its size changes. */
    resize: () => hover(over),
    show(next: Level, cell?: Cell, exits?: Cell[], segments?: Parameters<typeof view.show>[3]) {
      if (drag) {
        drag = undefined;
        suppressClick = true;
      }
      cancel();
      level = next;
      view.show(next, cell, exits, segments);
    },
  };
}
/** Check the model in Three as well as the SDK before it enters the library. */
export async function importGLTF(bytes: Uint8Array, id: string): Promise<Asset> {
  if (bytes.length > 2 * 1024 * 1024) throw new RangeError("Use a glTF file up to 2 MiB.");
  let raw = "";
  for (let i = 0; i < bytes.length; i += 16384) raw += String.fromCharCode(...bytes.subarray(i, i + 16384));
  const gltf = btoa(raw);
  const { model, size } = await load(gltf);
  release(model);
  const scale = Math.max(size.x, size.z);
  return {
    id,
    color: "#ffffff",
    vertices: [],
    gltf,
    width: Math.max(0.1, size.x / scale),
    height: Math.max(0.5, Math.min(8, size.y / scale)),
    depth: Math.max(0.1, size.z / scale),
  };
}
