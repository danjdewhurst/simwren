import * as T from "three";

function compatible(scene: T.Object3D, clip: T.AnimationClip, finite: (data: Float32Array) => boolean) {
  if (!clip.tracks.length || !(clip.duration > 0) || !Number.isFinite(clip.duration)) return false;
  const paths = new Set<string>();
  for (const track of clip.tracks) {
    const { nodeName, propertyName } = T.PropertyBinding.parseTrackName(track.name);
    const node = scene.getObjectByName(nodeName);
    if (!node || paths.has(track.name)) return false;
    paths.add(track.name);
    const width =
      propertyName === "morphTargetInfluences" && node instanceof T.Mesh
        ? node.morphTargetInfluences?.length
        : propertyName === "quaternion"
          ? 4
          : propertyName === "position" || propertyName === "scale"
            ? 3
            : 0;
    const cubic =
      "createInterpolant" in track &&
      typeof track.createInterpolant === "function" &&
      "isInterpolantFactoryMethodGLTFCubicSpline" in track.createInterpolant;
    if (
      !width ||
      track.getValueSize() !== width * (cubic ? 3 : 1) ||
      !finite(track.values) ||
      !finite(track.times)
    )
      return false;
  }
  return true;
}

function aim(parent: T.Bone, child: T.Bone, target: T.Vector3) {
  const origin = parent.getWorldPosition(new T.Vector3());
  const from = child.getWorldPosition(new T.Vector3()).sub(origin);
  const to = target.clone().sub(origin);
  if (!from.lengthSq() || !to.lengthSq()) return;
  const turn = new T.Quaternion().setFromUnitVectors(from.normalize(), to.normalize());
  const basis = parent.parent?.getWorldQuaternion(new T.Quaternion()) ?? new T.Quaternion();
  parent.quaternion.premultiply(basis.clone().invert().multiply(turn).multiply(basis));
}

// Cloned placements share immutable clips. Morph tracks may share accessors too.
export function selectMotions(scene: T.Object3D, clips: T.AnimationClip[]) {
  const seen = new WeakSet<Float32Array>();
  function finite(data: Float32Array) {
    if (seen.has(data)) return true;
    if (!data.every(Number.isFinite)) return false;
    seen.add(data);
    return true;
  }
  const motions = ["idle", "walk", "run"].map(name =>
    clips.filter(c => typeof c.name === "string" && c.name.toLowerCase() === name),
  );
  if (motions.some(matches => matches.length !== 1 || !matches[0] || !compatible(scene, matches[0], finite)))
    return null;
  return motions.flat();
}

// Solve in model coordinates, independent of the placement's scale and rotation.
export function character(
  scene: T.Object3D,
  clips: T.AnimationClip[],
  mixer: T.AnimationMixer,
  ground: number,
  height: number,
  motions = selectMotions(scene, clips),
) {
  const bones: T.Bone[] = [];
  scene.traverse(n => {
    if (n instanceof T.Bone) bones.push(n);
  });
  const hips = scene.getObjectByName("Hips");
  if (!(hips instanceof T.Bone) || bones.length < 2 || bones.length > 128 || !motions) return;
  const actions = motions.map(c => mixer.clipAction(c).play());
  const shoulder = scene.getObjectByName("Shoulder"),
    elbow = scene.getObjectByName("Elbow"),
    hand = scene.getObjectByName("Hand");
  const limb =
    shoulder instanceof T.Bone &&
    elbow instanceof T.Bone &&
    hand instanceof T.Bone &&
    hand.parent === elbow &&
    elbow.parent === shoulder
      ? { shoulder, elbow, hand }
      : undefined;
  const joints = bones.map(bone => ({
    bone,
    position: bone.position.clone(),
    rotation: bone.quaternion.clone(),
    point: new T.Vector3(),
    previous: new T.Vector3(),
    length: 0,
  }));
  const links = joints.flatMap(child => {
    let ancestor = child.bone.parent;
    while (ancestor && !(ancestor instanceof T.Bone)) ancestor = ancestor.parent;
    const parent = joints.find(j => j.bone === ancestor);
    return parent ? [{ parent, child }] : [];
  });
  const snapshot = () =>
    joints.map(({ bone }) => ({ position: bone.position.clone(), rotation: bone.quaternion.clone() }));
  let fallen: ReturnType<typeof snapshot> | undefined;
  let elapsed = 0,
    lag = 0;
  function physics(seconds: number) {
    lag = Math.min(lag + seconds, 0.1);
    while (lag >= 1 / 60) {
      lag -= 1 / 60;
      for (const j of joints) {
        const velocity = j.point.clone().sub(j.previous).multiplyScalar(0.98);
        j.previous.copy(j.point);
        j.point.add(velocity);
        j.point.y -= (height * 4) / 3600;
      }
      for (let pass = 0; pass < 8; pass++) {
        for (const { parent, child } of links) {
          const d = child.point.clone().sub(parent.point);
          const distance = d.length();
          if (!distance) continue;
          d.multiplyScalar((0.5 * (distance - child.length)) / distance);
          parent.point.add(d);
          child.point.sub(d);
        }
        for (const j of joints) j.point.y = Math.max(ground, j.point.y);
      }
    }
    for (const j of joints) {
      const { bone } = j;
      if (bone.parent) bone.position.copy(bone.parent.worldToLocal(j.point.clone()));
      const link = links.find(l => l.parent === j);
      if (link) aim(bone, link.child.bone, link.child.point);
    }
  }
  return {
    canReach: !!limb,
    update(seconds: number, speed: number, reach: boolean, ragdoll: boolean) {
      // Restore procedural overrides even when Three skips unchanged property writes.
      for (const j of joints) {
        j.bone.position.copy(j.position);
        j.bone.quaternion.copy(j.rotation);
      }
      const s = T.MathUtils.clamp(speed, 0, 2);
      for (const [i, a] of actions.entries()) a.setEffectiveWeight(Math.max(0, 1 - Math.abs(s - i)));
      if (!ragdoll || !fallen) mixer.update(seconds);
      for (const j of joints) {
        j.position.copy(j.bone.position);
        j.rotation.copy(j.bone.quaternion);
      }
      const parent = scene.parent;
      scene.parent = null;
      try {
        if (ragdoll && fallen && elapsed === 0) blend();
        else if (limb && reach) {
          const { shoulder, elbow, hand } = limb;
          const target = shoulder
            .getWorldPosition(new T.Vector3())
            .add(new T.Vector3(0.17, 0.21, 0.08).multiplyScalar(height));
          for (let i = 0; i < 24; i++) {
            aim(elbow, hand, target);
            aim(shoulder, hand, target);
          }
        }
        if (ragdoll) {
          if (!fallen || elapsed > 0) {
            if (fallen) blend();
            for (const j of joints) {
              j.bone.getWorldPosition(j.point);
              j.previous.copy(j.point);
              j.previous.x -= (j.point.y - ground) * 0.018;
            }
            for (const { parent, child } of links) child.length = child.point.distanceTo(parent.point);
            elapsed = lag = 0;
          }
          physics(seconds);
          fallen = snapshot();
        } else if (fallen) {
          elapsed += seconds;
          if (elapsed >= 0.4) fallen = undefined;
          else blend();
        }
      } finally {
        scene.parent = parent;
      }
    },
  };
  function blend() {
    fallen?.forEach((pose, i) => {
      const bone = joints[i]?.bone;
      bone?.position.lerp(pose.position, 1 - elapsed / 0.4);
      bone?.quaternion.slerp(pose.rotation, 1 - elapsed / 0.4);
    });
  }
}
