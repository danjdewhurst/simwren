# Seeded Studio layouts

In a checkout, run `npm run start:studio`. Choose **Generate** in Sunrise Grove, keep seed 42 and select **Add level**. The new tab previews a flat expedition with two starts. Use **Playtest** to collect all the gems. **Undo** removes the new level. **Save project** or **Export level** retains the generated geometry and the optional unsigned 32-bit `layoutSeed` field. Reopen **Generate** to restore the seed even after a rename. Keep the other settings and models separately to regenerate the same level after reload. Older editors can discard the seed on save. The project start stays unchanged until you choose **Set start**.

## Headless generation

Pass the shared Studio asset library from a parsed level or project. No landscape, clock or I/O enters the generator.

<!-- guide: sdk -->
```ts
import { generateLayout } from "simwren/layout";
import type { Asset } from "simwren/level3d";

export function expedition(assets: Asset[]) {
  const result = generateLayout({
    seed: 42, rooms: 3, plots: 2, paths: "tree",
    wall: "rock", house: "crate", landmarks: ["pine", "oak"], budget: 2,
  }, assets);
  if (!result.ok) throw new Error(`Seed ${result.seed} · ${result.constraint}`);
  return result.level;
}
```

All settings are explicit. The example matches the Sunrise Grove defaults.

- Use an integer seed from 0 through 4294967295. Seeds next to each other give unrelated layouts. Use nonnegative whole counts for 1–9 sites in total. Rooms come first, then open settlement plots with four house pieces each. Choose existing models with footprints up to 1 × 1 m. The house model is unused with zero plots. The wall model is unused without rooms or encounters.
- Each site occupies a 5 × 5 m cell group on a flat 21 × 17 vertex level. A tree adds one adjacent site per step, at most eight times. Grid opens every adjacent pair. Paths are clear lanes through aligned gates. Open plots can provide shortcuts. The path option controls room gates. With plots alone, the graph can change but the open geometry stays the same. Returned paths hold pairs of zero-based site indices. Coordinates are metres along X and Z.
- Each required model ID places a landmark northwest of a distinct site centre. Its gem marks the visit point at the centre. Studio offers each model once. The API also accepts repeated IDs. The encounter budget buys exactly one treasure alcove per point, up to one per site. Each has two flanks and a gem one metre south of centre. With neither landmarks nor encounters, the last site gets a gem.
- Both starts flank the first centre. No collider occupies the centre lines through gates. The player radius of 0.32 m fits the 0.5 m minimum clearance. Every centre and treasure therefore has a route from both starts. Manual edits can break this guarantee.
- Success returns a fresh validated level, sites, paths, landmark placements and encounter gem cells. Invalid constraints or Studio limits such as 128 objects return `{ ok: false, seed, constraint }` without retries or a partial level. Reduce rooms or encounters if the object limit fails.

## Reproduce the comparison

Run `node --test test/layout.test.ts` and `CHROME_PATH=/opt/google/chrome/chrome npm run test:studio` in a checkout. The browser test exports each level from Studio and compares the full SHA-256 of the parsed level JSON against Node. A separate breadth-first search finds routes on free integer cells. The test sends the same quarter-metre moves through the Studio game in both runtimes until victory. Times cover generation and validation only. They vary with the machine and timer precision and have no pass threshold.

One run on an Apple silicon Mac with Node 24 and Chrome used the settings above. All hashes matched and both games won.

| Seed | SHA-256 prefix | Ticks | Chrome ms | Node ms |
| --- | --- | ---: | ---: | ---: |
| 0 | 99d0d393f452 | 150 | 0.60 | 0.68 |
| 42 | 212a10db4223 | 58 | 0.40 | 0.33 |
| 127 | 1d1745f1d5e3 | 106 | 0.20 | 0.26 |
| 65537 | 973a242303ed | 74 | 0.30 | 0.20 |
| 2147483648 | 3b32c0ba0038 | 94 | 0.30 | 0.21 |
| 4294967295 | 1f7cf7ac8d51 | 78 | 0.20 | 0.21 |
