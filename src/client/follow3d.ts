import type * as T from "three";

/**
 * Pass the Three.js namespace as the second argument, e.g. createFollowCamera(camera, THREE).
 * Control a scene-root perspective camera in a Y-up world. The camera starts
 * 5.8 units along the orbit at pitch 0.32, above and behind the target (+Z).
 */
export function createFollowCamera(camera: T.PerspectiveCamera, THREE: typeof T) {
  let yaw = 0;
  let pitch = 0.32;
  let requested = 5.8;
  let distance = requested;
  const focus = new THREE.Vector3();
  const back = new THREE.Vector3();
  const min = new THREE.Vector2();
  const max = new THREE.Vector2();
  const probe = new THREE.Raycaster();
  const hits: T.Intersection[] = [];

  function clearDistance(obstacles: T.Object3D[]) {
    if (!obstacles.length) return requested;
    for (const obstacle of obstacles) obstacle.updateWorldMatrix(true, true);
    camera.getViewBounds(camera.near, min, max);
    probe.ray.direction.copy(back);
    probe.far = requested + camera.near;
    // Sweep the centre, corners and edge midpoints of the near plane.
    // An obstacle can graze a corner without crossing the central sightline.
    for (let x = 0; x <= 2; x++) {
      for (let y = 0; y <= 2; y++) {
        probe.ray.origin
          .set(THREE.MathUtils.lerp(min.x, max.x, x / 2), THREE.MathUtils.lerp(min.y, max.y, y / 2), 0)
          .applyQuaternion(camera.quaternion)
          .add(focus);
        hits.length = 0;
        const hit = probe.intersectObjects(obstacles, true, hits)[0];
        if (hit) probe.far = hit.distance;
      }
    }
    return Math.max(0, probe.far - camera.near);
  }

  return {
    /** Radians from +Z toward +X. */
    get yaw() {
      return yaw;
    },
    /** Positive pitch raises the camera. Pitch stays within 0.06 to 1.3 radians. */
    orbit(yawDeltaRadians: number, pitchDeltaRadians: number) {
      yaw += yawDeltaRadians;
      pitch = THREE.MathUtils.clamp(pitch + pitchDeltaRadians, 0.06, 1.3);
    },
    /** Positive deltas zoom out. The requested radius stays within 2 to 10 world units. */
    zoom(deltaWorldUnits: number) {
      requested = THREE.MathUtils.clamp(requested + deltaWorldUnits, 2, 10);
    },
    /**
     * Aim 1.15 units above the feet. Supply solid raycast targets, excluding the
     * subject. Move inward immediately and ease back out over elapsed seconds.
     */
    update(feet: { x: number; y: number; z: number }, obstacles: T.Object3D[], seconds: number) {
      focus.set(feet.x, feet.y + 1.15, feet.z);
      camera.rotation.set(-pitch, yaw, 0, "YXZ");
      back.set(0, 0, 1).applyQuaternion(camera.quaternion);
      const limit = clearDistance(obstacles);
      distance = limit < distance ? limit : THREE.MathUtils.damp(distance, limit, 8, Math.max(0, seconds));
      camera.position.copy(focus).addScaledVector(back, distance);
    },
  };
}
