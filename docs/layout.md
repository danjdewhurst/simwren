# Seeded Studio layouts

In a checkout, run `npm run start:studio`. Choose **Generate** in Sunrise Grove, keep seed 42 and select **Add level**. The new tab previews a flat expedition with two starts. Use **Playtest** to collect all the gems. **Undo** removes the new level. **Save project** or **Export level** retains the generated geometry and seed in the name. Reopen **Generate** on an unrenamed expedition to restore its seed. Keep the other settings and models separately to regenerate the same level after reload. Renaming the level removes the seed hint. The project start stays unchanged until you choose **Set start**.

## Headless generation

Pass the shared Studio asset library from a parsed level or project. No landscape, clock or I/O enters the generator.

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

- Use an integer seed from 0 through 4294967295. Use nonnegative whole counts for 1–9 sites in total. Rooms come first, then open settlement plots with four house pieces each. Choose existing models with footprints up to 1 × 1 m. The house model is unused with zero plots.
- Each site occupies a 5 × 5 m cell group on a flat 21 × 17 vertex level. A tree adds one adjacent site per step, at most eight times. Grid opens every adjacent pair. Paths are clear lanes through aligned gates. Open plots can provide shortcuts. Returned paths hold pairs of zero-based site indices. Coordinates are metres along X and Z.
- Each required model ID places a landmark northwest of a distinct site centre. Its gem marks the visit point at the centre. Studio offers each model once. The API also accepts repeated IDs. The encounter budget buys exactly one treasure alcove per point, up to one per site. Each has two flanks and a gem one metre south of centre. With neither landmarks nor encounters, the last site gets a gem.
- Both starts flank the first centre. No collider occupies the centre lines through gates. The player radius of 0.32 m fits the 0.5 m minimum clearance. Every centre and treasure therefore has a route from both starts. Manual edits can break this guarantee.
- Success returns a fresh validated level, sites, paths, landmark placements and encounter gem cells. Invalid constraints or Studio limits such as 128 objects return `{ ok: false, seed, constraint }` without retries or a partial level. Reduce rooms or encounters if the object limit fails.

## Reproduce the comparison

Run `node --test test/layout.test.ts` and `CHROME_PATH=/opt/google/chrome/chrome npm run test:studio` in a checkout. The browser test exports each level from Studio and compares the full SHA-256 of the parsed level JSON against Node. A separate breadth-first search finds routes on free integer cells. The test sends the same quarter-metre moves through the Studio game in both runtimes until victory. Times cover generation and validation only. They vary with the machine and timer precision and have no pass threshold.

One Linux run with Node 26 and Chrome used the settings above. All hashes matched and both games won.

| Seed | SHA-256 prefix | Ticks | Chrome ms | Node ms |
| --- | --- | ---: | ---: | ---: |
| 0 | ad5e08c33dc6 | 82 | 1.00 | 1.60 |
| 42 | 9f8039e544b3 | 70 | 0.80 | 0.71 |
| 127 | fda6d65b74de | 54 | 0.50 | 0.91 |
| 65537 | 819c063ef367 | 34 | 0.40 | 0.42 |
| 2147483648 | 4a79466c555e | 82 | 0.40 | 0.35 |
| 4294967295 | 14b641627e7e | 114 | 0.50 | 0.41 |
