import assert from "node:assert/strict";
import test from "node:test";
import * as T from "three";
import { createFollowCamera } from "../src/client/follow3d.ts";

function close(actual: number, expected: number) {
  assert.ok(Math.abs(actual - expected) < 1e-6, `${actual} should be near ${expected}`);
}

const feet = { x: 1, y: 2, z: 3 };
const focus = new T.Vector3(1, 3.15, 3);

test("orbit follows the feet and keeps the focus centred at both pitch limits", () => {
  const camera = new T.PerspectiveCamera();
  const follow = createFollowCamera(camera, T);
  follow.update({ x: 0, y: 0, z: 0 }, [], 0);
  close(camera.position.z, 5.8 * Math.cos(0.32));
  close(camera.position.y, 1.15 + 5.8 * Math.sin(0.32));
  follow.orbit(Math.PI / 2, 20);
  close(follow.yaw, Math.PI / 2);
  follow.update(feet, [], 0);
  close(camera.position.x, 1 + 5.8 * Math.cos(1.3));
  close(camera.position.z, 3);
  close(
    camera.getWorldDirection(new T.Vector3()).distanceTo(focus.clone().sub(camera.position).normalize()),
    0,
  );
  follow.orbit(0, -20);
  follow.update(feet, [], 0);
  close(camera.position.y, focus.y + 5.8 * Math.sin(0.06));
});

test("zoom limits the requested distance and permits closer obstacles", () => {
  const camera = new T.PerspectiveCamera();
  const follow = createFollowCamera(camera, T);
  follow.zoom(50);
  follow.update(feet, [], 5);
  close(camera.position.distanceTo(focus), 10);
  follow.zoom(-50);
  follow.update(feet, [], 0);
  close(camera.position.distanceTo(focus), 2);
  const wall = new T.Mesh(new T.BoxGeometry(10, 10, 1));
  wall.position.copy(focus);
  wall.position.z += 1.5;
  follow.update(feet, [wall], 0);
  const halfHeight = camera.near * Math.tan((camera.fov * Math.PI) / 360);
  const firstHit = (1 - halfHeight * Math.sin(0.32)) / Math.cos(0.32);
  close(camera.position.distanceTo(focus), firstHit - camera.near);
});

test("a wall beside the sightline retracts the camera immediately and releases it gradually", () => {
  const camera = new T.PerspectiveCamera(90, 2, 0.1);
  const follow = createFollowCamera(camera, T);
  const group = new T.Group();
  group.add(new T.Mesh(new T.BoxGeometry(0.2, 10, 1)));
  group.position.copy(focus).add(new T.Vector3(0.22, 0, 3));
  follow.update(feet, [group], 0);
  const blocked = camera.position.distanceTo(focus);
  assert.ok(blocked > 2 && blocked < 3);
  group.position.z += 10;
  follow.update(feet, [group], 1 / 60);
  const released = camera.position.distanceTo(focus);
  assert.ok(released > blocked && released < 5.8);
  follow.update(feet, [group], 5);
  close(camera.position.distanceTo(focus), 5.8);
});

test("the camera stays inside a crown that encloses the jump apex", async () => {
  const { forest } = await import("../examples/wildwood/scene.ts");
  const obstacles = forest(new T.Scene());
  const camera = new T.PerspectiveCamera(58, 1100 / 800, 0.08, 110);
  const follow = createFollowCamera(camera, T);
  follow.orbit(-Math.PI / 2, 0);
  follow.update({ x: 4, y: 1.6, z: 5 }, obstacles, 0.04);
  assert(camera.position.x > 3);
});
