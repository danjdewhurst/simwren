import assert from "node:assert/strict";
import { createCameraDirector } from "simwren/camera3d";
import { createCharacter } from "simwren/character";
import { createFollowCamera } from "simwren/follow3d";
import { animateCharacter, loadModel } from "simwren/model3d";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

// Node lacks the progress event used by the browser loader.
if (!globalThis.ProgressEvent) Object.assign(globalThis, { ProgressEvent: Event });
const json = { asset: { version: "2.0" }, scenes: [{}] };
const model = await loadModel(
  new GLTFLoader(),
  `data:model/gltf+json,${encodeURIComponent(JSON.stringify(json))}`,
);
for (const name of ["idle", "walk", "run", "jump"]) {
  model.animations.push(new THREE.AnimationClip(name, 1, []));
}
animateCharacter(model, THREE).update("run", 0.04);
const camera = new THREE.PerspectiveCamera();
const follow = createFollowCamera(camera, THREE);
follow.update(createCharacter(0, 0, 0), [], 0.04);
assert(camera.position.z > 0);
createCameraDirector(camera, THREE).select({ mode: "follow" });
