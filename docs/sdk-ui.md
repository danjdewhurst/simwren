# Controls and Canvas

[Reference](reference.md) · [Install the SDK](reference.md#use-the-sdk) · [Examples by task](examples.md)

[Browser UI](#browser-ui) · [Movement](#movement) · [Camera look](#camera-look) · [Tile boards](#tile-boards) · [Canvas size](#canvas-size) · [Isometric boards](#isometric-boards) · [Instant replay](#instant-replay)

## Browser UI

Both starter import maps and the solo games include `simwren/ui`. The responsive layout uses the scoreboard, controls and canvas helpers. The minimal layout loads none until you import one. For an older game, rebuild or reinstall the SDK and add `"simwren/ui": "/simwren-ui.js"` beside `simwren/client` in the import map. The local CLI serves both modules. A custom host must supply the same routes or bundle the modules.

This example expects a canvas, a score container, a status paragraph and a button with ID `boost`. The server supplies each player's scores, turn and result. Keep command validation in the game rules.

<!-- guide: fragment -->
```ts
import { connect } from "simwren/client";
import { bindControls, canvas2d, scoreboard, type MatchDisplay } from "simwren/ui";

const show = scoreboard(document.querySelector<HTMLElement>("#scores")!,
  document.querySelector<HTMLElement>("#status")!, ["Coral", "Sky"]);
const boost = document.querySelector<HTMLButtonElement>("#boost")!;
const art = canvas2d(document.querySelector("canvas")!);
boost.disabled = true;
const room = connect<MatchDisplay & { fuel: number }, { boost: true }>(snapshot => {
  const { state, connected, slot } = snapshot;
  show(snapshot, state);
  boost.disabled = !connected.every(Boolean) || state.winner != null || state.turn !== slot;
  art.clear();
  art.bar({ x: 8, y: 8, width: 100, height: 12 }, state.fuel / 100, "gold", "navy");
}, () => {
  boost.disabled = true;
});
const unbind = bindControls([{ button: boost, key: "b", run: () => room.send({ boost: true }) }]);
```

`room.send(command)` returns `number | false`: the command's sequence on this connection, from 1, or `false` when the socket is closed. A truthy check still works. Each snapshot also carries `tick` and `ack`, the steps in the current match and the latest command sequence that the room handled. [Prediction](prediction.md#acknowledgements-on-the-wire) uses them.

**Practice bots.** `room.practice(bots)` returns `{ start(), stop(), active }`. `start()` gives one free seat to a bot and returns false if the room is full or cannot take a bot now. `stop()` closes every bot of this page. `active` counts the bots that play or still connect. In a single room, show your own button and call `start()` when the player presses it. In a private room, the lobby [shows the button](rooms.md#play-with-a-bot). [Tide Call](https://github.com/danjdewhurst/simwren/blob/main/examples/tide-call/client.ts) does both with the bots of its offline match.

A private room can send only changes. The view stays the same, and `room.onCritical(handler)` receives its events. See [partial entity snapshots](rooms.md#partial-entity-snapshots).

If the draw callback throws or its promise rejects, the SDK closes the connection. It then passes the original error to `reportError()`, or to `console.error()` in a browser without it. Check the browser console for the message, file and line. `simwren dev` also [shows them](dev.md#reload-after-an-edit) on the page and in stderr. For a malformed snapshot, the console never shows the contents.

If the draw callback returns a promise, a single room still calls it for each new snapshot. Slow draws can then overlap: an older one can paint last, or after `closed`. A private room runs one draw at a time and goes on with the latest snapshot, so test a slow draw in `dev`. Load assets before you connect, or let only the latest snapshot paint after the load:

<!-- guide: fragment -->
```ts
const images = loadImages(); // One promise for the page, not one for each draw.
let latest: Snapshot<View> | undefined;
const room = connect<View, Move>(async snapshot => {
  latest = snapshot;
  const art = await images;
  if (latest === snapshot) paint(art, snapshot);
}, reason => {
  latest = undefined;
  showClosed(reason);
});
```

**Scores.** Create `scoreboard(root, status, names?)` once with two separate elements. Call its return value with a snapshot and a `MatchDisplay`. Supply one numeric score per slot in absolute order. Names default to Player 1, Player 2 and so on. To show the [names from a private room](rooms.md#player-names), pass `names: snapshot.names` in the `MatchDisplay`. A `null` entry uses the fixed or default name. The helper creates a `.player[data-slot]` row with a name span and a score in `strong`. It marks the local name with “(you)” and writes all labels as text. It reuses the rows until the slot count changes.

The live status shows a wait if a slot is vacant. Otherwise it shows the result, turn or active play, in that order. `winner` accepts a zero-based slot, `"all"` for a shared win or `"draw"`. Omit `winner` or use `null` during play. Omit `turn` or use `null` for simultaneous play. An optional `message` overrides automatic status text. Invalid slots and mismatched list lengths throw `RangeError`.

**Controls.** Each `Control` supplies a native `button`, a `run` callback, a `hold` callback or both, an optional exact `KeyboardEvent.key` and an optional `gamepad` button index. TypeScript and the runtime reject a control without `run` or `hold`. Use distinct buttons from one document, and unique shortcuts and gamepad buttons per call. Release a button before you bind it again. Invalid bindings throw before registration. Keep Enter, Space and Tab for native keyboard use. Shortcuts ignore repeats, composition, editable fields, unavailable buttons and keys with Ctrl, Alt or Meta. Shift can produce a matching printable character. The helper sets `aria-keyshortcuts`. Call `unbind()` when you remove the controls to detach the listeners and restore prior shortcut labels.

All devices share one action. `run` executes once per activation. A mouse click, a tap, Enter or Space on the focused button and assistive technology use the native click. A shortcut runs on its first keydown. A gamepad button runs when it changes to pressed. A tap and its compatibility click count as one activation. A pointer that leaves the button before release does not run the action. Keep validation in the game rules, because the server still checks each command.

For a shortcut or a gamepad press, `hold(true)` runs before `run`. A pointer reports `hold(true)` on press and `hold(false)` on release, then its click runs `run`. The helper passes an error from a callback to `reportError` and continues, so other controls and later presses still work. If two bindings in one document use the same shortcut or gamepad button, a press reaches only the earliest binding whose control is available.

While a modal dialog is open, a shortcut or a gamepad press can only activate a button in the top modal. This includes a modal in an open shadow root, such as **Room options** on a private host. The browser keeps focus in the top modal, so the helper uses focus to find it. If focus is outside every modal and one modal is open, only buttons in that modal respond. If focus is outside every modal and two or more modals are open, no control responds, because the helper cannot tell which modal is on top. The helper cannot see a dialog in a closed shadow root. Without `:modal` support, an open dialog limits shortcuts and gamepad presses only while focus is inside it.

`gamepad` uses the [standard layout](https://w3c.github.io/gamepad/#remapping) index, for example 0 for the bottom face button, 9 for Start and 14 or 15 for left or right on the directional pad. The helper reads the same index from every connected gamepad, and each gamepad presses separately. A gamepad with `mapping` set to `"standard"` follows that layout. Other gamepads report an empty `mapping` and can number their buttons differently. A gamepad press counts only while the document has focus and is visible. The helper polls gamepads on each animation frame while one is connected, so it misses a press and release between two frames. A button already down at binding, during focus loss or while the page is hidden must rise before it counts.

Browsers expose gamepads only in a secure context, such as HTTPS or `localhost`. A page on a plain HTTP network address, or one that a permissions policy blocks, gets no gamepad input. Keyboard and pointer input still work. A gamepad press is not a user activation. A `run` callback from a gamepad cannot open a popup, enter full screen or start audio that needs one.

`hold(true)` reports the start of a hold from a pointer, a key or a gamepad button. `hold(false)` reports the end after the last of these releases the control. Focus loss, a hidden page, `pagehide` and `unbind()` end every hold. Removal of a gamepad ends the holds of that gamepad. A modal dialog that blocks a control ends its gamepad hold, and the gamepad button must rise before it counts again. Meta, or Command on macOS, ends key holds, because macOS sends no keyup for a key that is down while Command changes. A key release ends its hold even while a dialog such as **Room options** has focus. A pointer hold also ends on `pointercancel`, `lostpointercapture`, or a later pointer event with no buttons down, for example after the button becomes disabled. A context menu ends a mouse hold. A long touch or pen press keeps its hold, and the helper stops the context menu on the held button. A menu elsewhere on the page still opens. A menu that the browser reports as mouse input ends every pointer hold. A held button has a `data-held` attribute for styling. Give a held control a shortcut for keyboard players, and add `touch-action: none` to stop a touch scroll from cancelling the hold.

For a control with `run`, native Enter and Space activation runs the action without a hold. A control with only `hold` has no click action. While it has focus, Enter or Space holds it from keydown until keyup or blur. A click without a pointer or key, for example from assistive technology or `button.click()`, toggles its hold. The first click starts the hold and the next click ends it. Enter and Space with Ctrl, Alt or Meta neither hold the control nor activate it natively, so they cannot toggle the hold. A modifier pressed during a key hold does not keep the hold, and a keyup outside the button still ends it, for example after `hold(true)` disables the button. If the button becomes disabled, hidden or removed during a toggled hold, the hold ends at the next key or pointer press in the document. If the binding has gamepad buttons and a gamepad is connected, the next gamepad poll also ends it. Without such an event, it ends at focus loss, a hidden page, `pagehide` or `unbind()`. Show the held state in the game so that assistive technology users can follow it.

<!-- guide: fragment -->
```ts
const thrust = document.querySelector<HTMLButtonElement>("#thrust")!;
const unbindThrust = bindControls([
  { button: thrust, key: "ArrowUp", gamepad: 7, hold: held => room.send({ thrust: held }) },
]);
```

Use `codes` for actions on Space, Shift or a fixed key position. It takes a list of [`KeyboardEvent.code`](https://developer.mozilla.org/en-US/docs/Web/API/UI_Events/Keyboard_event_code_values) values, and any of them activates the control.

<!-- guide: fragment -->
```ts
const jump = document.querySelector<HTMLButtonElement>("#jump")!;
const sprint = document.querySelector<HTMLButtonElement>("#sprint")!;
const unbindActions = bindControls([
  { button: jump, codes: ["Space"], hold: held => room.send({ jump: held }) },
  { button: sprint, codes: ["ShiftLeft", "ShiftRight"], hold: held => room.send({ sprint: held }) },
]);
```

A code follows the rules of a `key` shortcut, with these differences:

- Shift does not block it.
- It works while CSS hides the button, for example on a desktop layout. A disabled, `hidden` or inert button turns it off. So does a closed `<dialog>`, or a `hidden` or inert element, around the button or around the host of its open shadow root. The `gamepad` button of a control with codes follows the same rule. Without codes, CSS that hides the button turns off its gamepad button.
- Space keeps its native action while a button, a summary, a media player or an element with an interactive role such as `role="button"` contains the focus. The helper cannot see inside a closed shadow root. Give its host an interactive role, or stop the event in the component.
- The helper does not set `aria-keyshortcuts`, because letters differ by layout. Show the keys on the page.

Enter, Tab, Alt, Control, Meta and a duplicate in one call throw. Codes work beside [`bindMovement`](#movement), as in Wildwood and Lantern Yard. If your game stores short taps until its next read, clear them on focus loss and Command, because `hold(false)` does not.

`Control` is a type alias, so an interface cannot extend it. Use an intersection type. `control.run` can be `undefined`.

**Player preferences.** Import `playerPreferences`, `preferenceProblem`, `subtitle` and the `PlayerPreferences` type from `simwren/ui`. The [Last Light audio example](https://github.com/danjdewhurst/simwren/tree/main/examples/audio) shows a complete editor and game.

<!-- guide: fragment -->
```ts
const profile = playerPreferences("my-game:player-a", {
  controls: { boost: { key: "b", gamepad: 0, touch: "left" } },
  sound: { on: false, muted: false, music: 0.5, effects: 0.8 },
  reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches,
  palette: "default", subtitles: true, subtitleScale: 1,
});
const next = profile.read();
next.subtitleScale = 1.5;
const { problem, persisted } = profile.save(next);
subtitle(captionElement, profile.read(), { speaker: "Pilot", text: "Boost ready" });
```

Use a nonempty game and player identifier, without credentials. Each profile reads version 1 from local storage once. An optional third argument supplies `getItem` and `setItem`. Missing, corrupt, incompatible or inaccessible data selects the supplied defaults. Invalid defaults throw. `read()` returns a copy. `save(next)` and `reset()` return a null problem on success, including in-memory changes when storage fails (`persisted: false`). Reset restores the original defaults. An invalid edit leaves the active profile unchanged. `preferenceProblem(defaults, candidate)` checks without saving and returns null or a reason (`invalid` or `conflict`) with the action and field when known.

Keep the same action names and assign each a unique lowercase ASCII letter, digit or arrow key name, standard gamepad index (0–16) and named touch position from the defaults. Swap touch positions together and move the native buttons in DOM order to preserve keyboard order. Unbind before each new `bindControls` call. Pass `{ foldCase: true }` as the second argument to match uppercase input to lowercase shortcuts. The default stays case-sensitive.

Music and effect volumes range from 0 to 1. Use the sound values with `createAudio` and keep browser activation separate. The game applies its own `default`, `contrast` and `ocean` colours and skips optional motion when requested. Call `subtitle(node, preferences, cue)` on game events regardless of sound availability. It writes plain text with a speaker label at 1–2 rem. A null cue or disabled subtitles clears and hides the node.

**Canvas.** `canvas2d(canvas)` requires a 2D context. Coordinates use the canvas bitmap size before CSS scaling. Use `art.ctx` for custom work. The helpers preserve drawing styles and the current path. Supply a text equivalent alongside visual information.

| Method | Effect |
| --- | --- |
| `clear()` | Clear the canvas rectangle under the current transform and clip. |
| `rect(x, y, width, height, color)`, `circle(x, y, radius, color)` | Fill a rectangle from its top left or a circle about its center. |
| `text(value, x, y, font, color)` | Center a string at the point with a canvas font such as `"24px system-ui"`. |
| `grid(columns, rows, draw)` | Visit each cell in row order with zero-based `column`, `row` and its box. Both counts must be positive safe integers. |
| `bar(box, fraction, color, track)` | Fill from left to right. Clamp a finite fraction to 0–1. |
| `sprite(image, box, source?)` | Scale a loaded image or canvas into the destination. Use an optional source box for a sprite sheet. |
| `animate(sheet, box, clip, ms)` | Draw the frame of a clip that shows `ms` milliseconds after the clip starts. |
| `camera(view, draw)` | Run `draw` in world coordinates. The world point `view.x`, `view.y` appears at the canvas top left, scaled by `view.zoom`. |
| `layers(items)` | Draw each item's `draw` callback in order of `layer`, then `depth`, then list position. |

A box has `x`, `y`, `width` and `height`. Invalid grid counts and nonfinite fractions throw `RangeError`. The helpers never fetch assets or send commands on their own.

**Sprites, layers and camera.** Animation time and the camera are display state. Keep them in the browser and out of game state, so the same inputs give the same states with or without graphics. Draw the world through `camera`, then fixed overlays such as edge markers after it in canvas pixels. Keep scores and other text in HTML beside the canvas, so zoom, text size and forced colors apply to them. Give the canvas `role="img"` and point `aria-describedby` at that text.

<!-- guide: fragment -->
```html
<div id="scores"></div>
<canvas width="320" height="240" role="img" aria-label="Level" aria-describedby="scores"></canvas>
<p id="status"></p>
```

<!-- guide: fragment -->
```ts
import { openAssets } from "simwren/assets";
import { connect } from "simwren/client";
import { canvas2d, type Clip, follow, type Layered, scoreboard } from "simwren/ui";

type State = { hero: { x: number; y: number }; scores: number[] };
const canvas = document.querySelector("canvas")!;
const art = canvas2d(canvas);
art.ctx.imageSmoothingEnabled = false; // Sharp pixel art.
const show = scoreboard(document.querySelector("#scores")!, document.querySelector("#status")!);
const sheet = await (await openAssets()).sheet("sprites");
const walk: Clip = { frames: [0, 1, 2, 3], fps: 8 };
const world = { width: 640, height: 480 };
let hero = { x: 320, y: 240 }; // World units: the center of the hero.
connect<State, never>(
  snapshot => {
    hero = snapshot.state.hero;
    show(snapshot, { scores: snapshot.state.scores }); // Real text, not canvas pixels.
  },
  () => {},
);

const started = performance.now();
function frame(now: number) {
  // No other transform is active, so the canvas bitmap size is the view size in canvas pixels.
  const view = follow(hero, canvas, world);
  const heroBox = { x: hero.x - 16, y: hero.y - 16, width: 32, height: 32 };
  art.clear();
  art.camera(view, () => {
    const items: Layered[] = [
      { layer: 0, draw: () => art.rect(0, 0, world.width, world.height, "#2b5946") },
      { layer: 1, depth: hero.y, draw: () => art.animate(sheet, heroBox, walk, now - started) },
    ];
    art.layers(items);
  });
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
```

- `animate(sheet, box, clip, ms)` takes its arguments in the order of `sprite(image, box, source?)`: what to draw, where, then which frame.
- A `Sheet` has an `image`, a frame `count` and `frame(index)`, which returns a source `Box`. `SpriteSheet` from `simwren/assets` fits. A `Clip` lists zero-based sheet frame indices and a positive `fps`. `loop` is true, false or omitted, and defaults to true. `Box`, `Sheet`, `Clip`, `Camera` and `Layered` are exported read-only types.
- `frameAt(clip, ms)` returns the sheet frame index. Clip frame k starts at exactly (k × 1000) / fps ms. A looping clip repeats. Otherwise the last frame stays. A negative time shows the first frame, because an animation frame timestamp can come before the start time. A nonfinite time, an empty clip, an invalid fps, a `loop` that is not a boolean or a frame index that is not a non-negative integer throws `RangeError`.
- `animate` also throws `RangeError` before it draws if the sheet `count` is not a positive safe integer or any clip frame is outside the sheet, even a frame the clip does not show yet.
- `follow(point, canvas, world)` centers a camera on a world point and keeps the view inside a world from (0, 0) to `world.width` and `world.height`. `canvas` is the drawing size in the units that `camera` uses and an optional `zoom`. A world smaller than the view stays centered. Nonfinite values, a size that is not positive and a zoom that is not positive and finite throw `RangeError`.
- `camera` rounds its offset to whole units of the current coordinates. With no other transform, those are canvas pixels. If you scale the context first, for example by the device pixel ratio, pass `follow` the canvas size in the scaled units. The offset then rounds to whole scaled units, which are whole device pixels only for an integer scale.
- Each `layers` item draws between `save` and `restore`, so it starts with the canvas state from before the call. `camera` and `layers` restore the canvas state even when a callback throws. A callback that calls `ctx.save()` must restore it before it returns or throws, or its state stays on the stack. Both check every position, layer and depth before they draw. Equal layers and depths keep list order.

See how [Burrow Run](https://github.com/danjdewhurst/simwren/blob/main/examples/burrow/render.ts) animates two wrens and seeds, follows the local wren, marks items outside the view and describes the picture in text.

## Movement

`bindMovement` turns held keys, held buttons, short taps and a gamepad stick into one direction. Read it once per snapshot or tick. It sends nothing. [Lantern Yard](https://github.com/danjdewhurst/simwren/blob/main/examples/lantern-yard/client.ts), [Wildwood and Echo Valley](https://github.com/danjdewhurst/simwren/blob/main/examples/trail-controls.ts) use it. [Harbour Run](https://github.com/danjdewhurst/simwren/blob/main/examples/harbour/client.ts) turns the result into throttle and steer. [Lantern Leap](https://github.com/danjdewhurst/simwren/blob/main/examples/lantern-leap/client.ts) uses only left and right and binds the jump with `bindControls`. [Paint the Quay](https://github.com/danjdewhurst/simwren/blob/main/examples/paint-quay/steer.ts) turns the result into one of four moves.

<!-- guide: fragment -->
```ts
import { bindMovement } from "simwren/ui";

const button = (id: string) => document.querySelector<HTMLButtonElement>(id)!;
const movement = bindMovement({
  up: button("#up"), down: button("#down"), left: button("#left"), right: button("#right"),
});
// Call this for each snapshot.
function sendMove() {
  const { x, y } = movement.read();
  if (x || y) room.send({ x, y });
}
```

- `read()` returns `x` and `y` from -1 to 1. Right and down are positive. The vector is never longer than 1, so a diagonal is not faster.
- `read()` includes each tap since the last read, then consumes it. A held direction wins over a tap on the same axis. Two opposite held directions cancel. The last of two opposite taps wins.
- `keys` is `"both"` (default), `"arrows"` or `"wasd"`. Keys match `KeyboardEvent.code`, the position on the keyboard, so WASD keeps its shape on other layouts. The helper does not set `aria-keyshortcuts`, because the letters differ by layout.
- The left stick of the first connected gamepad with the standard mapping moves too. Keys and buttons win over it. `deadZone` is the distance from the centre that reads as 0, from 0 up to but not including 1. The default is 0.2. Outside it, the stick keeps its value.
- Focus loss, a hidden page, `pagehide` and `clear()` drop all input, including taps. A key, button or stick that is still held must be released before it counts again. The same applies after `read()` finds that a dialog or a disabled button blocks the input, and to a stick pushed at binding. Command drops held keys and taps.
- `unbind()` removes the listeners. After it, `read()` returns 0 for both axes.

The buttons and keys follow the [`bindControls` rules](#browser-ui) for modifiers, composition, text fields, dialogs and Command, with the differences of `codes`. Shift does not block a movement key, because it often means sprint. The keys and the stick also work while CSS hides the buttons, for example on a desktop layout. A disabled, `hidden` or inert button turns off its keys and its side of the stick.

An invalid `deadZone` or `keys` value throws `RangeError`. Use four distinct buttons that no other binding holds. Bind jump, sprint and other actions with [`codes` in `bindControls`](#browser-ui). The server must still validate each command. If the rules accept only some directions, round the result first, as Lantern Yard does. The stick is tested with a simulated gamepad. No physical gamepad was tested.

## Camera look

`bindLook` turns a drag, a two-finger pinch, the wheel, two keys and the right gamepad stick into camera changes. It does not import Three.js. [Wildwood and Echo Valley](https://github.com/danjdewhurst/simwren/blob/main/examples/trail-controls.ts) use it with [`createFollowCamera`](sdk-3d.md).

<!-- guide: fragment -->
```ts
import { bindLook } from "simwren/ui";

const look = bindLook(document.querySelector("canvas")!, {
  look: (dx, dy) => follow.orbit(dx, dy),
  zoom: steps => follow.zoom(steps * 0.5),
});
let last = performance.now();
function frame(now: number) {
  look.update((now - last) / 1000);
  last = now;
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
```

- `look(dx, dy)` receives radians. Positive `dx` turns the view left and positive `dy` raises the camera, as in `follow.orbit`. A drag to the right turns the view right.
- `zoom(steps)` receives 1 or -1 for each wheel event. Positive steps zoom out. A pinch gives one step for each 20 CSS pixels between the fingers, in parts of a step.
- One pointer turns. Two pointers only zoom. When one finger lifts, the other continues to turn without a jump. A third pointer does nothing. Only the primary mouse button drags, and its release ends the drag even while another button is down.
- `update(seconds)` applies the keys and the stick. Call it once per frame. One call turns for at most 0.1 seconds, so a pause does not cause a large turn. A key tapped between two calls still turns once.
- `keys` holds the physical keys that turn left and right, by `KeyboardEvent.code`. The default is `["KeyQ", "KeyE"]`. The keys win over the stick for left and right.
- `radiansPerPixel` sets the drag speed (default 0.006). `radiansPerSecond` sets the speed of a held key and a fully pushed stick (default 2). `deadZone` works as in [`bindMovement`](#movement).
- Focus loss, a hidden page, `pagehide` and `clear()` drop all input. So does an open dialog, such as **Room options**, at the next move or `update`. A pointer, key or stick that is still held must be released before it counts again. Command drops the keys. A cancelled or lost pointer ends its own drag. `unbind()` removes the listeners.

Touches on buttons outside the canvas do not count as canvas pointers, so one thumb can hold a [`bindMovement`](#movement) button while the other looks. The keys follow the [`bindControls` rules](#browser-ui) for modifiers, composition, text fields and dialogs, and Shift does not block them. Invalid options throw `RangeError`.

The canvas needs CSS, because the helper sets no styles:

<!-- guide: fragment -->
```html
<style>
canvas { touch-action: none; user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; }
</style>
```

Without `touch-action: none`, the browser takes the touch to scroll or zoom the page, and the look stops. With it, a touch on the canvas never scrolls or zooms the page. Touches elsewhere keep their page action, so give held buttons `touch-action: none` too. The wheel on the canvas never scrolls or zooms the page. A long touch opens no context menu during a look. The secondary mouse button still opens the menu and ends a drag. Without `user-select: none` on the page, a drag can select nearby text.

The pinch and the stick are tested with emulated touch and a simulated gamepad. No physical phone or gamepad was tested.

## Tile boards

`bindTiles` selects square tiles on a canvas by mouse, pen, touch and keyboard. It keeps one cursor for all of them. It draws nothing and sends nothing. [Seed Dash](https://github.com/danjdewhurst/simwren/blob/main/examples/seed-dash/client.ts) and [Thornwall](https://github.com/danjdewhurst/simwren/blob/main/examples/thornwall/client.ts) use it.

<!-- guide: fragment -->
```html
<canvas width="312" height="216" tabindex="0" role="application"
  aria-label="Field, 13 by 9 tiles. Move with the arrow keys. Press Enter to select."></canvas>
<p id="tile" role="status"></p>
```

<!-- guide: fragment -->
```ts
import { bindTiles } from "simwren/ui";

const tiles = bindTiles(document.querySelector("canvas")!, {
  columns: 13,
  rows: 9,
  select: ({ column, row }) => room.send({ x: column, y: row }),
  change(tile, source) {
    if (tile && source === "key")
      document.querySelector("#tile")!.textContent = `Column ${tile.column + 1}, row ${tile.row + 1}`;
  },
});
```

- `select(tile)` runs once for a primary click or tap, and for Enter or Space on the focused canvas. A held key selects once. Set `press: true` to select when the pointer goes down, for games where the length of a click is too slow.
- Mouse and pen hover, a selection and the arrow keys move the cursor. The first arrow key starts from the centre tile. The cursor stops at the edges. `change(tile, source)` runs when a pointer reaches or leaves a tile and on each arrow key, even at an edge. `source` is `"pointer"` or `"key"`.
- Read `tiles.tile` when you draw the cursor. Tiles count from 0. It is `null` before the first move. It becomes `null` again when a mouse or pen leaves the canvas, unless the canvas has focus.
- Keys with Ctrl, Alt or Meta keep their browser action. Points outside the board and canvases without a size do nothing.
- `columns` and `rows` must be positive safe integers, or `bindTiles` throws `RangeError`. Call `unbind()` to remove the listeners.

The board must fill the canvas content box. A border is fine. Padding, `object-fit` and rotation are not supported. Supply `tabindex`, a role and an accessible name, draw a visible cursor and focus outline, and announce the tile in a live region.

## Canvas size

`observeCanvas(canvas, resize, options?)` reports the CSS size of a canvas and the device pixel ratio. Use it for a canvas that fills the window or its container. [Echo Valley](https://github.com/danjdewhurst/simwren/blob/main/examples/echo-valley/scene.ts) and [Wildwood](https://github.com/danjdewhurst/simwren/blob/main/examples/wildwood/scene.ts) use it.

<!-- guide: fragment -->
```ts
import { observeCanvas } from "simwren/ui";

const canvas = document.querySelector("canvas")!;
const stop = observeCanvas(canvas, ({ width, height, ratio }) => {
  canvas.width = Math.floor(width * ratio);
  canvas.height = Math.floor(height * ratio);
  draw();
});
```

- `resize({ width, height, ratio })` runs once during the call if the canvas has a size. It runs again only when a value changes, for example after a layout change, a browser zoom or a move to another monitor.
- `width` and `height` are whole CSS pixels from `clientWidth` and `clientHeight`. A canvas with no width or no height, such as a hidden one, reports nothing.
- `ratio` is `devicePixelRatio`, but at most `maxRatio`. The default is 2. A lower limit reduces GPU work. `maxRatio` must be finite and at least 1, or `observeCanvas` throws `RangeError`.
- The helper never changes the canvas. A new bitmap size clears it, so draw again after you set one. With Three.js, call `renderer.setDrawingBufferSize(width, height, ratio)`.
- Call `stop()` when you remove the canvas. A second call does nothing.

Give the canvas a CSS width and height, such as `width: 100vw; height: 100dvh`. Without them, each new bitmap size changes the layout, and the canvas can grow without end. Do not add padding, because `clientWidth` includes it.

## Isometric boards

Import `isometric` from `simwren/ui`. Call `const board = isometric(origin, halfWidth)` with the centre of tile (0,0) and the zoomed half-width in CSS pixels. Nonfinite camera values or a nonpositive width throw `RangeError`.

- `board.project({ x, y })` maps tile coordinates to a 2:1 diamond board. `board.tile(point)` maps canvas-relative CSS pixels back to integer tiles. Half ties round toward positive infinity. The inverse treats points within floating-point error of an edge as ties (at most 1e-8 tile). Apply board limits yourself.
- `board.order(items)` returns a new array sorted by foot depth (x + y), then unique numeric ID (`id`). Split wide props into tile faces.
- `board.hidden(ordered, actor, covers)` checks whether any later item covers the projected foot via `covers(item, anchor)`. Pass the same actor object as in the array or get a `RangeError`.

## Instant replay

[Seed Dash](https://github.com/danjdewhurst/simwren/blob/main/examples/seed-dash/client.ts) and [Lantern Yard](https://github.com/danjdewhurst/simwren/blob/main/examples/lantern-yard/client.ts) use the same timeline. Run `npm start` or `npm run start:yard`. Select **Replay** to watch the last 30 seconds, or drag the slider to pause at a specific tick. Choose **½×** for slow motion. **Play** restarts a finished clip. **Live** jumps to the latest view. Other players continue to play. The controls ignore game input until you return to live play.

<!-- guide: fragment -->
```ts
import { bindReplay } from "simwren/ui";

let latest: Snapshot<View> | undefined;
const replay = bindReplay<View>(panel, game.tickMs, past => {
  const frame = past ?? latest;
  if (frame) draw(frame.state);
}, 30_000);

function receive(frame: Snapshot<View>) {
  latest = frame;
  replay.receive(frame);
}
```

Use a dedicated container with `tabindex="-1"` so **Live** can return focus to it. The helper replaces its children and calls the renderer with `undefined` for live play, including setup and reset. Feed the timeline every live snapshot, even when paused. Keep prediction on the live path. Check `replay.active` before you accept or send game input and clear held actions on mode changes. On disconnect, clear `latest`, call `replay.reset()` and clear private content from the screen.

For custom controls use `createReplay<View>(tickMs, durationMs)` from the same module. Both intervals must be positive and finite. The duration defaults to 30,000 ms. Call `receive` as above. Use `seek(tick)` to pause within the inclusive `first` and `last` ticks. Use `play(performance.now(), 0.5)` or speed `1`, then sample `view(performance.now())` on each animation frame. Gaps hold the preceding view. `pause()` holds the last sample. `live()` releases the clip and `view` returns `undefined`. Read `tick`, `active` and `playing` for display.

The single-room examples opt into an update every tick with one catch-up step. They disconnect a slow socket above 64 KiB of queued data so it cannot skip a roster reset. A custom host must reliably signal each match boundary.

Only pass immutable snapshots for one player. Never send a server trace to the browser. The live window and the frozen clip each retain at most `floor(durationMs / tickMs) + 1` snapshot references. Changes to room epoch, slot, roster or chat revision, a backwards tick or a missing tick clear history. Call `reset()` at every new connection, match or identity change, even when those fields stay the same.
