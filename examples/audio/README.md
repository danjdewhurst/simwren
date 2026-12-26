# Play music and sound effects

This example adds background music, a chime and sound controls to the Last Light starter. The theme loops during a match. The finale replaces it after a win. Each move plays the chime once. Two sliders set the music and effect volumes separately, and a button mutes both. Sound stays off until the player turns it on. The page saves that choice, the mute state and both volumes for the next visit.

## Try the example

From the checkout root, build the SDK and create a starter. Copy the example files into the new game. They replace the starter's `client.ts` and `index.html`. The example's import map matches the starter's. [media.ts](media.ts) writes three small synthetic WAV clips to the declared paths.

<!-- guide: checkout -->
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

Open the root page on port 3177 in two tabs. The page shows "Sound is off" until you select **Sound on**. Then the theme starts. Moves never turn sound on. After you turn sound on, a move button or a shortcut asks the browser again if it blocked sound. Press <kbd>M</kbd> to mute or unmute. The game works without sound, so a player can ignore the sound controls.

## Declare the clips

<!-- guide: data -->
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

The starter import map already includes `"simwren/audio": "/simwren-audio.js"`. Add it to an older game.

<!-- guide: fragment -->
```ts
import { openAssets } from "simwren/assets";
import { createAudio } from "simwren/audio";

// Connect to the room first. Then wait for the asset list.
const audio = createAudio(await openAssets(), { music: 0.5, effects: 0.8, onproblem: showProblem });

// Start music only after the player turns sound on. Browsers allow sound only after an input event.
soundButton.onclick = () => {
  soundChosen = true;
  void audio.unlock();
  void audio.music(scene);
};
moveButton.onclick = () => {
  if (soundChosen && audio.status !== "running") void audio.unlock();
  room.send(move);
};

// In the snapshot handler: one track per scene and a chime for each move.
if (sceneChanged) audio.stopEffects();
if (soundChosen) {
  void audio.music(state.winner === null ? "theme" : "finale");
  if (state.lights < previous.lights) void audio.effect("chime");
}

musicSlider.oninput = () => audio.setVolume("music", Number(musicSlider.value) / 100);
muteButton.onclick = () => audio.mute(!audio.muted);
addEventListener("pagehide", event => {
  if (!event.persisted) void audio.close();
});
```

`music()` runs on every snapshot. A call with the requested name never restarts the track. A new name fades the old track out first. A track that fails to load waits for the next `unlock()` or a different name. If the browser blocks sound or a clip fails, [client.ts](client.ts) shows a short note and a **Sound on** or **Retry sound** button. It logs the technical cause to the console. While sound does not run, the next button press or shortcut tries again. Only **Sound on** and **Retry sound** load a failed track again, so a missing track does not load on every move. A failed chime loads again at the next move. The note goes when the clip plays or the game changes to another track. If the asset list failed, the next clip asks for it again. The [reference](../../docs/sdk-media.md#music-and-sound-effects) lists every method and problem code.

## Accessibility

- Sound starts only after the player selects **Sound on**. The page saves the choice in `localStorage`. A blocked storage leaves sound off at the next visit. If the browser locks sound at the next visit, the note asks the player to select **Sound on** again.
- **Mute** keeps its name and reports its state with `aria-pressed`. <kbd>M</kbd> toggles it, also with Shift. The page ignores the shortcut with Ctrl, Alt or Meta.
- The sliders are named Music and Effects. The percentage beside each slider is hidden from screen readers, because the slider announces its own value.
- The sound note is a polite live region. A repeated problem is announced again. When **Sound on** or **Retry sound** hides itself, focus moves to **Mute**. When Web Audio stops and the sound controls become disabled, focus moves to the first enabled game button.
- Without Web Audio the sound controls are disabled and the note says that sound is unavailable.
- The game state is always visible as text, so a player who cannot hear the chime loses nothing.

### Controls and accessibility

Expand **Controls and accessibility** below Sound. Each local player slot has a separate profile on this browser and origin. A new person who takes the same slot shares its settings. Player 1 inherits the earlier sound choice. Reset restores the initial system motion preference, original colours, 100% subtitles, sound off and default controls.

| Action | Key | Standard pad button |
| --- | --- | --- |
| Take 1 | 1 | 0 |
| Take 2 | 2 | 1 |
| Play again | R | 9 |
| Mute | M | 3 |

Choose a free key or pad button for each action. The menu disables choices that another action uses. To exchange two occupied shortcuts, assign a spare to one first. **First touch button** exchanges both move buttons and their Tab order. Native buttons also accept Enter and Space.

For a silent match, leave sound off in both tabs. Select **Reduce motion** to suppress the star movement. Use the same shortcut for Take 1 on each turn until Player 1 wins. The status, count, speaker and move cue identify the result without colour or sound. The last cue remains until the next move. Try High contrast or Ocean and 200% subtitles, then reload to check the saved choices. The [UI reference](../../docs/sdk-ui.md#browser-ui) describes the reusable profile API.
