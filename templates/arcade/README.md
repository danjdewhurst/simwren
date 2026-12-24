# {{title}}

{{goal}} Use the labelled buttons or their keys. R restarts at any time. Play solo, one action per beat.

Use Node.js 24+ and npm. Run `npm install`, then `npm run dev` and open the printed address.
Run `npm run check` to compile and check the project. Run `npm run playtest` to play the solution and replay it.
Run `npm run export` to rebuild and replace `dist/play.html`. Run one export at a time. If two exports overlap, the last one to finish replaces the file. Copy that one file and open it directly in a modern browser. It runs the same solo rules locally without a server. Keep the embedded MIT notice.

## Make it yours

- {{edit}} Edit `initial` and `step` in `game.ts`. Keep state JSON-safe and deterministic. Update the winning `solution` and increment `rulesRevision` in `simwren.ts` when you change rules.
- In `client.ts`, replace the original pixel patterns or palette in the draw callback. Each character selects a color, and a dot leaves space. Keep the goal text in sync with custom rules. Change the accent and instructions in `index.html`.
- To add an action, extend `moves` in `game.ts` (`simwren fuzz` also tries each one), handle the move in `step`, and add a key, label and move to `play` in `client.ts`. Keep the browser code and rules self-contained. The exporter embeds these two modules and replaces the live connection with a local tick loop. New runtime imports or external assets need explicit bundling in `export.mjs`.
