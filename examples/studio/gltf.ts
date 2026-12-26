import * as T from "three";
import { type GLTF, GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { clone } from "three/addons/utils/SkeletonUtils.js";
import { loaderJSON, validateGLTF } from "../../src/gltf.ts";
import type { Asset } from "../../src/level3d.ts";
import { character, selectMotions } from "./pose.ts";

export function release(model: GLTF) {
  const textures = new Set<T.Texture>();
  for (const scene of model.scenes)
    scene.traverse(node => {
      if (!(node instanceof T.Mesh)) return;
      if (node instanceof T.SkinnedMesh) node.skeleton.dispose();
      node.geometry.dispose();
      for (const material of Array.isArray(node.material) ? node.material : [node.material]) {
        for (const value of Object.values(material)) if (value instanceof T.Texture) textures.add(value);
        material.dispose();
      }
    });
  for (const texture of textures) {
    texture.dispose();
    if (typeof ImageBitmap !== "undefined" && texture.image instanceof ImageBitmap) texture.image.close();
  }
}

export async function load(data: string) {
  validateGLTF(data);
  const manager = new T.LoadingManager();
  manager.setURLModifier(url => {
    // Only data URIs and object URLs created by GLTFLoader for embedded images.
    if (!url.startsWith("data:") && !url.startsWith("blob:")) throw new Error("Embed all glTF resources.");
    return url;
  });
  let failed = false;
  manager.onError = () => {
    failed = true;
  };
  const model = await new GLTFLoader(manager).parseAsync(loaderJSON(data), "");
  try {
    if (failed) throw new Error("Check the embedded glTF textures.");
    const scene = model.scene;
    // Three targets unnamed joints by UUID. Clones get new UUIDs but retain names.
    scene.traverse(node => {
      if (!node.name) node.name = node.uuid;
    });
    scene.updateMatrixWorld(true);
    const bounds = new T.Box3().setFromObject(scene, true);
    const size = bounds.getSize(new T.Vector3());
    const base = bounds.getCenter(new T.Vector3());
    base.y = bounds.min.y;
    if (![...size, ...base].every(Number.isFinite) || !Math.max(size.x, size.z))
      throw new Error("Expected a glTF mesh with a nonzero footprint.");
    return { model, size, base, motions: selectMotions(scene, model.animations) };
  } catch (error) {
    release(model);
    throw error;
  }
}

/** Measure the current pose only when a pointer needs it. The measurement moves every vertex on the main thread. */
function raycastPose(this: T.SkinnedMesh, ...args: Parameters<T.SkinnedMesh["raycast"]>) {
  this.computeBoundingSphere();
  T.SkinnedMesh.prototype.raycast.apply(this, args);
}

// Placements share geometry, materials and textures. Each clone owns its skeleton and mixer.
const resources = new Map<string, { users: number; ready: ReturnType<typeof load> }>();
export function createModel(asset: Asset) {
  const data = asset.gltf;
  if (!data) throw new Error("Expected an embedded glTF model.");
  const shared = resources.get(data) ?? { users: 0, ready: load(data) };
  shared.users++;
  resources.set(data, shared);
  const group = new T.Group();
  let disposed = false;
  let rig: ReturnType<typeof character>;
  let mixer: T.AnimationMixer | undefined;
  const ready = shared.ready
    .then(({ model, size, base, motions }) => {
      if (disposed) return;
      const scene = clone(model.scene);
      const clip = model.animations[0];
      scene.traverse(node => {
        // Without a clip the pose stays the same, and Three.js keeps its first measurement.
        if (!clip || !(node instanceof T.SkinnedMesh)) return;
        // Bounds from an earlier pose would hide a visible model, so always draw it.
        node.frustumCulled = false;
        node.raycast = raycastPose;
      });
      const offset = new T.Group();
      offset.position.copy(base).negate();
      offset.add(scene);
      group.scale.set(asset.width / (size.x || 1), asset.height / (size.y || 1), asset.depth / (size.z || 1));
      group.add(offset);
      // A pointer can measure the model before the first frame brings the matrices up to date.
      group.updateMatrixWorld(true);
      if (clip) {
        mixer = new T.AnimationMixer(scene);
        rig = character(scene, model.animations, mixer, base.y, size.y, motions);
        if (!rig) mixer.clipAction(clip).play();
      }
    })
    .catch(() => {
      if (disposed) return;
      // A malformed export can pass structural checks but fail the browser's image or mesh decoder.
      const fallback = new T.Mesh(
        new T.BoxGeometry(asset.width, asset.height, asset.depth),
        new T.MeshBasicMaterial({ wireframe: true, color: 0xff6600 }),
      );
      fallback.position.y = asset.height / 2;
      group.add(fallback);
      console.warn("Cannot render glTF asset", asset.id);
    });
  return {
    group,
    ready,
    get rig() {
      return rig;
    },
    update(seconds: number, speed = 0, reach = false, ragdoll = false) {
      if (!mixer) return;
      if (rig) rig.update(seconds, speed, reach, ragdoll);
      else mixer.update(seconds);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      mixer?.stopAllAction();
      rig = undefined;
      mixer = undefined;
      group.traverse(node => {
        if (node instanceof T.SkinnedMesh) node.skeleton.dispose();
        if (node instanceof T.Mesh && node.parent === group) {
          node.geometry.dispose();
          node.material.dispose();
        }
      });
      group.clear();
      shared.users--;
      // A viewport refresh replaces its instances in the same turn. Share pending loads too.
      const retire = (loaded?: Awaited<typeof shared.ready>) => {
        if (shared.users || resources.get(data) !== shared) return;
        resources.delete(data);
        if (loaded) release(loaded.model);
      };
      if (!shared.users) void shared.ready.then(retire, () => retire());
    },
  };
}
