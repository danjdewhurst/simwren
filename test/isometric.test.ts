import assert from "node:assert/strict";
import test from "node:test";
import { initial } from "../examples/burrowbound/game.ts";
import { game } from "../examples/seed-dash/game.ts";
import { isometric } from "../src/client/ui.ts";

test("CSS centres and boundary taps across resize, pan, zoom and density", () => {
  assert.throws(() => isometric({ x: 0, y: 0 }, 0), RangeError);
  for (const width of [390, 960])
    for (const density of [1, 2, 3])
      for (const zoom of [0.5, 1, 2]) {
        const camera = isometric({ x: width / 2 - 71, y: 36 }, 32 * zoom);
        for (let x = -7; x <= 7; x++)
          for (let y = -7; y <= 7; y++) {
            const screen = camera.project({ x, y });
            assert.deepEqual(
              camera.tile({ x: (screen.x * density) / density, y: (screen.y * density) / density }),
              { x, y },
            );
          }
        for (const x of [-0.501, -0.5, 0.499, 0.5]) {
          const screen = camera.project({ x, y: 0 });
          const pointer = { clientX: screen.x + 12, clientY: screen.y + 31 };
          const touch = { touches: [pointer] };
          for (const input of [pointer, touch.touches[0] ?? pointer])
            assert.deepEqual(camera.tile({ x: input.clientX - 12, y: input.clientY - 31 }), {
              x: Math.floor(x + 0.5),
              y: 0,
            });
        }
      }
});

test("Burrowbound wall and Seed Dash pillar hide only overlapping actors behind them", () => {
  const camera = isometric({ x: 0, y: 0 }, 20);
  for (const [actors, span] of [
    [initial(291).players, 2],
    [game.initial().birds, 1],
  ] as const) {
    const props = Array.from({ length: span }, (_, id) => ({ id, x: 3 + id, y: 3 }));
    for (const [id, p] of actors.entries()) {
      assert.deepEqual(camera.tile(camera.project(p)), { x: p.x, y: p.y });
      for (const [x, y, hidden] of [
        [2 + (id % span), 2, true],
        [4, 4, false],
        [0, 3, false],
      ] as const) {
        const actor = { id: 10 + id, x, y };
        const items = camera.order([actor, ...props]);
        assert.equal(
          camera.hidden(items, actor, (item, point) => {
            const foot = camera.project(item);
            return Math.abs(point.x - foot.x) < 20 && point.y > foot.y - 40 && point.y <= foot.y;
          }),
          hidden,
        );
      }
    }
    const tie = { id: 9, x: 2, y: 4 };
    assert.deepEqual(camera.order([tie, ...props]), camera.order([...props, tie]));
    assert.throws(() => camera.hidden(props, tie, () => false), RangeError);
  }
});

test("edge ties at decimal zoom select the positive tile on both axes", () => {
  const board = isometric({ x: 200, y: 100 }, 10);
  assert.deepEqual(board.tile({ x: 182, y: 114 }), { x: 1, y: 2 });
  assert.deepEqual(board.tile({ x: 218, y: 114 }), { x: 2, y: 1 });
  const zoomed = isometric({ x: 100, y: 100 }, 20.2);
  for (const x of [-0.5, 0.5])
    for (const delta of [-1e-7, 0, 1e-7]) {
      const at = x + delta;
      assert.deepEqual(zoomed.tile(zoomed.project({ x: at, y: 0 })), { x: Math.round(at) + 0, y: 0 });
    }
});

test("large finite pixel sums normalize before overflow", () => {
  assert.deepEqual(isometric({ x: 0, y: 0 }, 1e308).tile({ x: 1.2e308, y: 1.2e308 }), { x: 2, y: 1 });
});
