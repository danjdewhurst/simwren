import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import * as T from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { animateCharacter, loadModel } from "../src/client/model3d.ts";

// Node has fetch but lacks the progress event that Three.js emits for streamed responses.
if (!globalThis.ProgressEvent) Object.assign(globalThis, { ProgressEvent: Event });

test("loadModel reads glTF JSON and preserves the loader error for invalid data", async () => {
  const loader = new GLTFLoader();
  const json = { asset: { version: "2.0" }, scenes: [{ name: "Camp" }] };
  const model = await loadModel(loader, `data:model/gltf+json,${encodeURIComponent(JSON.stringify(json))}`);
  assert.equal(model.scene.name, "Camp");
  await assert.rejects(
    loadModel(loader, "data:model/gltf+json,invalid"),
    error =>
      error instanceof Error &&
      error.message.includes("Cannot load model") &&
      !error.message.includes("data:") &&
      error.cause instanceof SyntaxError,
  );
  assert.throws(() => animateCharacter(model, T), /Missing character clip "idle"/);
});

test("the Wildwood GLB animates real skinned vertices in each motion", async () => {
  const bytes = await readFile(new URL("../examples/wildwood/fox.glb", import.meta.url));
  const model = await loadModel(
    new GLTFLoader(),
    `data:model/gltf-binary;base64,${bytes.toString("base64")}`,
  );
  const mesh = model.scene.getObjectByName("Fox");
  assert.ok(mesh instanceof T.SkinnedMesh);
  const animator = animateCharacter(model, T);
  const pose = () => {
    model.scene.updateMatrixWorld(true);
    return new T.Box3().setFromObject(mesh, true);
  };
  for (const motion of ["idle", "walk", "run", "jump"] as const) {
    animator.update(motion, 0.2);
    const before = pose();
    animator.update(motion, 0.1);
    assert.ok(!before.equals(pose()), motion);
  }
});

test("rapid crossfades preserve the current pose, converge and replay a one-shot jump", () => {
  const scene = new T.Group();
  const bone = new T.Bone();
  bone.name = "Hand";
  scene.add(bone);
  const animations = ["idle", "walk", "run", "jump"].map(
    (name, index) =>
      new T.AnimationClip(name, 1, [
        new T.NumberKeyframeTrack("Hand.position[x]", [0, 1], [index + 1, name === "jump" ? 5 : index + 1]),
      ]),
  );
  const animator = animateCharacter({ scene, animations }, T);
  animator.update("idle", 0);
  assert.equal(bone.position.x, 1);
  animator.update("walk", 0.08);
  assert.equal(bone.position.x, 1.5);
  animator.update("run", 0);
  assert.equal(bone.position.x, 1.5);
  animator.update("run", 0.08);
  assert.equal(bone.position.x, 2.25);
  animator.update("idle", 0.16);
  assert.equal(bone.position.x, 1);
  animator.update("jump", 1.5);
  assert.equal(bone.position.x, 5);
  animator.update("run", 0.08);
  assert.equal(bone.position.x, 4);
  animator.update("jump", 0);
  assert.equal(bone.position.x, 4);
  animator.update("run", 0.16);
  animator.update("jump", 0.25);
  assert.equal(bone.position.x, 4.25);
  animator.update("jump", 1.5);
  animator.update("run", 0.04);
  animator.update("jump", 0.04);
  animator.update("run", 0.04);
  animator.update("jump", 0.16);
  assert.equal(bone.position.x, 4.16);
  assert.throws(() => animator.update("idle", -1), RangeError);
});
