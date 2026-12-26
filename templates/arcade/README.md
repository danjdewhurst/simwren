# {{title}}

{{goal}} Use the labelled buttons or their keys. R restarts at any time. Play solo, one action per beat. The page keeps up to three quick presses and plays them on the next beats.

Use Node.js 24+ and npm. Run `npm install`, then `npm run dev` and open the printed address.
Run `npm run check` to compile and check the project. Run `npm run playtest` to play the solution and replay it.
Run `npm run export` to rebuild and replace `dist/play.html`. Run one export at a time. If two exports overlap, the last one to finish replaces the file. Copy that one file and open it directly in a modern browser. It runs the same solo rules locally without a server. Keep the embedded MIT notice.

## Make it yours

- {{edit}} Edit `initial` and `step` in `game.ts`. Keep state JSON-safe and deterministic. Update the winning `solution` and increment `rulesRevision` in `simwren.ts` when you change rules.
- In `client.ts`, replace the original pixel patterns or palette in the draw callback. Each character selects a color, and a dot leaves space. Keep the goal text in sync with custom rules. Change the accent and instructions in `index.html`.
- On a phone on its side, the page puts the scene beside the buttons and hides the goal text. The canvas label keeps the goal for screen readers. The last `@media` rule in `index.html` controls this layout.
- To add an action, extend `moves` in `game.ts` (`simwren fuzz` also tries each one), handle the move in `step`, and add a key, label and move to `play` in `client.ts`. If `legal` refuses the move in some states, repeat that rule in the last argument of `play`, so the page disables the button. Keep the browser code in `client.ts` and the rules in `game.ts`.
- `client.ts` can import `simwren/ui`, `simwren/level`, `simwren/audio`, `simwren/predict`, `simwren/input` and `simwren/physics`. It can also import your own modules, such as `game.ts`. For example, `tone()` from `simwren/audio` plays a sound without an audio file. `game.ts` can import rule helpers such as `simwren/random`, but then do not import `game.ts` in `client.ts`: under `npm run dev`, a module that the page loads can use only the SDK modules in the import map of `index.html`. `import type` is always safe.
- For real-time movement with gravity, tile levels and prediction, read the [Lantern Leap example](https://github.com/danjdewhurst/simwren/blob/main/examples/lantern-leap/README.md).
- The exporter embeds both files, your own modules and the SDK modules that they import. It replaces the live connection with a local tick loop. It stops with an error that names the file and the import if it cannot embed one, and the previous `dist/play.html` stays. It refuses `simwren.ts`, other packages, SDK modules that load other modules, such as `simwren/layout`, and modules that need a server, such as `simwren/assets`. Use `import type` for types from `game.ts`. The exporter does not check or embed other external files.
