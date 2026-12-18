import type { Asset, Cell, Level } from "../../src/level3d.ts";
import { load, release } from "./gltf.ts";
import { createViewport } from "./viewport.ts";
export function editorViewport(
  canvas: HTMLCanvasElement,
  onPick: (cell: Cell) => void,
  onDrag: (from: Cell, to: Cell) => boolean,
) {
  const view = createViewport(canvas);
  const { pick } = view;
  let level: Level;
  canvas.addEventListener("pointermove", event => {
    view.highlight(pick(event));
  });
  canvas.addEventListener("pointerleave", () => {
    view.highlight();
  });
  let drag: { from: Cell; start: PointerEvent } | undefined;
  let suppressClick = false;
  canvas.addEventListener("pointerdown", event => {
    if (event.button !== 0 || !event.isPrimary) return;
    suppressClick = false;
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
  });
  canvas.addEventListener("pointerup", event => {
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
    show(next: Level, cell?: Cell, exits?: Cell[], segments?: Parameters<typeof view.show>[3]) {
      if (drag) {
        drag = undefined;
        suppressClick = true;
      }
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
