# Play music and sound effects

This example adds background music, a chime and sound controls to the Last Light starter. The theme loops during a match. The finale replaces it after a win. Each taken light plays the chime. Two sliders set the music and effect volumes separately, and a button mutes both.

## Try the example

From the checkout root, build the SDK and create a starter. Copy the example files into the new game. [media.ts](media.ts) writes three small synthetic WAV clips to the declared paths.

```sh
npm ci
npm run build
npm run --silent simwren -- create ../loud-light --json
cp examples/audio/assets.json examples/audio/client.ts examples/audio/index.html ../loud-light/
node examples/audio/media.ts ../loud-light
cd ../loud-light
npm install
npm run dev
```

Open the root page on port 3177 in two tabs. The page shows "Sound is off" until you tap **Sound on**, a move button or a key. Then the theme starts. The game works without sound, so a player can ignore the prompt.

## Declare the clips

```json
{
  "version": 1,
  "assets": [
    { "name": "chime", "type": "audio", "file": "assets/chime.wav" },
    { "name": "theme", "type": "audio", "file": "assets/theme.wav" },
    { "name": "finale", "type": "audio", "file": "assets/finale.wav" }
  ]
}
```

## Play them

Add `"simwren/audio": "/simwren-audio.js"` to the import map. New starters include it.

```ts
import { openAssets } from "simwren/assets";
import { createAudio } from "simwren/audio";

const audio = createAudio(await openAssets(), { music: 0.5, effects: 0.8, onproblem: showProblem });

// Browsers allow sound only after a tap, click or key press.
button.onclick = () => {
  void audio.unlock();
  room.send(move);
};

// In the snapshot handler: one track per scene and a chime for each taken light.
void audio.music(state.winner === null ? "theme" : "finale");
if (state.lights < previous.lights) void audio.effect("chime");

musicSlider.oninput = () => audio.setVolume("music", Number(musicSlider.value) / 100);
muteButton.onclick = () => audio.mute(!audio.muted);
addEventListener("pagehide", event => {
  if (!event.persisted) void audio.close();
});
```

`music()` runs on every snapshot. The same name does nothing, so the theme never plays twice. A new name stops the old track first. If the browser blocks sound or a clip fails, [client.ts](client.ts) shows the problem and a **Sound on** or **Retry sound** button. The next tap tries again. The [reference](../../docs/reference.md#music-and-sound-effects) lists every method and problem code.
