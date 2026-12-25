import { grid, type Point } from "./ink.ts";

// A step of 0.8% of the pane looks smooth and lets a drawing use its points well.
const step = grid * 0.008;
const clamp = (part: number) => Math.min(grid - 1, Math.max(0, Math.round(part * (grid - 1))));

/**
 * Turn one finger, pen or mouse into points. `more` is false for the first point of a line.
 * The place is a part of the pane, so a new size or a turned phone does not move the line.
 */
export function bindPen(
  pane: HTMLElement,
  ready: () => boolean,
  draw: (point: Point, more: boolean) => void,
) {
  let active: { id: number; type: string; last: Point } | undefined;
  function at({ clientX, clientY }: PointerEvent): Point {
    const box = pane.getBoundingClientRect();
    return { x: clamp((clientX - box.left) / box.width), y: clamp((clientY - box.top) / box.height) };
  }
  function follow(event: PointerEvent, end = false) {
    if (!active) return;
    // The browser joins fast moves into one event. Take each of them.
    const events = event.getCoalescedEvents?.() ?? [];
    for (const move of events.length ? events : [event]) {
      const point = at(move);
      const distance = Math.hypot(point.x - active.last.x, (point.y - active.last.y) * 0.75);
      if (distance < (end ? 1 : step)) continue;
      active.last = point;
      draw(point, true);
    }
  }
  pane.addEventListener("pointerdown", event => {
    if (event.button !== 0 || !ready()) return;
    // A second finger or a palm must not take the line, even if the first finger lost the capture. The same
    // pointer again, or a new first one of its type, means that the browser lost the release of the old one.
    if (active && event.pointerId !== active.id && !(event.isPrimary && event.pointerType === active.type))
      return;
    event.preventDefault();
    active = { id: event.pointerId, type: event.pointerType, last: at(event) };
    try {
      pane.setPointerCapture(event.pointerId);
    } catch {
      // The pointer can already be gone. Moves on the page still arrive below.
    }
    draw(active.last, false);
  });
  // Listen on the page, so the line goes on without the capture.
  addEventListener("pointermove", event => {
    if (event.pointerId !== active?.id) return;
    // A mouse that comes back without its button was released outside the window.
    if (!event.buttons || !ready()) active = undefined;
    else follow(event);
  });
  addEventListener("pointerup", event => {
    if (event.pointerId !== active?.id) return;
    if (ready()) follow(event, true);
    active = undefined;
  });
  addEventListener("pointercancel", event => {
    // The place of a cancel can be wrong, so keep only the ink so far.
    if (event.pointerId === active?.id) active = undefined;
  });
  /** End the line, for example when the turn ends. */
  return () => {
    active = undefined;
  };
}
