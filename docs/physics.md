# Movement and collisions

The optional `simwren/physics` entry point moves axis-aligned boxes in fixed ticks. Call it inside `game.step`. The same state and inputs give the same positions and velocities in a live room, a bot match, a replay and a future client prediction. The module uses no clock, browser API, randomness or I/O. New projects map it to `/simwren-physics.js`, so a client that imports the rules can use it too. For an older project, add `"simwren/physics": "/simwren-physics.js"` to the import map.

[Lantern Leap](https://github.com/danjdewhurst/simwren/blob/main/examples/lantern-leap/motion.ts) is a complete platform game on this step. It adds a run speed, coyote time, a jump buffer, planks that hold only from above, mushrooms and prediction in the browser. It merges level tiles into a few boxes first.

<!-- guide: sdk -->
```ts
import type { Game } from "simwren";
import { type Body, stepBodies } from "simwren/physics";

const solids = [{ x: 0, y: 100, width: 200, height: 10 }];
const spawn = (): Body => ({ x: 30, y: 20, width: 10, height: 10, vx: 0, vy: 0 });

export const game: Game<{ crates: Body[] }, { push: -1 | 1 }> = {
  slots: 1,
  tickMs: 50,
  initial: () => ({ crates: [spawn()] }),
  accepts: (value): value is { push: -1 | 1 } =>
    typeof value === "object" && value !== null && "push" in value && (value.push === -1 || value.push === 1),
  step(state, [input]) {
    const crates = state.crates.map(crate => (input ? { ...crate, vx: input.push * 3 } : crate));
    const moved = stepBodies(crates, { gravity: 0.5, solids }).bodies;
    // A crate that falls off the floor returns to its start before it can leave the value range.
    return { crates: moved.map(crate => (crate.y > 1000 ? spawn() : crate)) };
  },
};
```

## Units and values

| Value | Unit | Rule |
| --- | --- | --- |
| `x`, `y` | World units | The top-left corner. `y` grows downward. |
| `width`, `height` | World units | Greater than 0. |
| `vx`, `vy` | World units per tick | The step adds each velocity to the position once. |
| `gravity` | World units per tick, per tick | The step adds it to `vy` before the move. Default 0. |

Choose the size of a world unit, for example one canvas pixel or one tile. Every value must be a multiple of `physicsUnit` (1/1024) within ±`physicsLimit` (2^30). Then every sum is exact, and the order of additions cannot change a result. Values such as 0.5, 0.25 and 3 meet this rule. Use `snap(value)` to round a computed value to the grid. `snap` throws a `RangeError` for a value that is not finite or that rounds to a value outside ±2^30. The step rejects other values with a `RangeError` that names the field, for example `bodies[1].x`.

The step also throws if a result leaves the range. Under gravity 0.5, a body in free fall passes 2^30 after about 65,536 ticks, or 55 minutes at 20 ticks per second. Reset or remove such a body in game rules, as the example above does. A throw from `game.step` stops the match:

- A [private room host](rooms.md) closes that room with WebSocket code 1011 "Game failed". Its players see the `invalid` status. Other rooms on the host continue.
- The [single-room host](rooms.md#single-room-failures) from `createHost` or `attachRoom` closes the room with code 1011. Node stays up. Fix the game and restart the affected host.
- `playtest` and `replay` report a game failure.

Bodies and solids are JSON data. Store bodies in game state. The step never changes its arguments. Each returned body is a shallow copy of its input body with new `x`, `y`, `vx` and `vy`. Extra fields such as `id` keep their values. Nested values such as a `tags` array stay shared with the input, so copy them before you change them.

## Contact rules

Each body and each solid is a rectangle aligned to the axes. Two boxes **overlap** when they share interior area. Boxes that share only an edge **touch**. Boxes that share only a corner neither overlap nor touch.

`stepBodies(bodies, { gravity, solids })` runs these stages in order.

1. Gravity adds to each `vy`.
2. All bodies move along x. A solid ahead limits the move of a body to the edge of the solid. Speed has no effect on this check, so a fast body cannot pass through a solid. A body that ends at the solid loses its velocity on that axis. A body that another body stops before the solid keeps its velocity for the contact rules below.
3. Bodies that now overlap, but did not overlap before the step, separate along x. Only bodies that overlap on y can meet in this stage.
4. All bodies move along y, and the step repeats stages 2 and 3 for y. So a body that meets another body diagonally collides along y, as it would with a solid.

Bodies separate by these rules on the current axis.

- A body that touches a solid on the far side, directly or through a row of touching bodies, is **held**. A held body keeps its place, and the other body moves back the full overlap.
- Otherwise both bodies move back by half the overlap. If the overlap has an odd number of grid steps, the body on the far side moves the extra step.
- A row or stack of touching bodies moves together, whatever its length. The step finds one layout that pushes bodies forward along the axis and one that pushes them back. Each body takes the mean of its two positions, rounded up to the grid. Then each body with free space toward the end of its move moves into that space, up to the end of its move or the next body. Each of these layouts meets every contact, so no new overlap remains after the step. A body that does not finish its move touches a body or a solid on that side.

Bodies **press** together when they share an edge after the step and either of them did not reach the end of its move on that axis. Their velocities change on that axis by these rules.

- A held body that moves toward its solid loses that velocity, as if the solid had stopped it.
- Two pressed bodies that approach each other exchange velocities. If one of them is held, it keeps its velocity and the other body takes it.
- A body takes at most one velocity from each side: the fastest body that approaches from behind and the slowest body that approaches from ahead. Changes from both sides add. So a new velocity always lies between the old velocities in the contact, and a contact never makes a body faster.

The result has four fields.

| Field | Meaning |
| --- | --- |
| `bodies` | New bodies in input order. |
| `touching` | For each body, the `left`, `right`, `top` and `bottom` sides that touch a solid or another body. `bottom` shows a landing. Pairs in `overlaps` do not touch each other. |
| `contacts` | Each body pair that pressed together in this step, as `{ first, second, axis }` with `first < second`. A body that rests on another body appears each tick, because gravity moves it into its support. |
| `overlaps` | Body pairs that already overlapped before the step, as `[first, second]`. These bodies pass through each other. Separate them in game rules if necessary. No other pair overlaps after the step. |

A body that starts inside a solid can leave it. That solid does not stop it, but other solids do.

## Order of simultaneous contacts

Each axis resolves all contacts at once from the same positions and velocities. The layouts and the last moves into free space follow the contacts from one body to the next in position order, and the velocity rules take a minimum or a maximum per side. These results do not depend on the order of `bodies` or `solids`, and exact sums combine them. Lists in the result follow index order, so they show the same contacts under the new indices.

A body that two bodies strike from both sides in one tick takes one velocity from each side, and the changes can cancel. Three bodies in a symmetric squeeze all stop. Five crates between two walls, with the end crates moving inward at the same speed, also stop. Motion passes along a struck row one body per tick: the struck body takes the velocity and presses into the next body on the following tick.

## Limits

- Bodies never pass through each other along the axis of a move. Each pair that is apart on that axis and overlaps on the other axis keeps its order, at any speed. But each body moves along x first, then along y, as it does past solids. A diagonal move can cut the corner of another body or a solid that a straight path would hit, or it can hit a corner that a straight path would miss. The cut grows with the speed, so low speeds keep the path close to a straight line.
- Bodies have equal mass, but contacts do not keep total momentum. A body that strikes several bodies side by side gives its full velocity to each of them. For example, a mover at `vx` 2 that strikes four thin stacked crates stops, and each crate takes `vx` 2. Total momentum grows from 2 to 8, but no body becomes faster than the fastest body in the contact.
- The step has no friction, rotation, slopes or moving solids. Apply friction and other forces to the velocities in game rules before the step.
- Each axis runs a fixed number of ordered passes over the bodies, whatever the length of a row or stack. The pair checks grow with the square of the number of bodies. The tests step stacks of 80 bodies. The module suits tens of bodies per room.

## Test a game

The [Crate Drop fixture](https://github.com/danjdewhurst/simwren/blob/main/test/fixtures/crate-drop/game.ts) drops two crates, lands them and slides them into each other. Its [trace](https://github.com/danjdewhurst/simwren/blob/main/test/fixtures/crate-drop/trace.json) records every position and velocity. Record and check it from the fixture directory.

<!-- guide: checkout -->
```sh
cd test/fixtures/crate-drop
node ../../../src/cli/bin.ts playtest --record "$(mktemp -u)" --json
node ../../../src/cli/bin.ts replay trace.json --json
node ../../../src/cli/bin.ts inspect trace.json --tick 33 --json
node ../../../src/cli/bin.ts inspect trace.json --tick 34 --json
```

Tick 33 shows the crates 2 units apart and moving together at 3 units per tick. Tick 34 shows them touching, with exchanged velocities. The [fixture test](https://github.com/danjdewhurst/simwren/blob/main/test/crate-drop.test.ts) records and replays the match, and compares the new trace with the reviewed file. The [physics tests](https://github.com/danjdewhurst/simwren/blob/main/test/physics.test.ts) cover edge contact, overlap, stacking, rows, simultaneous collisions in shuffled order and invalid values. Every step in the tests checks that no pair overlaps unless the step reports it in `overlaps`.

## Nearby points

Use `const index = spatial(2)` from `simwren/physics` for two-world-unit cells. Only insert points from the player's permitted view. Build a fresh index on restore or visibility change. The index does no permission checks.

- `index.put(id, { x, y })` copies or replaces one point. `index.remove(id)` ignores absent IDs.
- `index.bounds(min, max)` and `index.radius(centre, r)` include their boundaries and return unique IDs in ascending order. Radius uses Euclidean distance.
- Use finite coordinates, positive finite cell size, safe integer IDs and safe integer cell indices for stored points. Queries beyond safe cell indices scan stored points. Invalid positions, IDs on insertion, cell sizes, inverted bounds and negative or nonfinite radii throw `RangeError`.

## Tile motion and sight

Import `slide` and `firstHit` from `simwren/physics`. Both take points as `{ x, y }` in tiles and a game predicate `blocks(x, y)` on integer tile coordinates. Include exterior tiles for solid map edges. Choose separate predicates for movement and shots.

- `slide(start, delta, radius, blocks)` returns a new centre after a horizontal sweep then a vertical sweep. Initial penetration cancels motion. Tangency allows a slide. The two sweeps use the same rounded wall contacts. A face or corner within four scaled machine epsilons of contact counts as tangent, capped at one hundred-millionth of the radius. The scale is the largest of 1, the radius and the two centre coordinates. A slide along such a face moves the centre back to contact, so rounded steps cannot stall it at a corner. Radius must be positive. A circle with a radius above about 0.707 tiles does not fit through a gap between two diagonal tiles. It stops where it touches both corners, and there each corner blocks one axis. Only a diagonal `delta` straight back out of the gap moves it. A circle this wide takes the straight path when the two sweeps cover less than half of a diagonal `delta` and nothing blocks that path. Use a radius of 0.5 or less if players can reach such gaps.
- `firstHit(from, to, blocks)` returns the first blocked tile as `{ x, y, t }` with segment fraction t from 0 to 1, or `null`. Both endpoints count, even for a stationary ray. Floor coordinates select tiles. Equal crossing times enter the diagonal directly.
- These functions use floating-point tile units independent of the box grid. Nonfinite inputs, magnitudes above half the maximum safe integer (including intended endpoints) and invalid radii throw `RangeError`. Each axis sweep allows up to 1,048,576 candidate tiles in its bounding rectangle. Rays allow the same limit for one plus the Manhattan distance between endpoint cells. Larger requests throw `RangeError`.
