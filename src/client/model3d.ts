import type * as T from "three";
import type { GLTF, GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

/** Load JSON glTF or binary GLB with the caller's configured Three.js loader. */
export async function loadModel(loader: GLTFLoader, url: string): Promise<GLTF> {
  try {
    return await loader.loadAsync(url);
  } catch (cause) {
    throw new Error("Cannot load model. Check the URL, glTF data and referenced assets.", { cause });
  }
}

type Motion = "idle" | "walk" | "run" | "jump";

/** Use one animator per independent scene. Clip names are case-insensitive. */
export function animateCharacter(model: Pick<GLTF, "scene" | "animations">, THREE: typeof T) {
  const mixer = new THREE.AnimationMixer(model.scene);
  function actionFor(name: Motion) {
    const clip = model.animations.find(candidate => candidate.name.toLowerCase() === name);
    if (!clip)
      throw new Error(`Missing character clip "${name}". Supply idle, walk, run and jump animations.`);
    return mixer.clipAction(clip).setEffectiveWeight(0);
  }
  const actions = {
    idle: actionFor("idle"),
    walk: actionFor("walk"),
    run: actionFor("run"),
    jump: actionFor("jump").setLoop(THREE.LoopOnce, 1),
  };
  actions.jump.clampWhenFinished = true;
  const all = new Set(Object.values(actions));
  let target: T.AnimationAction | undefined;
  let remaining = 0;

  return {
    /** Advance by elapsed seconds. Jump plays once and holds its last pose until the next motion. */
    update(motion: Motion, seconds: number) {
      if (!Number.isFinite(seconds) || seconds < 0)
        throw new RangeError("Use finite, non-negative elapsed seconds.");
      if (motion === "jump" && target !== actions.jump && actions.jump.weight > 0) {
        // Let outgoing poses fade independently even on repeated interruptions.
        actions.jump = mixer
          .clipAction(actions.jump.getClip().clone())
          .setLoop(THREE.LoopOnce, 1)
          .setEffectiveWeight(0);
        actions.jump.clampWhenFinished = true;
        all.add(actions.jump);
      }
      const next = actions[motion];
      if (target !== next) {
        remaining = target ? 0.16 : 0;
        target = next;
        if (next.weight === 0) next.reset();
        next.play();
      }

      // Interpolate from the current mixture so an interrupted fade keeps its pose and total weight.
      const fraction = seconds >= remaining ? 1 : seconds / remaining;
      for (const action of all) {
        const goal = action === next ? 1 : 0;
        if (action.weight === goal) continue;
        action.setEffectiveWeight(THREE.MathUtils.lerp(action.weight, goal, fraction));
        if (action !== next && action.weight < 1e-6) {
          action.setEffectiveWeight(0).stop();
          if (action.loop === THREE.LoopOnce && action !== actions.jump) {
            all.delete(action);
            mixer.uncacheClip(action.getClip());
          }
        }
      }
      remaining = Math.max(0, remaining - seconds);
      mixer.update(seconds);
    },
  };
}
