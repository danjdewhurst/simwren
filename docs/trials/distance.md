# Crowd routes (#283)

Run `node --test test/distance.test.ts`. The [two trials](../../test/distance.test.ts) use `distanceFields` from `simwren/level`. Burrow Run routes players to seeds with level solids. Burrowbound routes enemies to players and an exit with chamber walls and a temporary door. Individual routes would repeat the search for every actor. Games still choose goals, blockers, respawns and motion.

Pass positive integer dimensions for at most 1,048,576 cells and zero-based row-major goal IDs. Invalid dimensions or goals throw RangeError. Each request scans the grid and reuses the previous immutable lookup if effective cells match. Blocked goals do not count. A multi-source breadth-first search visits goals in row-major order and expands north, west, east, south. Distance counts cardinal steps. Unreachable cells return -1 for both fields. Goals have distance zero and no next step (-1).

On Linux Node 26.15.1, two seed 283 runs with 512 agents over 300 ticks matched every frame. Each built four fields (initial, goal change at tick 60, door close at 120 and reopen at 180). Mean tick costs including map scans and agent updates were 0.099 and 0.056 ms under concurrent test load. These are observations, not thresholds.

The SDK adds one export. Existing defaults, errors, wire messages, saves and dependencies stay unchanged.
