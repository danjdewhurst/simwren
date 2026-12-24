export type Tile = { readonly column: number; readonly row: number };

const steps: Record<string, readonly [number, number] | undefined> = {
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
};

/**
 * Select tiles on a canvas by mouse, pen, touch and keyboard. The board must fill the canvas content box.
 * Set `press` to select when a pointer goes down instead of on its click.
 */
export function bindTiles(
  canvas: HTMLCanvasElement,
  options: {
    columns: number;
    rows: number;
    select(tile: Tile): void;
    change?(tile: Tile | null, source: "pointer" | "key"): void;
    press?: boolean;
  },
) {
  const { columns, rows } = options;
  if (![columns, rows].every(n => Number.isSafeInteger(n) && n > 0)) {
    throw new RangeError("Use positive integer tile columns and rows.");
  }
  let tile: Tile | null = null;
  function move(next: Tile | null, source: "pointer" | "key") {
    // An arrow key against an edge still reports its tile, so a page can announce it.
    if (source === "pointer" && next?.column === tile?.column && next?.row === tile?.row) return;
    tile = next;
    options.change?.(next, source);
  }
  function tileAt({ clientX, clientY }: MouseEvent): Tile | null {
    const box = canvas.getBoundingClientRect();
    // The box includes any CSS transform. The layout sizes do not. A zero size gives no valid tile.
    const x = ((clientX - box.left) * canvas.offsetWidth) / box.width - canvas.clientLeft;
    const y = ((clientY - box.top) * canvas.offsetHeight) / box.height - canvas.clientTop;
    const column = Math.floor((x * columns) / canvas.clientWidth);
    const row = Math.floor((y * rows) / canvas.clientHeight);
    return column >= 0 && column < columns && row >= 0 && row < rows ? { column, row } : null;
  }
  function point(event: MouseEvent) {
    const next = tileAt(event);
    if (!next) return;
    move(next, "pointer");
    options.select(next);
  }

  const controller = new AbortController();
  const { signal } = controller;
  canvas.addEventListener(
    "pointermove",
    event => {
      const next = event.pointerType === "touch" ? null : tileAt(event);
      if (next) move(next, "pointer");
    },
    { signal },
  );
  canvas.addEventListener(
    "pointerleave",
    event => {
      // Touch leaves on every release. Keyboard players keep their cursor while the canvas has focus.
      const focused = (canvas.getRootNode() as Document | ShadowRoot).activeElement === canvas;
      if (event.pointerType !== "touch" && !focused) move(null, "pointer");
    },
    { signal },
  );
  canvas.addEventListener(
    options.press ? "pointerdown" : "click",
    (event: MouseEvent) => {
      // A second finger is another pointer with the same button. Click events do not mark the first one.
      const second = event.type === "pointerdown" && !(event as PointerEvent).isPrimary;
      if (event.button === 0 && !second) point(event);
    },
    { signal },
  );
  canvas.addEventListener(
    "keydown",
    event => {
      if (event.ctrlKey || event.altKey || event.metaKey) return;
      const step = steps[event.key];
      if (step) {
        event.preventDefault();
        const from = tile ?? { column: Math.floor(columns / 2), row: Math.floor(rows / 2) };
        const column = Math.min(columns - 1, Math.max(0, from.column + step[0]));
        const row = Math.min(rows - 1, Math.max(0, from.row + step[1]));
        move({ column, row }, "key");
      } else if ((event.key === "Enter" || event.key === " ") && tile) {
        // A held Space must not scroll the page.
        event.preventDefault();
        if (!event.repeat) options.select(tile);
      }
    },
    { signal },
  );
  return {
    /** The tile under the cursor, or null before the first move and after a pointer leaves. */
    get tile() {
      return tile;
    },
    unbind: () => controller.abort(),
  };
}
