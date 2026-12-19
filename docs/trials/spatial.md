# Local point queries (#284)

Run `node --test test/spatial.test.ts`. The [trials](../../test/spatial.test.ts) find enemies near Burrowbound players and birds near a Seed Dash seed. Interest already projects permitted views but scans every point. Feed only that player's projected points to a fresh `spatial` index from `simwren/physics` on restore or visibility change. Never share indexes between players. The game retains exact contact, damage and permission checks.

Use finite coordinates in world units and a positive finite bucket width. Cell indices and IDs must be safe integers. Put copies a position and replaces any previous point with that ID. Remove ignores missing IDs. Inclusive bounds and Euclidean radius queries return distinct numeric IDs in ascending order. Invalid coordinates, inverted boxes and negative or nonfinite radii throw RangeError. Large boxes fall back to a scan when cells outnumber points.

Linux Node 26.15.1 process CPU sample, two-unit cells, one build, one move per point and 256 radius-three queries. Sparse spacing was four units and crowded spacing was 0.125. Costs include result sorting and vary with load and warmup.

| Points | Scene | Build ms | Move all ms | Mean query µs |
| --- | --- | ---: | ---: | ---: |
| 256 | Sparse | 0.35 | 0.54 | 5.88 |
| 256 | Crowded | 0.18 | 0.24 | 33.84 |
| 1024 | Sparse | 0.54 | 1.37 | 5.97 |
| 1024 | Crowded | 0.29 | 0.50 | 63.82 |
| 4096 | Sparse | 3.17 | 5.69 | 10.21 |
| 4096 | Crowded | 1.30 | 6.14 | 136.48 |

The largest crowded case returned 206400 matches versus 508 sparse. No existing imports, defaults, errors, wire messages, saves or dependencies change.
