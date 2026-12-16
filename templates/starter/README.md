# Last Light

Two players take turns. Press 1 or 2 or tap a button to take that many lights. Take the last light to win. Either player can start a new match.

Use Node.js 24 or later and npm. Keep the built Simwren package at the local `file:` path in `package.json`. If it moves, update that path and reinstall.

```sh
npm install
npm run build
npm run --silent playtest -- --record match.json
./node_modules/.bin/simwren replay match.json --json
./node_modules/.bin/simwren inspect match.json --tick 1 --json
```

Use a new trace name each time. Keep traces private. Change the state, moves and rules in `game.ts`. Change the game ID, rules revision, bots and tick limit in `simwren.ts`. The server assigns slots 0 and 1. Each move carries the current match ID and step. The step advances across rematches. The live host assigns a new ID when the players change. Bots use a fixed ID so traces replay offline.

Edit the controls and display in `client.ts` and the page and styles in `index.html`. Rebuild and restart the host after edits. For a local match, run this from the project directory and open the root page on port 3179 in two tabs. Each join or departure resets the match.

```sh
node --input-type=module <<'EOF'
import { fileURLToPath } from "node:url";
import project from "./simwren.ts";
const { server } = project.createHost({
  "/": ["text/html", "index.html"],
  "/client.js": ["text/javascript", "dist/client.js"],
  "/simwren-client.js": ["text/javascript", fileURLToPath(import.meta.resolve("simwren/client"))],
});
server.listen(3179, "127.0.0.1");
EOF
```
