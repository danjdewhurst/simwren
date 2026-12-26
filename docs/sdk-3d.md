# 3D movement and cameras

[Reference](reference.md) · [Install the SDK](reference.md#use-the-sdk) · [Examples by task](examples.md)

[Optional 3D modules](#optional-3d-modules) · [Character movement](#character-movement) · [Terrain and scene entry](#terrain-and-scene-entry) · [Blocks, platforms and triggers](#blocks-platforms-and-triggers) · [Directional sound](#directional-sound) · [Models and cameras](#models-and-cameras) · [Local camera direction](#local-camera-direction)

## Optional 3D modules

[Install Simwren 0.2.0 or a local archive](reference.md#use-the-sdk) to use these entry points. The controller has no graphics dependencies. For the Three.js display modules, install the versions used by [Wildwood](https://github.com/danjdewhurst/simwren/blob/main/examples/wildwood/scene.ts) with `npm install three@0.187.0` and, for TypeScript, `npm install -D @types/three@0.187.0`. Supply your own Three.js instance and loader. Bundle the browser modules or serve them with an import map.

## Character movement

<!-- guide: sdk -->
```ts
import { createCharacter, stepCharacter } from "simwren/character";

const ramp = { x: 0, z: 0, width: 4, depth: 4, top: 0.5, rise: 1 };
const player = createCharacter(0, 0, 2);
const next = stepCharacter(player, { x: 0, z: -1, sprint: false, jump: false }, [ramp]);
```

Call `stepCharacter` once per 40 ms tick with a validated world-space direction. It caps the magnitude at one, walks at 4 m/s and sprints at 7 m/s. A fresh jump press on the ground lifts the feet 1.6 m. Keep the returned JSON state, including `vy` in m/s, `grounded` and `jumpHeld`. Spawn on the ground. The first step checks support. Without terrain the character falls indefinitely, so the game owns recovery.

Use finite values in metres with Y up. Each `Surface` extends down from its top. Give its X/Z centre, positive width and depth, and centre height `top`. Optional `rise` defaults to zero. Positive values raise the negative Z edge. Keep its magnitude at most half the depth. The 0.64 m square footprint follows steps up or down by at most 0.32 m. Allow at least 0.28 m per tread. The controller resolves X then Z to slide along walls. It does not simulate ceilings, moving platforms or contact between characters.

## Terrain and scene entry

<!-- guide: sdk -->
```ts
import { defineWorld, enterWorld, heightAt, travel } from "simwren/world3d";

const world = defineWorld({
  id: "grove",
  origin: { x: -1, z: -1 },
  heights: [[0, 0, 0], [0, 0.25, 0.25], [0, 0.25, 0.25]],
  maxSlope: 0.5,
  placements: [{ kind: "tree", x: 0.5, z: 0.5, width: 0.4, depth: 0.4, top: 3 }],
  spawns: [{ x: -0.5, z: -0.5 }],
});
const ground = heightAt(world, 0, 0); // 0.25 m
const next = enterWorld(world).map(point => travel(world, point, 0.1, 0));
```

`defineWorld` validates and freezes a detached copy. Use finite metres with Y up. The rectangular grid needs at least two rows and two columns. Start at `origin` and advance one metre along +X per column and +Z per row. Split each cell from its (1, 0) corner to (0, 1). `heightAt` samples the terrain triangle, including outer vertices, and throws `RangeError` outside the grid. `maxSlope` limits the magnitude of the triangle’s gradient in metres of rise per horizontal metre. A gradient equal to the limit is walkable.

Each placement has a nonblank `kind` and a `Box` with centre `x`, `z`, positive full `width` and `depth`, and an absolute `top` above the terrain at its centre. Supply at least one walkable spawn clear of placements. Invalid worlds throw `TypeError` or `RangeError`. Keep the world outside snapshots. On a transition, call `enterWorld(destination)` for fresh foot points in spawn order and reset the game’s other level state in the same tick.

`travel(world, point, dx, dz, extra = [])` returns a new point. Supply displacements per tick and optional temporary boxes. Each substep resolves X then Z to allow a slide along an obstacle. The square footprint has half-width `radius` (0.32 m). `overlaps(x, z, box)` checks horizontal overlap only. The highest box under the footprint can support a player above a steep slope. Steps onto boxes allow up to 0.32 m of ascent. Drops settle immediately. If you remove or lower a box, a player can land on a slope above the limit. From there `travel` allows moves along or down the slope, but not up. If a box closes over a player and its top is out of reach, the player stays on the support below and cannot move until the box is gone. A call that requires more than 4096 substeps of 0.32 m throws `RangeError`.

## Blocks, platforms and triggers

Use `simwren/dynamics3d` before horizontal travel. The [Echo Valley rules](https://github.com/danjdewhurst/simwren/blob/main/examples/echo-valley/game.ts) show how to update the boxes each tick.

- `shuttle(from, to, tick, travelTicks, pauseTicks)` returns one coordinate. It pauses at each end and travels linearly in both directions. Use nonnegative whole ticks, at least one per trip, and a safe integer period. Invalid times throw `RangeError`.
- `carry(point, oldPlatform, newTop)` returns a fresh point. A rider whose feet overlap the platform at exactly its old height moves to the new height.
- `pushOnTrack(block, axis, target, actors)` returns the next centre coordinate on an unobstructed one-way X or Z track. Pass `"x"` or `"z"` and each actor’s `{ point, dx, dz }`. For a Z track, resolve lateral X movement against obstacles first. The strongest push toward the target wins. An actor in front limits travel.
- `triggered(point, centre, radius)` includes the boundary of a sphere. For a pressure plate, test the block centre and omit the gate from the extra boxes when the plate activates.

## Directional sound

`spatialMix(listener, yaw, source, halfDistance = 6)` from `simwren/spatial3d` takes two finite 3D points and the camera yaw in radians. At zero yaw the listener faces −Z. Positive yaw turns toward −X. The result has `pan` from −1 (left) to +1 (right) and linear `gain` from 1 at the listener to 0.5 at `halfDistance`. A nonpositive or nonfinite half-distance throws `RangeError`. A source directly above or below the listener stays centred.

The helper needs no graphics or audio library. The [browser example](https://github.com/danjdewhurst/simwren/blob/main/examples/echo-valley/sound.ts) applies the values to Web Audio stereo panners and gain nodes after a user gesture. Keep audio playback and camera rotation out of the simulation.

## Models and cameras

<!-- guide: fragment -->
```ts
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { animateCharacter, loadModel } from "simwren/model3d";
import { createFollowCamera } from "simwren/follow3d";

const model = await loadModel(new GLTFLoader(), "/fox.glb");
const animator = animateCharacter(model, THREE);
const camera = new THREE.PerspectiveCamera(55, 16 / 9, 0.1, 100);
const follow = createFollowCamera(camera, THREE);
```

Serve the model and any external glTF buffers or textures. Configure decoders on the loader as needed. A load failure preserves the loader error as `cause`. Each independently animated scene needs its own skeleton and animator. Supply clips named idle, walk, run and jump (case insensitive). A missing clip throws. Call `animator.update(motion, seconds)` each frame with a finite non-negative delta. Transitions blend over 0.16 seconds. Jump plays once and holds its last pose.

Use a scene-root perspective camera. Call `follow.orbit(yawDelta, pitchDelta)` in radians and `follow.zoom(delta)` in world units. Positive yaw turns from +Z toward +X. Pitch stays between 0.06 and 1.3 radians. Positive zoom moves out. [`bindLook`](sdk-ui.md#camera-look) supplies both from pointers, keys and a gamepad. The requested distance starts at 5.8 and stays between 2 and 10. Each frame, call `follow.update(feet, obstacles, seconds)` with the player position and solid raycast targets, excluding the player. The camera aims 1.15 units above the feet. Nine rays sample the near plane. Thin obstacles can fit between rays. The camera retracts immediately, even inside the minimum zoom, and eases back after the obstruction clears.

## Local camera direction

Use one director per scene-root perspective camera. It starts in follow mode. Supply Three.js as above. The module has no runtime import of Three.js.

<!-- guide: fragment -->
```ts
import { createCameraDirector } from "simwren/camera3d";

const director = createCameraDirector(camera, THREE);
director.follow.orbit(0, 0.18);
director.select({ mode: "orbit", center: { x: 0, y: 1, z: 0 },
  radius: 8, pitch: 0.4, yaw: 0, radiansPerSecond: 0.3, fov: 58 });
const wide = { position: { x: 0, y: 6, z: 10 }, yaw: 0, pitch: 0.55, fov: 62 };
director.play([
  { ...wide, seconds: 0 },
  { ...wide, seconds: 2, pitch: 0.4, fov: 42, transition: "smooth" },
  { ...wide, seconds: 3, transition: "cut" },
  { ...wide, seconds: 4 },
]);
```

Call `director.update(feet, obstacles, elapsedSeconds)` once per frame with a nonnegative delta. Only follow uses the feet and obstacles. Select `{ mode: "fixed", pose: wide }` for a static view or `{ mode: "follow" }` to resume the original lens and follow controls. Orbit uses a positive radius in world units around a fixed center.

Use world coordinates, YXZ angles in radians and vertical FOV in degrees strictly between 0 and 180. Positive pitch looks down. Roll defaults to zero. Use finite numbers and at least two keys with strictly increasing times from zero. Invalid bounds throw `RangeError` before playback changes. Each destination key specifies linear interpolation by default, smoothstep or a cut at its timestamp. Orientation follows the shortest quaternion arc. Repeat a pose at a later time to hold it.

Playback pauses the base rig. The final timestamp or `director.stop()` restores its pose and lens. A replacement sequence keeps the original return pose. Selecting another rig interrupts playback. Gate local commands and camera controls while `director.playing` is true. Clear held inputs at both boundaries. [Wildwood](https://github.com/danjdewhurst/simwren/blob/main/examples/wildwood/client.ts) demonstrates skip, Escape and disconnect cleanup. No camera data enters a replay.
