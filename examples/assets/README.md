# Load game assets

This example adds a wren image, a lamp sprite sheet, an icon font and a chime to the Last Light starter. Declare each file once in `assets.json`. The browser then loads it by name in `simwren dev`, `simwren rooms` and a `simwren deploy` container.

## Try the example

From the checkout root, build the SDK and create a starter. Copy the example files into the new game. [media.ts](media.ts) writes four small synthetic files to the declared paths.

<!-- guide: checkout -->
```sh
npm ci
npm run build
npm run --silent simwren -- create ../lamp-light --json
cp examples/assets/assets.json examples/assets/client.ts examples/assets/index.html ../lamp-light/
node examples/assets/media.ts ../lamp-light
cd ../lamp-light
npm install
npm run dev
```

Open the root page on port 3177 in two tabs. The canvas shows the wren and one lamp frame per light. The buttons use the icon font for the star. The winner hears the chime. For a container, run `npm run --silent deploy -- --port 0 --json`.

## Declare assets

Put `assets.json` beside `simwren.ts`. Each name must be unique. A game without this file has no assets and works as before.

<!-- guide: data -->
```json
{
  "version": 1,
  "assets": [
    { "name": "wren", "type": "image", "file": "assets/wren.png" },
    { "name": "lamps", "type": "sheet", "file": "assets/lamps.png", "frameWidth": 16, "frameHeight": 16 },
    { "name": "star", "type": "font", "file": "assets/star.ttf", "family": "Last Light Icons" },
    { "name": "chime", "type": "audio", "file": "assets/chime.wav" }
  ]
}
```

The [game assets reference](../../docs/sdk-media.md#game-assets) lists the fields, file types, limits, error codes and custom host setup. The SDK package ships that reference.

## Load and release assets

Add `"simwren/assets": "/simwren-assets.js"` to the import map. New starters include it. Keep asset loading in the browser. Game rules, state and inputs stay free of files.

<!-- guide: fragment -->
```ts
import { openAssets } from "simwren/assets";

// Connect to the room first, so a slow or failed asset never stops the game.
const sound = new AudioContext();
const assets = await openAssets();
const [wren, lamps, chime] = await Promise.all([
  assets.image("wren"), // ImageBitmap
  assets.sheet("lamps"), // SpriteSheet
  assets.audio("chime", sound), // AudioBuffer
  assets.font("star"), // FontFace, added to document.fonts
]);
const { x, y, width, height } = lamps.frame(2);
ctx.drawImage(lamps.image, x, y, width, height, 0, 0, 32, 32);

// Keep the assets when the page enters the back-forward cache.
addEventListener("pagehide", event => {
  if (!event.persisted) assets.release();
});
```

[client.ts](client.ts) keeps the starter's controls, including the 1 and 2 keys. It draws the wren and one lamp frame per light on a canvas and plays the chime for the winner. It connects first and catches each failure. If an asset does not load, the page says so and the game continues with the text and the other assets. Without Web Audio it plays no chime.
