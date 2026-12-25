import * as T from "three";
import { createFollowCamera } from "../../src/client/follow3d.ts";
import { observeCanvas } from "../../src/client/ui.ts";
import { type Boat, buoys, draught, harbour, litBuoy, type State, swell } from "./game.ts";
import { createTown } from "./town.ts";

const teams = [0xff7a52, 0x3fb2f2];
const horizon = 0xffdcae;
const lambert = (color: number) => new T.MeshLambertMaterial({ color, flatShading: true });
const cylinder = new T.CylinderGeometry(1, 1, 1, 10);
const cube = new T.BoxGeometry();
const ball = new T.IcosahedronGeometry(1, 1);

function piece(
  parent: T.Object3D,
  shape: T.BufferGeometry,
  material: T.Material,
  [x, y, z]: readonly [number, number, number],
  [w, h, d]: readonly [number, number, number],
) {
  const mesh = new T.Mesh(shape, material);
  mesh.position.set(x, y, z);
  mesh.scale.set(w, h, d);
  parent.add(mesh);
  return mesh;
}

/** A hull between two outlines: `low` at the keel and `high` at the deck. The bow points along +X. */
function hullShape(low: number, high: number, narrow: number) {
  const outline = [
    [2.1, 0],
    [1.3, 0.62],
    [0.1, 0.88],
    [-1.6, 0.8],
    [-1.6, -0.8],
    [0.1, -0.88],
    [1.3, -0.62],
  ] as const;
  const points: number[] = [];
  outline.forEach(([x, z], i) => {
    const [u, v] = outline[(i + 1) % outline.length] ?? [0, 0];
    const a = [x * narrow, low, z * narrow];
    const b = [u * narrow, low, v * narrow];
    points.push(...a, x, high, z, u, high, v, ...a, u, high, v, ...b, 0, high, 0, u, high, v, x, high, z);
  });
  const shape = new T.BufferGeometry();
  shape.setAttribute("position", new T.Float32BufferAttribute(points, 3));
  shape.computeVertexNormals();
  return shape;
}

function createBoat(color: number, round: boolean) {
  const root = new T.Group();
  const body = new T.Group();
  root.add(body);
  const team = lambert(color);
  const white = lambert(0xfff6e2);
  const dark = lambert(0x2f3d59);
  const wood = lambert(0xc98d57);
  const hullLow = new T.Mesh(hullShape(-0.45, 0.5, 0.72), team);
  const hullHigh = new T.Mesh(hullShape(0.48, 0.74, 1), white);
  for (const mesh of [hullLow, hullHigh]) {
    (mesh.material as T.MeshLambertMaterial).side = T.DoubleSide;
    body.add(mesh);
  }
  piece(body, cube, wood, [-0.1, 0.76, 0], [2.4, 0.05, 1.2]);
  piece(body, cube, white, [-0.25, 1.2, 0], [1.25, 0.9, 1]);
  piece(body, cube, dark, [-0.2, 1.32, 0], [1.24, 0.36, 1.04]);
  piece(body, cube, team, [-0.25, 1.7, 0], [1.6, 0.14, 1.25]);
  piece(body, cylinder, team, [-0.75, 2, 0], [0.2, 0.6, 0.2]);
  piece(body, cylinder, dark, [-0.75, 2.33, 0], [0.22, 0.12, 0.22]);
  piece(body, cylinder, dark, [-1.45, 1.6, 0], [0.04, 1.7, 0.04]);
  // The flags differ in shape too, so the colour is not the only sign.
  const flag = piece(
    body,
    round ? cylinder : cube,
    team,
    [-1.82, 2.2, 0],
    round ? [0.34, 0.05, 0.34] : [0.75, 0.48, 0.05],
  );
  if (round) flag.rotation.x = Math.PI / 2;
  // The captain is a wren in the bow.
  const wren = lambert(0x9a6240);
  piece(body, ball, wren, [0.95, 1.05, 0], [0.3, 0.3, 0.27]);
  piece(body, ball, lambert(0xf6dfb8), [1.07, 0.97, 0], [0.22, 0.2, 0.2]);
  piece(body, cube, lambert(0xffb02e), [1.3, 1.08, 0], [0.2, 0.09, 0.1]);
  piece(body, cube, wren, [0.62, 1.22, 0], [0.12, 0.34, 0.1]).rotation.z = 0.5;
  const shadow = new T.Mesh(
    new T.CircleGeometry(1, 14).rotateX(-Math.PI / 2),
    new T.MeshBasicMaterial({ color: 0x0c4a5c, transparent: true, opacity: 0.4, depthWrite: false }),
  );
  shadow.scale.set(2.3, 1, 1.25);
  shadow.position.y = 0.2;
  root.add(shadow);
  return { root, body, pitch: 0, roll: 0, heading: 0, speed: 0, bumps: 0, wake: 0, side: 1 };
}

function createWater() {
  const { length, radius } = harbour;
  const plane = new T.PlaneGeometry(2 * (length + radius) + 4, 2 * radius + 4, 58, 34).rotateX(-Math.PI / 2);
  const positions = plane.getAttribute("position");
  for (let i = 0; i < positions.count; i++) {
    // An uneven grid hides its rows. The rim stays under the quay.
    const x = positions.getX(i) + 0.55 * Math.sin(i * 12.9);
    const z = positions.getZ(i) + 0.55 * Math.sin(i * 78.2);
    positions.setXYZ(i, x, swell(x, z), z);
  }
  const material = lambert(0x1f98a3);
  const uniforms = { time: { value: 0 }, waves: { value: 1 } };
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        "#include <common>\nuniform float time;\nuniform float waves;\nflat varying float crest;",
      )
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
        float ripple = sin(position.x * 1.7 + position.z * 0.9 + time * 1.3) * sin(position.z * 1.3 - position.x * 0.6 - time);
        transformed.y = (position.y + 0.12 * ripple) * waves;
        crest = clamp(0.5 + position.y * 1.5 + ripple * 0.5, 0.0, 1.0);`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nflat varying float crest;")
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
        diffuseColor.rgb = mix(diffuseColor.rgb * 0.78, vec3(0.16, 0.66, 0.66), crest * 0.75);`,
      );
  };
  return { mesh: new T.Mesh(plane, material), uniforms };
}

/** Flat foam discs behind the boats and drops from a contact. Each pool reuses its oldest item. */
function createFoam(shape: T.BufferGeometry, material: T.Material, size: number) {
  const mesh = new T.InstancedMesh(shape, material, size);
  mesh.frustumCulled = false;
  const items = Array.from({ length: size }, () => ({
    at: new T.Vector3(),
    go: new T.Vector3(),
    age: 9,
    life: 1,
    size: 0,
  }));
  const spot = new T.Object3D();
  let next = 0;
  return {
    mesh,
    add(at: [number, number, number], go: [number, number, number], life: number, wide: number) {
      const item = items[next++ % size];
      if (!item) return;
      item.at.set(...at);
      item.go.set(...go);
      Object.assign(item, { age: 0, life, size: wide });
    },
    update(seconds: number, gravity: number) {
      items.forEach((item, i) => {
        item.age += seconds;
        item.go.y -= gravity * seconds;
        item.at.addScaledVector(item.go, seconds);
        const t = item.age / item.life;
        // Grow at first, then shrink to nothing.
        const scale = t < 1 ? item.size * Math.min(1, 0.35 + 2 * t) * Math.min(1, 2 * (1 - t)) : 0;
        spot.position.copy(item.at);
        spot.scale.setScalar(scale);
        spot.updateMatrix();
        mesh.setMatrixAt(i, spot.matrix);
      });
      mesh.instanceMatrix.needsUpdate = true;
    },
  };
}

function createBuoy({ x, z }: { x: number; z: number }) {
  const root = new T.Group();
  root.position.set(x, 0, z);
  const paint = lambert(0xffffff);
  paint.transparent = true;
  piece(root, cylinder, paint, [0, 0.35, 0], [0.95, 0.5, 0.95]);
  piece(root, new T.ConeGeometry(1, 1, 8), paint, [0, 1.6, 0], [0.62, 2.1, 0.62]);
  piece(root, ball, paint, [0, 2.8, 0], [0.42, 0.42, 0.42]);
  const glow = new T.MeshBasicMaterial({
    color: 0xffd23e,
    transparent: true,
    opacity: 0.85,
    depthWrite: false,
  });
  const ring = new T.Mesh(new T.RingGeometry(3, 3.45, 28).rotateX(-Math.PI / 2), glow);
  ring.position.y = 0.36;
  const beam = new T.Mesh(
    new T.CylinderGeometry(0.75, 0.5, 26, 10, 1, true).translate(0, 13, 0),
    new T.MeshBasicMaterial({
      color: 0xffe27a,
      transparent: true,
      opacity: 0.5,
      depthWrite: false,
      side: T.DoubleSide,
      fog: false,
    }),
  );
  root.add(ring, beam);
  return {
    root,
    show(lit: boolean, pulse: number) {
      ring.visible = beam.visible = lit;
      paint.color.set(lit ? 0xffc928 : 0xb9788a);
      paint.emissive.set(lit ? 0x6b4300 : 0);
      ring.scale.setScalar(1 + 0.06 * pulse);
    },
    /** A buoy next to the camera must not hide the boat. */
    fade(metres: number) {
      paint.opacity = T.MathUtils.clamp((metres - 5) / 5, 0.12, 1);
    },
  };
}

/** Where the lit buoy is on the canvas. `angle` turns an arrow that points up: 0 is up and positive is clockwise. */
export type Pointer = { x: number; y: number; angle: number; metres: number };

export function createScene(canvas: HTMLCanvasElement, calm: () => boolean) {
  const renderer = new T.WebGLRenderer({ canvas, antialias: true });
  const scene = new T.Scene();
  scene.background = new T.Color(horizon);
  scene.fog = new T.Fog(horizon, 55, 210);
  const camera = new T.PerspectiveCamera(58, 1, 0.2, 400);
  const follow = createFollowCamera(camera, T);
  follow.orbit(-Math.PI / 2, 0.04);
  follow.zoom(3.4);
  let size = { width: 1, height: 1 };
  observeCanvas(
    canvas,
    ({ width, height, ratio }) => {
      size = { width, height };
      camera.aspect = width / height;
      // A narrow phone needs a taller view, or the sides of the harbour disappear.
      camera.fov = camera.aspect < 1 ? 74 : 58;
      camera.updateProjectionMatrix();
      renderer.setDrawingBufferSize(width, height, ratio);
      // A new bitmap is blank. Draw again, because the last view stays on screen after a disconnect.
      if (renderer.info.render.frame) renderer.render(scene, camera);
    },
    { maxRatio: 1.5 },
  );

  scene.add(new T.HemisphereLight(0xfff3df, 0x4d8f9c, 2));
  const sun = new T.DirectionalLight(0xffe2b4, 2.3);
  sun.position.set(-24, 34, 16);
  scene.add(sun);
  // The sky is a dome with one colour for each height, and a low sun over the sea.
  const dome = new T.SphereGeometry(360, 20, 12);
  const heights = dome.getAttribute("position");
  const colors = Array.from({ length: heights.count }, (_, i) =>
    new T.Color(horizon)
      .lerp(new T.Color(0x4d9fc9), Math.min(1, Math.max(0, heights.getY(i) / 230)))
      .toArray(),
  );
  dome.setAttribute("color", new T.Float32BufferAttribute(colors.flat(), 3));
  scene.add(new T.Mesh(dome, new T.MeshBasicMaterial({ vertexColors: true, side: T.BackSide, fog: false })));
  const disc = new T.Mesh(
    new T.CircleGeometry(20, 28),
    new T.MeshBasicMaterial({ color: 0xfff3cf, fog: false }),
  );
  disc.position.set(340, 34, 0);
  disc.rotation.y = -Math.PI / 2;
  const sea = new T.Mesh(new T.PlaneGeometry(700, 700).rotateX(-Math.PI / 2), lambert(0x2ba0a8));
  sea.position.y = -0.45;
  const town = createTown();
  const water = createWater();
  scene.add(disc, sea, town.root, water.mesh);
  for (const mesh of town.solid) mesh.updateMatrixWorld();

  const floats = buoys.map(createBuoy);
  for (const { root } of floats) scene.add(root);
  const boats = teams.map((color, slot) => createBoat(color, slot === 0));
  for (const { root } of boats) scene.add(root);
  const wake = createFoam(
    new T.CircleGeometry(1, 7).rotateX(-Math.PI / 2),
    new T.MeshBasicMaterial({ color: 0xf2fffa, transparent: true, opacity: 0.5, depthWrite: false }),
    80,
  );
  const spray = createFoam(ball, new T.MeshBasicMaterial({ color: 0xffffff }), 28);
  scene.add(wake.mesh, spray.mesh);

  let last = performance.now();
  let looked = -Infinity;
  let round = 0;
  let shake = 0;
  const target = new T.Vector3();

  function splash({ x, z, heading }: Boat) {
    for (let i = 0; i < 12; i++) {
      const angle = heading + (i / 11 - 0.5) * 2.6;
      const fast = 2.5 + (i % 4);
      spray.add(
        [x + 1.7 * Math.cos(heading), 0.5, z + 1.7 * Math.sin(heading)],
        [fast * Math.cos(angle), 3.4 + (i % 3) * 1.3, fast * Math.sin(angle)],
        0.75,
        0.2 + (i % 3) * 0.06,
      );
    }
  }

  function move(boat: (typeof boats)[number], next: Boat, seconds: number, fresh: boolean) {
    const still = calm();
    const turn = seconds > 0 && !fresh ? (next.heading - boat.heading) / seconds : 0;
    const gain = seconds > 0 && !fresh ? (next.speed - boat.speed) / seconds : 0;
    // A light scrape at a quay counts as a contact too. Only a real loss of speed splashes.
    const hit = !fresh && next.bumps > boat.bumps && Math.abs(next.speed - boat.speed) > 1.5;
    Object.assign(boat, { heading: next.heading, speed: next.speed, bumps: next.bumps });
    const ease = 1 - Math.exp(-6 * seconds);
    const lift = still ? 0 : T.MathUtils.clamp(gain * 0.02 + next.speed * 0.007, -0.16, 0.2);
    const lean = still ? 0 : T.MathUtils.clamp(turn * 0.16, -0.2, 0.2);
    boat.pitch += (lift - boat.pitch) * ease;
    boat.roll += (lean - boat.roll) * ease;
    boat.root.position.set(next.x, (next.y + draught) * (still ? 0.3 : 1), next.z);
    boat.root.rotation.y = -next.heading;
    boat.body.rotation.set(boat.roll, 0, boat.pitch);
    if (still) return hit;
    boat.wake += Math.abs(next.speed) * seconds;
    const cos = Math.cos(next.heading);
    const sin = Math.sin(next.heading);
    // A slow browser draws few frames, so fill the way since the last one.
    for (; boat.wake > 0.7; boat.wake -= 0.7) {
      boat.side = -boat.side;
      const across = boat.side * 0.55;
      const astern = 1.6 + boat.wake;
      wake.add(
        [next.x - astern * cos - across * sin, 0.32, next.z - astern * sin + across * cos],
        [-across * sin * 1.2, 0, across * cos * 1.2],
        1.6,
        0.3 + Math.min(10, Math.abs(next.speed)) * 0.055,
      );
    }
    return hit;
  }

  function point(state: State, me: Boat): Pointer | undefined {
    const buoy = buoys[litBuoy(state) ?? -1];
    if (!buoy) return undefined;
    const metres = Math.hypot(buoy.x - me.x, buoy.z - me.z);
    target.set(buoy.x, 4, buoy.z).applyMatrix4(camera.matrixWorldInverse);
    const bearing = Math.atan2(target.x, -target.z);
    const ahead = target.z < 0;
    target.applyMatrix4(camera.projectionMatrix);
    const x = ((target.x + 1) / 2) * size.width;
    const y = ((1 - target.y) / 2) * size.height;
    if (ahead && x > 36 && x < size.width - 36 && y > 0 && y < size.height)
      return { x, y: Math.max(y - 30, size.width < 700 ? 175 : 70), angle: Math.PI, metres };
    // The buoy is outside the view, so put the arrow on a ring around the boat.
    const rx = Math.min(size.width / 2 - 40, 300);
    const ry = Math.min(size.height * 0.24, 190);
    return {
      x: size.width / 2 + rx * Math.sin(bearing),
      y: size.height * 0.52 - ry * Math.cos(bearing),
      angle: bearing,
      metres,
    };
  }

  return {
    look(dx: number, dy: number) {
      looked = performance.now();
      follow.orbit(dx, dy);
    },
    zoom: (steps: number) => follow.zoom(steps * 0.7),
    /** Draw one view and return the place of the marker for the lit buoy. */
    draw(state: State, slot: number): Pointer | undefined {
      const now = performance.now();
      const seconds = Math.min(0.1, (now - last) / 1000);
      last = now;
      const me = state.boats[slot];
      if (!me) return undefined;
      const still = calm();
      const fresh = round !== state.round;
      round = state.round;
      boats.forEach((boat, i) => {
        const next = state.boats[i];
        if (!next || !move(boat, next, seconds, fresh)) return;
        splash(next);
        if (i === slot && !still) shake = 1;
      });
      const time = now / 1000;
      if (!still) water.uniforms.time.value = time;
      water.uniforms.waves.value = still ? 0.3 : 1;
      const lit = litBuoy(state);
      floats.forEach((buoy, i) => {
        buoy.show(i === lit, still ? 0 : Math.sin(time * 4));
      });
      wake.update(seconds, 0);
      spray.update(seconds, 14);

      // Turn slowly until the camera is behind the boat. After a drag, wait before that.
      const behind = Math.atan2(-Math.cos(me.heading), -Math.sin(me.heading)) - follow.yaw;
      const turn = Math.atan2(Math.sin(behind), Math.cos(behind));
      if (fresh) follow.orbit(turn, 0);
      else if (now - looked > 2000) follow.orbit(turn * (1 - Math.exp(-2.2 * seconds)), 0);
      shake *= Math.exp(-7 * seconds);
      const jolt = shake > 0.02 ? 0.3 * shake * Math.sin(time * 45) : 0;
      follow.update({ x: me.x, y: jolt, z: me.z }, town.solid, seconds);
      camera.updateMatrixWorld();
      for (const { root, fade } of floats) fade(root.position.distanceTo(camera.position));
      renderer.render(scene, camera);
      return point(state, me);
    },
  };
}
