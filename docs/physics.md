# Movement and collisions

The optional `simwren/physics` entry point moves axis-aligned boxes in fixed ticks. Call it inside `game.step`. The same state and inputs give the same positions and velocities in a live room, a bot match, a replay and a future client prediction. The module uses no clock, browser API, randomness or I/O.

```ts
import type { Game } from "simwren";
import { type Body, stepBodies } from "simwren/physics";

const solids = [{ x: 0, y: 100, width: 200, height: 10 }];

export const game: Game<{ crates: Body[] }, { push: -1 | 1 }> = {
  slots: 1,
  tickMs: 50,
  initial: () => ({ crates: [{ x: 30, y: 20, width: 10, height: 10, vx: 0, vy: 0 }] }),
  accepts: (value): value is { push: -1 | 1 } =>
    typeof value === "object" && value !== null && "push" in value && (value.push === -1 || value.push === 1),
  step(state, [input]) {
    const crates = state.crates.map(crate => (input ? { ...crate, vx: input.push * 3 } : crate));
    return { crates: stepBodies(crates, { gravity: 0.5, solids }).bodies };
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

Choose the size of a world unit, for example one canvas pixel or one tile. Every value must be a multiple of `physicsUnit` (1/1024) within ±`physicsLimit` (2^30). Then every sum is exact, and the order of additions cannot change a result. Values such as 0.5, 0.25 and 3 meet this rule. Use `snap(value)` to round a computed value to the grid. The step rejects other values with a `RangeError` that names the field, for example `bodies[1].x`. It also throws if a result leaves the range. Reset or remove a body before that happens, for example a body that falls forever.

Bodies and solids are JSON data. Store bodies in game state. Extra fields such as `id` stay on each returned body. The step returns fresh bodies and never changes its arguments.

## Contact rules

Each body and each solid is a rectangle aligned to the axes. Two boxes **overlap** when they share interior area. Boxes that share only an edge **touch**. Boxes that share only a corner neither overlap nor touch.

`stepBodies(bodies, { gravity, solids })` runs these stages in order.

1. Gravity adds to each `vy`.
2. Each body moves along x, then along y. A solid ahead stops the body at its edge, and the body loses its velocity on that axis. Speed has no effect on this check, so a fast body cannot pass through a solid.
3. Two bodies that overlap after the move collide if they did not overlap before the step. They separate along the axis on which they were apart before the step. If they were apart on both axes, the axis with the smaller overlap wins. A tie selects y.
4. A body that touches a solid on the far side cannot move back. A body that touches such a body on the same side is also held. A held body keeps its place, and the other body moves back the full overlap and takes the held body's velocity on that axis.
5. Otherwise both bodies move back by half the overlap and exchange their velocities on that axis. If the overlap has an odd number of grid steps, the body on the far side moves the extra step. Only bodies that approach each other change velocity.
6. A move back can push a body into another body. The step repeats stages 3 to 5, up to 64 passes, until no new overlap remains. A move back never pushes a body into a solid.

The result has four fields.

| Field | Meaning |
| --- | --- |
| `bodies` | New bodies in input order. |
| `touching` | For each body, the `left`, `right`, `top` and `bottom` sides that touch a solid or another body. `bottom` shows a landing. |
| `contacts` | Each body pair that separated in this step, as `{ first, second, axis }` with `first < second`. A body that rests on another body appears each tick, because gravity moves it into its support. |
| `overlaps` | Body pairs that already overlapped before the step, as `[first, second]`. These bodies pass through each other. Separate them in game rules if necessary. |

A body that starts inside a solid can leave it. That solid does not stop it, but other solids do.

## Order of simultaneous contacts

All contacts in a pass use the same positions. The step adds the effects of every contact on a body with exact sums. The side of each body comes from the positions before the step, never from the array index. So the order of `bodies` and `solids` does not change any body's result. A body hit from both sides in one tick receives both effects. Lists in the result follow index order, so they show the same contacts under the new indices.

## Limits

- Two bodies can pass through each other within one tick. Keep each speed below half the smallest body size per tick.
- A row of bodies pressed together from both sides can need many passes. After 64 passes, a small overlap can remain. The next step reports such a pair in `overlaps`.
- Bodies have equal mass. The step has no friction, rotation, slopes or moving solids. Apply friction and other forces to the velocities in game rules before the step.
- The cost grows with the square of the number of bodies. The module suits tens of bodies per room.

## Test a game

The [Crate Drop fixture](../test/fixtures/crate-drop/game.ts) drops two crates, lands them and slides them into each other. Its [trace](../test/fixtures/crate-drop/trace.json) records every position and velocity. Record and check it from the fixture directory.

```sh
cd test/fixtures/crate-drop
node ../../../src/cli/bin.ts playtest --record "$(mktemp -u)" --json
node ../../../src/cli/bin.ts replay trace.json --json
node ../../../src/cli/bin.ts inspect trace.json --tick 33 --json
node ../../../src/cli/bin.ts inspect trace.json --tick 34 --json
```

Tick 33 shows the crates 2 units apart and moving together at 3 units per tick. Tick 34 shows them touching, with exchanged velocities. The [fixture test](../test/crate-drop.test.ts) runs these commands and compares the new trace with the reviewed file. The [physics tests](../test/physics.test.ts) cover edge contact, overlap, stacking, simultaneous collisions in reversed order and invalid values.
