import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import * as T from "three";
import { createModel, load, release } from "../examples/studio/gltf.ts";
import { character, selectMotions } from "../examples/studio/pose.ts";

if (!globalThis.ProgressEvent) Object.assign(globalThis, { ProgressEvent: Event });
const asset = {
  id: "robot",
  width: 2.69,
  height: 3,
  depth: 0.9,
  color: "#ffffff",
  vertices: [],
  gltf: readFileSync("test/fixtures/robot.gltf").toString("base64"),
};

test("Studio blends the skin and face, solves a hand target and recovers independently", async () => {
  const a = createModel(asset),
    b = createModel(asset);
  try {
    await Promise.all([a.ready, b.ready]);
    assert(a.rig?.canReach);
    const mesh = a.group.getObjectByName("Robot");
    assert(mesh instanceof T.SkinnedMesh);
    const bone = (name: string) => {
      const node = a.group.getObjectByName(name);
      assert(node instanceof T.Bone);
      return node;
    };
    const hips = bone("Hips"),
      leg = bone("Left");
    for (const speed of [0, 0.5, 1, 1.5, 2]) {
      a.update(speed === 0 ? 0.5 : 0, speed);
      assert(Math.abs(leg.rotation.z + 0.03 + 0.43 * speed) < 0.001);
      assert.equal(mesh.morphTargetInfluences?.[0], speed / 2);
    }
    a.update(0, 2, true);
    const target = bone("Shoulder")
      .getWorldPosition(new T.Vector3())
      .add(new T.Vector3(0.17, 0.21, 0.08).multiplyScalar(2.96).multiply(a.group.scale));
    assert(bone("Hand").getWorldPosition(new T.Vector3()).distanceTo(target) < 0.01);
    const y = hips.position.y;
    for (let i = 0; i < 90; i++) a.update(1 / 60, 2, true, true);
    assert(hips.position.y < y * 0.4);
    const legs = [leg, bone("Right")];
    const angles = legs.map(l => l.quaternion.toArray());
    for (let i = 0; i < 15; i++) a.update(1 / 60, 2, true, true);
    assert.deepEqual(
      legs.map(l => l.quaternion.toArray()),
      angles,
    );
    assert.equal(b.group.getObjectByName("Hips")?.position.y, y);
    a.update(0.2);
    assert(hips.position.y > y * 0.4 && hips.position.y < y);
    a.update(0.2);
    assert.equal(hips.position.y, y);
    assert.equal(Math.abs(bone("Elbow").rotation.z), 0);
  } finally {
    a.dispose();
    b.dispose();
  }
});
test("an animated model measures its pose for a pointer, not for each frame", async t => {
  const model = createModel(asset);
  t.after(() => model.dispose());
  await model.ready;
  const mesh = model.group.getObjectByName("Robot");
  assert(mesh instanceof T.SkinnedMesh);
  const measure = t.mock.method(T.SkinnedMesh.prototype, "computeBoundingSphere");
  const hits = (y: number) => {
    // The renderer does this on each frame.
    model.group.updateMatrixWorld(true);
    const ray = new T.Raycaster(new T.Vector3(0, y, 20), new T.Vector3(0, 0, -1));
    return ray.intersectObject(model.group).length > 0;
  };
  assert(hits(1.5));
  assert(!hits(51.5));
  measure.mock.resetCalls();
  model.update(1 / 60);
  assert.equal(measure.mock.callCount(), 0);
  // A pose can leave the bounds that an earlier pointer measured.
  const hips = model.group.getObjectByName("Hips");
  assert(hips);
  hips.position.y += 50 / model.group.scale.y;
  assert(hits(51.5));
  assert(!hits(1.5));
  assert.equal(mesh.frustumCulled, false);
});
test("a rigged model without a clip measures its pose once", async t => {
  const data = JSON.parse(Buffer.from(asset.gltf, "base64").toString());
  delete data.animations;
  // Many tools export the rig below a scaled node.
  const [scene] = data.scenes;
  scene.nodes = [data.nodes.push({ scale: [0.01, 0.01, 0.01], children: scene.nodes }) - 1];
  const model = createModel({ ...asset, gltf: Buffer.from(JSON.stringify(data)).toString("base64") });
  t.after(() => model.dispose());
  await model.ready;
  const measure = t.mock.method(T.SkinnedMesh.prototype, "computeBoundingSphere");
  const hits = (x: number) => {
    const ray = new T.Raycaster(new T.Vector3(x, 1.5, 20), new T.Vector3(0, 0, -1));
    return ray.intersectObject(model.group).length > 0;
  };
  // A pointer can look for the model before its first frame.
  model.group.position.x = 12;
  hits(12);
  model.group.updateMatrixWorld(true);
  assert(hits(12));
  assert(!hits(0));
  model.update(1 / 60);
  assert(hits(12));
  assert(measure.mock.callCount() <= 1, `Measured ${measure.mock.callCount()} times`);
});
test("Studio skips missing bones and incompatible tracks", async () => {
  const { model } = await load(asset.gltf);
  try {
    const { scene, animations } = model;
    const build = () => character(scene, animations, new T.AnimationMixer(scene), 0, 3);
    const hand = scene.getObjectByName("Hand"),
      hips = scene.getObjectByName("Hips"),
      run = animations[2];
    assert(hand && hips && run);
    hand.name = "Other";
    assert.equal(build()?.canReach, false);
    hips.name = "OtherRoot";
    assert.equal(build(), undefined);
    hips.name = "Hips";
    run.tracks = [new T.NumberKeyframeTrack("Robot.morphTargetInfluences", [0, 1], [1, 1, 1, 1])];
    assert.equal(build(), undefined);
    run.tracks = [new T.NumberKeyframeTrack("Absent.position", [0, 1], [1, 1])];
    assert.equal(build(), undefined);
    animations.pop();
    assert.equal(build(), undefined);
  } finally {
    release(model);
  }
});

test("a non-string secondary clip name falls back to the first clip", async () => {
  const data = JSON.parse(Buffer.from(asset.gltf, "base64").toString());
  data.animations[2].name = 12;
  const copy = createModel({ ...asset, gltf: Buffer.from(JSON.stringify(data)).toString("base64") });
  try {
    await copy.ready;
    assert.equal(copy.rig, undefined);
    copy.update(0.5);
    assert(Math.abs((copy.group.getObjectByName("Left")?.rotation.z ?? 0) + 0.03) < 0.001);
  } finally {
    copy.dispose();
  }
});
test("shared motion data is scanned once and helper nodes preserve joint spacing", async t => {
  const { model } = await load(asset.gltf);
  t.after(() => release(model));
  const { scene, animations } = model;
  const first = animations[0]?.tracks[0],
    second = animations[1]?.tracks[0];
  assert(first && second);
  second.times = first.times;
  const scan = t.mock.method(first.times, "every");
  const motions = selectMotions(scene, animations);
  assert(motions);
  assert.equal(scan.mock.callCount(), 1);
  const left = scene.getObjectByName("Left");
  assert(left?.parent);
  const helper = new T.Group();
  left.parent.add(helper);
  helper.add(left);
  const rig = character(scene, animations, new T.AnimationMixer(scene), 0, 3, motions);
  assert(rig);
  const length = left.position.length();
  for (let i = 0; i < 60; i++) rig.update(1 / 60, 0, false, true);
  assert(Math.abs(left.position.length() - length) < 0.05);
});
