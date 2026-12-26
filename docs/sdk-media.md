# Assets and audio

[Reference](reference.md) · [Install the SDK](reference.md#use-the-sdk) · [Examples by task](examples.md)

[Game assets](#game-assets) · [Music and sound effects](#music-and-sound-effects)

## Game assets

Declare images, sprite sheets, fonts and audio once in `assets.json` beside `simwren.ts`. `dev`, `rooms`, `screenshot` and `deploy` serve each file at `/assets/NAME` and nothing else. In the browser, `openAssets()` from `simwren/assets` loads each asset by name and `release()` frees it. New starters include `"simwren/assets": "/simwren-assets.js"` in the import map. Add it to an older game. The [asset example](https://github.com/danjdewhurst/simwren/blob/main/examples/assets/README.md) in the full repository adds an image, a sheet, a font and a clip to the starter.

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

The file contains only `version` and `assets`. A game without the file has no assets and works as before.

| Field | Rule |
| --- | --- |
| `name` | Unique. 1 to 64 letters, digits, underscores or hyphens. Start with a letter or digit. The host serves the file at `/assets/NAME`. |
| `type` | `image`, `sheet`, `font` or `audio`. Other fields fail. |
| `file` | A relative path inside the project with forward slashes and a file extension. Each segment uses only ASCII letters, digits, dots, hyphens and underscores, and starts with a letter, digit or underscore. Spaces, hidden segments, `..` and absolute paths fail. The path can have up to 256 characters. A link, named pipe or other non-regular file as the final segment fails. A linked directory passes only when it resolves inside the project. |
| `frameWidth`, `frameHeight` | Sheets only. Whole pixels from 1 to 4096. The image must divide into equal frames. |
| `family` | Fonts only and optional. A string of 1 to 64 letters, digits, spaces, underscores or hyphens. The default is the asset name. Use the family in quotes in CSS and Canvas fonts, for example `'16px "Last Light Icons"'`. |

| Type | Extensions |
| --- | --- |
| `image`, `sheet` | `.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.avif` |
| `font` | `.woff2`, `.woff`, `.ttf`, `.otf` |
| `audio` | `.mp3`, `.m4a`, `.wav`, `.ogg` |

Some Safari versions cannot decode `.ogg`. Use `.m4a` or `.mp3` for audio that must play in every browser. Each file can have up to 16 MiB. All files together can have up to 64 MiB. A list can have up to 256 assets. `assets.json` can have up to 1 MiB.

The host opens each declared file once at startup without a link in the final segment and keeps its bytes in memory. The check does not detect a hard link. Do not hard-link files from outside the project. The check assumes that nobody changes the project tree while the host starts: a directory that becomes a link between the check and the read is not detected. `dev` rebuilds after a change to `assets.json` or a declared file and reads them again after each successful build. Restart `rooms` or `deploy` after a change. The host serves the derived list at `/simwren-assets.json` and each file only at its `/assets/NAME` route. Other paths return 404, including the original file paths. Each response has `X-Content-Type-Options: nosniff`, `Cache-Control: no-cache` and a content-hash `ETag`. The tag is weak (`W/`) on a [compressed response](sdk-api.md#attach-a-host). A matching `If-None-Match` gets 304. The deploy stage copies `assets.json` and the declared files into the image and no other project files.

`check`, `dev`, `rooms`, `screenshot` and `deploy` stop before a host starts when the list is invalid, a file is missing or unreadable, or a limit fails. They exit 1. With `--json` they return `code: "assets"`, a `reason`, a `nextStep` and, for a field, the JSON `path`:

<!-- guide: output -->
```json
{"ok":false,"code":"assets","reason":"Duplicate asset name \"wren\" at $.assets[0] and $.assets[4].","nextStep":"Give each asset a unique name.","path":"$.assets[4].name"}
```

In the browser, `openAssets({ signal })` fetches the list. An aborted signal rejects with its reason. Each method loads its asset once and returns the same promise until you release it. Use the method for the declared type.

| Method | Result |
| --- | --- |
| `image(name)` | An `ImageBitmap`. |
| `sheet(name)` | A `SpriteSheet` with `image`, `frameWidth`, `frameHeight`, `columns`, `rows` and `count`. `frame(index)` returns the source rectangle. Indices start at 0 and run in row order from the top left. Another index throws `RangeError`. |
| `font(name)` | A loaded `FontFace`, added to `document.fonts` under the declared family. |
| `audio(name, context?)` | An `AudioBuffer`, decoded with your context or a 48 kHz offline context. Playback stays in your code. |
| `release(name?)` | Frees one loaded asset, or all of them without a name. It closes bitmaps, removes the font from `document.fonts` and drops the audio. A later call loads again. A load in progress rejects with `released`. |

Release on `pagehide` only when `event.persisted` is false. A page in the back-forward cache can return without a reload. Failures reject with `AssetError` from `simwren/assets`. Check `error.code` and `error.asset`. The message names the asset and a next step. A wrapped failure keeps the original error in `cause`.

| Code | Cause |
| --- | --- |
| `manifest` | The host serves no valid asset list, or the request for it failed. Use the SDK host or add `assetFiles()` to a custom host. |
| `missing` | The name is not in `assets.json`. The message lists the declared names. |
| `type` | The asset has another type. The message names the correct method. |
| `load` | The request or its body failed, or the host returned an HTTP error. |
| `format` | The browser cannot decode the file or rejects the font family, or a sheet does not divide into its frames. |
| `released` | `release` ran before the load finished, even if the load then failed. |

For a custom host, spread `assetFiles(root)` from `simwren/server` into the files for `createHost` or `createRoomHost`. Also serve `/simwren-assets.js` from `simwren/assets`. The function reads every declared file and returns its bytes. Call it once and pass the same result to each host that serves the game. The hosts serve those bytes without a copy, so do not change a returned or custom `Uint8Array` after you pass it to a host. It throws `AssetListError` with `code: "assets"`, `reason`, `nextStep` and `path` for an invalid list or file.

<!-- guide: fragment -->
```ts
import { assetFiles, createRoomHost } from "simwren/server";

createRoomHost(game, { ...files, ...assetFiles(".") }, options);
```

## Music and sound effects

`createAudio(assets, options)` from `simwren/audio` plays declared `audio` assets in the browser. It uses the loader from `openAssets()`. Playback stays outside the rules, state and inputs. Keep one player per page. New starters and solo games include `"simwren/audio": "/simwren-audio.js"` in the import map. Add it to an older game. `dev`, `rooms`, `screenshot` and `deploy` serve the module. A custom host must also serve `/simwren-audio.js` from `simwren/audio`. The [audio example](https://github.com/danjdewhurst/simwren/blob/main/examples/audio/README.md) in the full repository adds music, a chime and volume controls to the starter.

<!-- guide: fragment -->
```ts
import { openAssets } from "simwren/assets";
import { createAudio } from "simwren/audio";
import { sceneTracker } from "simwren/level";

// Call connect() before this line, so a slow asset list never delays the join.
const assets = await openAssets();
const audio = createAudio(assets, {
  music: 0.5,
  effects: 0.8,
  onproblem: problem => showHint(problem.message),
});
// Browsers play sound only after an input event. After the player turns sound on, ask again from each
// input handler while sound does not run.
button.addEventListener("click", () => {
  if (soundChosen && audio.status !== "running") void audio.unlock();
});

const scene = sceneTracker({
  enter: level => void audio.music(level === "cave" ? "drips" : "meadow"),
  leave: () => audio.stopEffects(),
});
// In the snapshot handler:
scene.show(state.world.level);
if (state.score > previous.score) void audio.effect("chime");
```

| Member | Behaviour |
| --- | --- |
| `status` | `locked` until the browser allows sound, then `running`. A device can lock it again. `unavailable` means no Web Audio, or the browser or other code closed the context. A closed context stops all music, and `playing` becomes null. `closed` follows `close()`. |
| `unlock()` | Asks the browser to play sound. Call it from an input event handler. Resolves `true` when audio runs. Otherwise it reports `blocked` and resolves `false` after at most 250 ms. The browser can still start audio after that. Then `status` changes, `onchange` runs and the requested track starts. `unlock()` also loads a failed track again, so call it from game controls only while `status` is not `running`. It never resumes a closed context. |
| `music(name)` | Loops one track and stops the previous one with a short fade. A call with the requested name never restarts the track, so you can call it on every snapshot. It also never loads a failed track again. A different name or the next `unlock()` loads it again. `null` stops the music. While audio is locked, the request waits until audio runs. `music()` never resumes the context itself. A load that finishes after a newer request never starts. Resolves `true` when the track plays. |
| `effect(name)` | Plays a clip once. Clips can overlap. Resolves `false` without sound while audio is locked or the clip fails. Effects never queue for later. |
| `setVolume(channel, value)`, `volume(channel)` | `channel` is `"music"` or `"effects"`. Values run from 0 to 1. A value below 0 becomes 0 and a value above 1 becomes 1. `NaN` or a non-number throws `RangeError`. The default for each channel is 1. Changes ramp over a few milliseconds, so they do not click. |
| `mute(muted)`, `muted` | Silences both channels and keeps the volumes. The music keeps its position, so unmute continues it. |
| `track`, `playing` | `track` is the track that the game requested last. It keeps its name while audio is locked and after a failed load. It is null before the first request, after `music(null)` and after `close()`. `playing` is the track that plays now, or null. Use `playing` to check whether music plays. |
| `stopEffects()` | Stops the effects that play now. An effect whose clip still loads never starts. Call it when a scene ends. |
| `close()` | Stops all sound, disconnects its nodes, removes listeners and closes the context that the module created. A context from `options.context` stays open. Later calls, `setVolume()` and `mute()` change nothing. Release the assets separately. |

Options are `music`, `effects`, `muted`, `context`, `onproblem` and `onchange`. `onchange` runs after a change to the status, the playing track, the mute state or a volume. Problems never throw and never stop the game. An error from `onproblem` or `onchange` goes to `reportError()` and playback continues. `onchange` can call `music()`. The latest request wins and only one track plays. A problem from a request that a newer request replaced, or from a closed player, is never reported. `onproblem` receives `{ code, asset, message, cause }`:

| Code | Cause |
| --- | --- |
| `blocked` | The browser did not allow sound. Call `unlock()` from the next input. `asset` is null. |
| `unavailable` | A clip failed to load or decode, the browser has no Web Audio, or the context closed. `asset` names the clip or is null. `cause` holds the `AssetError` or other error. The next `unlock()` or a different track name loads a failed track again. A failed effect loads again at its next `effect()` call. |

The message can include a technical cause. Show a short text to the player and log the message and `cause` for yourself.

Each clip loads at its first use, so the first effect can play late. To load a clip earlier, call `assets.audio(name)` after `openAssets()`. The loader keeps the decoded clip for the player.

Close the player on `pagehide` only when `event.persisted` is false, as for assets. A page in the back-forward cache can return with its sound intact.

Sound must not surprise or exclude players. Start with sound off, or ask the player first, and start music only after the player turns sound on. Give a mute button and separate music and effect volumes. Keep the button names fixed and show the state with `aria-pressed`. Save the choice and the volumes, for example in `localStorage` inside `try`/`catch`, and use them at the next visit. Show the same information as text where a sound gives information, as the game state already does in the starter.

### Tones without files

`tone(output, options)` from `simwren/audio` plays one short sine tone, so a game can have sound effects without audio files. `output` is a Web Audio node of your own context, such as `context.destination` or a gain node.

<!-- guide: fragment -->
```ts
import { tone } from "simwren/audio";

let context: AudioContext | undefined;
button.addEventListener("click", async () => {
  context ??= new AudioContext();
  await context.resume();
});
// In the snapshot handler:
if (context && state.score > previous.score) {
  tone(context.destination, { from: 660, to: 990, seconds: 0.15 });
}
```

| Option | Rule |
| --- | --- |
| `from` | Required. Start frequency from 20 to 20000 Hz. |
| `to` | End frequency from 20 to 20000 Hz. The pitch glides to it. Default `from`. |
| `seconds` | Length from 0.02 to 10. Default 0.2. |
| `volume` | Peak gain from 0.001 to 1. Default 0.1. |
| `at` | Start time on the clock of the context, in seconds. Finite and 0 or more. Default `context.currentTime`. Add an offset to play a sequence. A past time cuts off the start of the tone. |

The tone rises for 12 ms, or half its length if that is shorter, then fades out. It disconnects its nodes when it ends. An invalid value throws `RangeError` before the function creates a node, also while audio is locked.

`tone()` does nothing while `context.state` is not `running`, so late effects do not play after unlock. An `OfflineAudioContext` is `suspended` until rendering starts, so `tone()` adds nothing to it before `startRendering()`.

You own the context, mute and volume. The volumes, `mute()` and `stopEffects()` of `createAudio()` do not apply to tones. For a common volume or mute, connect the tones to a gain node of your own. To use one context for clips and tones, pass it to `createAudio()` as `context`.

### One sound switch

`bindSound(button, options)` from `simwren/audio` makes a button turn sound on and off for tones and for your own Web Audio nodes. It creates and closes the context. For audio files, use `createAudio()`.

<!-- guide: fragment -->
```ts
import { bindSound } from "simwren/audio";

const sound = bindSound(button, {
  onchange(output) {
    button.textContent = output ? "Sound on" : "Sound off";
  },
  onproblem() {
    button.textContent = "Retry sound";
  },
});
// In the snapshot handler:
if (state.score > previous.score) sound.tone({ from: 660, to: 990, seconds: 0.15 });
```

| Member | Behaviour |
| --- | --- |
| `output` | A gain node while sound is on, or null. Connect your own nodes to it. |
| `tone(options)` | Plays a tone with the options of `tone()`. While sound is off it does nothing and does not check the options. |
| `off()` | Turns sound off and closes the context. It also cancels a start that still waits. A disconnect does not turn sound off. Call `off()` there if your game has a continuous sound that must stop. |
| `unbind()` | Turns sound off and removes the listeners. |

Sound starts off, also after a reload, because a browser needs a user action first. The helper stores no choice. A click makes a new `AudioContext` and the next click closes it. Build your nodes in `onchange(output)` and keep none from an earlier output. Sound also goes off on `pagehide`. A newer click replaces a start that still waits.

A call, another app or a screen lock can stop sound that was on. The helper then asks the browser to start it again, also when the player returns to the page. `output` stays the same. If sound does not start within 2 seconds while the player sees the page, it goes off: `onchange(null)` runs, then `onproblem` with `blocked`. A click before that starts sound again and does not turn it off.

`onchange` runs after sound goes on or off. A start can take up to 2 seconds, because some audio devices are slow. `unlock()` of `createAudio()` waits only 250 ms, but its context can still start later. If a start fails or takes longer, sound stays off and `onproblem` runs once with the same kind of problem object as `createAudio()`. `code` is `blocked`, or `unavailable` without Web Audio. An error from either callback goes to `reportError()`.

The helper sets only `aria-pressed`. Write the button text yourself. Show the same information on screen, because some players leave sound off.
