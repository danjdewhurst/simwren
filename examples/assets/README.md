# Load game assets

This example adds a wren image, a lamp sprite sheet, an icon font and a chime to the Last Light starter. Declare each file once in `assets.json`. The browser then loads it by name in `simwren dev`, `simwren rooms` and a `simwren deploy` container.

## Try the example

From the checkout root, build the SDK and create a starter. Copy the example files into the new game. [media.ts](media.ts) writes four small synthetic files to the declared paths.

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

| Field | Rule |
| --- | --- |
| `name` | 1 to 64 letters, digits, underscores or hyphens. Start with a letter or digit. The host serves the file at `/assets/NAME`. |
| `type` | `image`, `sheet`, `font` or `audio`. |
| `file` | A relative path inside the project with forward slashes. Hidden segments, `..` and symbolic links fail. |
| `frameWidth`, `frameHeight` | Sheets only. Whole pixels from 1 to 4096. The image must divide into equal frames. |
| `family` | Fonts only and optional. The CSS family name. The default is the asset name. |

Images and sheets use PNG, JPEG, WebP, GIF or AVIF. Fonts use WOFF2, WOFF, TTF or OTF. Audio uses MP3, Ogg, WAV or M4A. Each file can have up to 16 MiB. All files together can have up to 64 MiB. A list can have up to 256 assets.

The host reads `assets.json` and every declared file once at startup. Restart `dev`, `rooms` or `deploy` after a change. The host serves the derived list at `/simwren-assets.json` and each file only at its `/assets/NAME` route. Other paths return 404, including the original file paths. The deploy stage copies `assets.json` and the declared files into the image. It copies no other project files.

`check`, `dev`, `rooms` and `deploy` stop before a host starts when the list is invalid. With `--json` they return `code: "assets"`, a `reason`, a `nextStep` and the JSON `path` of the field at fault, for example:

```json
{"ok":false,"code":"assets","reason":"Duplicate asset name \"wren\" at $.assets[0] and $.assets[4].","nextStep":"Give each asset a unique name.","path":"$.assets[4].name"}
```

## Load and release assets

Add `"simwren/assets": "/simwren-assets.js"` to the import map. New starters include it. Keep asset loading in the browser. Game rules, state and inputs stay free of files.

```ts
import { openAssets } from "simwren/assets";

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

addEventListener("pagehide", () => assets.release());
```

`openAssets()` fetches the list. Each method loads its asset once and returns the same promise until you release it. Use the method for the declared type. `sheet(name).frame(index)` returns the source rectangle in pixels. Frame indices start at 0 and run in row order from the top left. An index outside `0` to `count - 1` throws `RangeError`. `audio(name, context)` decodes with your context. Without a context it uses a 48 kHz offline context. Playback stays in your code.

`release(name)` frees one loaded asset. It closes image bitmaps, removes the font from `document.fonts` and drops the decoded audio. `release()` frees all loaded assets. A later load fetches the file again. A load still in progress rejects with code `released`.

Failures reject with `AssetError`. Check `error.code` and `error.asset`. The message names the asset and a next step.

| Code | Cause |
| --- | --- |
| `manifest` | The host serves no valid asset list. Use the SDK host or add `assetFiles()` to a custom host. |
| `missing` | The name is not in `assets.json`. The message lists the declared names. |
| `type` | The asset has another type. The message names the correct method. |
| `load` | The request failed or returned an HTTP error. |
| `format` | The browser cannot decode the file, or a sheet does not divide into its frames. |
| `released` | `release` ran before the load finished. |

## Custom hosts

Spread `assetFiles(root)` from `simwren/server` into the files for `createHost` or `createRoomHost`. Also serve `/simwren-assets.js` from `simwren/assets`. The function throws `AssetError` with `reason`, `nextStep` and `path` for an invalid list.

```ts
import { assetFiles, createRoomHost } from "simwren/server";

createRoomHost(game, { ...files, ...assetFiles(".") }, options);
```
