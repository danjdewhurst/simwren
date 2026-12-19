# Circle motion and tile rays (#290)

Run `node --test test/grid.test.ts`. On Node 26.15.1 the [two game trials](../../test/grid.test.ts) matched all 1024 positions and first hits (256 seed-290 commands per player, two players per game). Prediction used the local commands and the host calculation read JSON copies. This checks rule parity, not transport. Burrowbound uses walls for sight and adds traps for motion. Seed Dash uses map edges for sight and a seed as low cover. These are synthetic variants.

Box contacts do not supply rounded clearance or sight traversal. `slide` from `simwren/physics` uses unit squares, positive radius, centre coordinates and displacement in tiles per step. It sweeps X then Y across the entire displacement, so diagonal motion follows two segments. Tangency permits slides. Initial penetration freezes the move. Inputs must be finite within half the safe integer range or throw RangeError. Use map-sized trusted moves since cost grows with distance.

A ray tests the floored start and end cells, even for a point. Grid lines belong to the positive side. Equal crossing times advance both axes. A hit reports tile coordinates and segment fraction t. Null means clear sight. Games must include exterior tiles in their blocker to reject off-map origins.

No change to existing imports, defaults, errors, protocol, saves or dependencies.
