import type * as T from "three";
import { createFollowCamera } from "./follow3d.ts";

type Point = { x: number; y: number; z: number };
export type CameraPose = {
  position: Point;
  /** YXZ Euler angles in radians. Positive pitch looks down. */
  yaw: number;
  pitch: number;
  roll?: number;
  /** Vertical degrees, strictly between 0 and 180. */
  fov: number;
};
export type CameraKey = CameraPose & {
  seconds: number;
  /** Transition into this key. A cut holds the previous pose until this time. */
  transition?: "linear" | "smooth" | "cut";
};
export type CameraRig =
  | { mode: "follow" }
  | { mode: "fixed"; pose: CameraPose }
  | {
      mode: "orbit";
      center: Point;
      radius: number;
      pitch: number;
      yaw: number;
      radiansPerSecond: number;
      fov: number;
    };

function finite(...values: number[]) {
  if (!values.every(Number.isFinite)) throw new RangeError("Use finite camera coordinates, angles and times");
}

/** Drive one scene-root Three.js camera. Use playing to gate local input. */
export function createCameraDirector(camera: T.PerspectiveCamera, THREE: typeof T) {
  const follow = createFollowCamera(camera, THREE);
  function pose(p: CameraPose) {
    const { x, y, z } = p.position;
    finite(x, y, z, p.pitch, p.yaw, p.roll ?? 0, p.fov);
    if (p.fov <= 0 || p.fov >= 180) throw new RangeError("Set camera FOV between 0 and 180 degrees");
    return {
      position: new THREE.Vector3(x, y, z),
      quaternion: new THREE.Quaternion().setFromEuler(new THREE.Euler(-p.pitch, p.yaw, p.roll ?? 0, "YXZ")),
      fov: p.fov,
    };
  }
  type Shot = ReturnType<typeof pose>;
  function apply(a: Shot, b = a, t = 0) {
    camera.position.lerpVectors(a.position, b.position, t);
    camera.quaternion.slerpQuaternions(a.quaternion, b.quaternion, t);
    const fov = THREE.MathUtils.lerp(a.fov, b.fov, t);
    if (camera.fov !== fov) {
      camera.fov = fov;
      camera.updateProjectionMatrix();
    }
  }
  const initialFov = camera.fov;
  let base = (feet: Point, obstacles: T.Object3D[], dt: number) => follow.update(feet, obstacles, dt);
  let restore: Shot | undefined;
  let advance: ((dt: number) => void) | undefined;
  function stop() {
    if (restore) apply(restore);
    restore = undefined;
    advance = undefined;
  }
  function select(rig: CameraRig) {
    if (rig.mode === "follow") {
      stop();
      camera.fov = initialFov;
      camera.updateProjectionMatrix();
      base = (feet, obstacles, dt) => follow.update(feet, obstacles, dt);
    } else if (rig.mode === "fixed") {
      const shot = pose(rig.pose);
      stop();
      base = () => apply(shot);
      apply(shot);
    } else {
      const { radius, radiansPerSecond, pitch } = rig;
      finite(radius, radiansPerSecond);
      if (radius <= 0) throw new RangeError("Set a positive camera orbit radius");
      const shot = pose({ ...rig, position: rig.center });
      const center = shot.position.clone();
      let yaw = rig.yaw;
      stop();
      const update = (dt: number) => {
        yaw += dt * radiansPerSecond;
        shot.quaternion.setFromEuler(new THREE.Euler(-pitch, yaw, 0, "YXZ"));
        shot.position.set(0, 0, radius).applyQuaternion(shot.quaternion).add(center);
        apply(shot);
      };
      base = (_feet, _obstacles, dt) => update(dt);
      update(0);
    }
  }
  function play(keys: readonly CameraKey[]) {
    if (keys.length < 2 || keys[0]?.seconds !== 0)
      throw new RangeError("Start with a camera key at zero and add at least one later key");
    let previous = -1;
    const shots = Array.from(keys, key => {
      if (!key) throw new RangeError("Supply every camera key");
      finite(key.seconds);
      if (key.seconds <= previous)
        throw new RangeError("Place camera keys in strictly increasing time order");
      previous = key.seconds;
      return { ...pose(key), seconds: key.seconds, transition: key.transition };
    });
    let time = 0;
    let index = 1;
    restore ??= { position: camera.position.clone(), quaternion: camera.quaternion.clone(), fov: camera.fov };
    advance = dt => {
      time += dt;
      while (index < shots.length && time >= (shots[index]?.seconds ?? Infinity)) index++;
      const a = shots[index - 1],
        b = shots[index];
      if (!a || !b) return stop();
      const t = (time - a.seconds) / (b.seconds - a.seconds);
      apply(a, b, b.transition === "cut" ? 0 : b.transition === "smooth" ? t * t * (3 - 2 * t) : t);
    };
    advance(0);
  }
  return {
    follow,
    select,
    play,
    stop,
    get playing() {
      return !!advance;
    },
    update(feet: Point, obstacles: T.Object3D[], seconds: number) {
      finite(seconds);
      if (seconds < 0) throw new RangeError("Use non-negative elapsed seconds");
      if (advance) advance(seconds);
      else base(feet, obstacles, seconds);
    },
  };
}
