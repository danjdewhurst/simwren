import * as T from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { createCameraDirector } from "../../src/client/camera3d.ts";
import { loadModel, animateCharacter } from "../../src/client/model3d.ts";
import { gems, terrain, trees, type State } from "./game.ts";

export function forest(scene: T.Scene) {
  // See exit faces too when a jump takes the camera focus into a pine crown.
  const proxy = new T.MeshBasicMaterial({ side: T.DoubleSide });
  const obstacles: T.Object3D[] = [];
  // Batch the scenery by shape. Individual solids remain available to camera rays.
  const box = new T.BoxGeometry(),
    crown = new T.ConeGeometry(1, 1, 8),
    rock = new T.DodecahedronGeometry();
  const batches = new Map<T.BufferGeometry, { matrix: T.Matrix4; color: T.Color }[]>();
  function place(
    shape: T.BufferGeometry,
    color: number,
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
    solid = false,
    tilt = 0,
  ) {
    const mesh = new T.Mesh(shape, proxy);
    mesh.position.set(x, y, z);
    mesh.scale.set(w, h, d);
    mesh.rotation.x = tilt;
    mesh.updateMatrix();
    if (solid) obstacles.push(mesh);
    const batch = batches.get(shape) ?? [];
    batch.push({ matrix: mesh.matrix, color: new T.Color(color) });
    batches.set(shape, batch);
  }
  const material = new T.MeshStandardMaterial({ flatShading: true });
  let seed = 17;
  function random() {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  }
  place(box, 0x47bbcb, 0, -1.4, -10, 140, 0.15, 140);
  for (let i = 0; i < 200; i++)
    place(box, 0xa6eee8, random() * 40 - 20, -1.32, random() * 50 - 35, 0.25 + random(), 0.02, 0.055);
  for (const { x, z, top, width, depth, rise = 0 } of terrain) {
    if (width > 6) {
      place(box, 0x965941, x, top - 3.25, z, width, 6, depth, true);
      place(box, 0x93c953, x, top - 0.15, z, width, 0.3, depth, true);
      for (let i = 0; i < 340; i++) {
        const px = (random() - 0.5) * (width - 0.4),
          pz = z + (random() - 0.5) * (depth - 0.3);
        if (Math.abs(px) < 1.7) {
          place(
            box,
            random() < 0.5 ? 0xd4b36a : 0xe2be79,
            px,
            top,
            pz,
            0.35 + random() * 0.6,
            0.02 + i * 0.00005,
            0.3 + random() * 0.45,
          );
        } else {
          place(crown, random() < 0.5 ? 0x5aab45 : 0xbfd941, px, top + 0.08, pz, 0.11, 0.25, 0.1);
          if (i % 4 === 0) place(rock, i % 8 ? 0xffefac : 0xff845b, px, top + 0.22, pz, 0.092, 0.08, 0.092);
          if (Math.abs(px) > 3.2 && i % 5 === 0)
            place(
              rock,
              i % 2 ? 0x57a347 : 0x87bf39,
              px,
              top + 0.12,
              pz,
              0.3 + random() * 0.55,
              0.25 + random() * 0.44,
              0.55,
            );
        }
      }
    } else {
      const angle = Math.atan(rise / depth);
      const n = Math.ceil(depth / 0.5);
      for (let i = 0; i < n; i++) {
        const f = (i + 0.5) / n - 0.5;
        place(
          box,
          i % 2 ? 0xb76f41 : 0xd58a53,
          x,
          top - rise * f - 0.15,
          z + depth * f,
          width,
          0.3,
          depth / n / Math.cos(angle) - 0.014,
          true,
          angle,
        );
      }
      for (const side of [-1, 1]) {
        const px = side * (width / 2 - 0.12);
        place(box, 0x753f30, px, top - 0.36, z, 0.25, 0.3, Math.hypot(depth, rise), true, angle);
        if (depth >= 3)
          for (const f of [-0.45, 0, 0.45]) {
            const h = top - rise * f;
            place(box, 0x713633, px, h - 1.55, z + depth * f, 0.25, 4.4, 0.25, true);
            place(box, 0xffd268, px, h + 0.72, z + depth * f, 0.29, 0.19, 0.29);
          }
      }
    }
  }
  function pine(x: number, y: number, z: number, size: number, solid: boolean) {
    place(box, 0x7d4636, x, y + 2 * size, z, 0.7 * size, 4 * size, 0.7 * size, solid);
    for (let j = 0; j < 3; j++) {
      const radius = (1.85 - j * 0.32) * size;
      place(
        crown,
        [0x186653, 0x228056, 0x55a44c][j] ?? 0,
        x,
        y + (3.1 + j * 1.22) * size,
        z,
        radius,
        size * 3.25,
        radius,
        solid,
      );
    }
  }
  for (const tree of trees) pine(tree.x, tree.top - 4, tree.z, 1, true);
  for (const side of [-1, 1])
    for (let i = 0; i < 55; i++) {
      const x = side * (11 + random() * 17),
        z = random() * 58 - 42;
      place(rock, 0x417e67, x, -2, z, 3, 3, 4);
      pine(x, 0, z, 1 + random() * 1.4, false);
    }
  for (let i = 0; i < 26; i++) {
    const x = random() * 65 - 32;
    place(crown, 0x60959a, x, 1, -44 - random() * 8, 8, 12 + random() * 23, 9);
  }
  for (const [shape, batch] of batches) {
    const group = new T.InstancedMesh(shape, material, batch.length);
    batch.forEach(({ matrix, color }, i) => {
      group.setMatrixAt(i, matrix);
      group.setColorAt(i, color);
    });
    group.receiveShadow = group.castShadow = true;
    scene.add(group);
  }
  return obstacles;
}

export const orbitRig = {
  mode: "orbit",
  center: { x: 0, y: 1, z: -10 },
  radius: 37,
  pitch: 1,
  yaw: 0,
  radiansPerSecond: 0.18,
  fov: 64,
} as const;

export function orbitZoom(aspect: number) {
  return Math.min(1, aspect / 1.05);
}

export async function createScene(canvas: HTMLCanvasElement) {
  const renderer = new T.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(1.5, devicePixelRatio));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFShadowMap;
  const scene = new T.Scene();
  scene.background = new T.Color(0xb9eaff);
  const fog = new T.FogExp2(0xc2f0ef, 0.037);
  scene.fog = fog;
  const camera = new T.PerspectiveCamera(58, 1, 0.08, 110);
  camera.rotation.order = "YXZ";
  const director = createCameraDirector(camera, T);
  director.follow.orbit(0, 0.18);
  function resize() {
    const { clientWidth: w, clientHeight: h } = canvas;
    if (!w || !h) return;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
  }
  new ResizeObserver(resize).observe(canvas);
  resize();
  const sun = new T.DirectionalLight(0xffebc3, 2.25);
  sun.position.set(-10, 22, -3);
  sun.target.position.z = -10;
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -24, right: 24, top: 24, bottom: -24, far: 65 });
  sun.shadow.normalBias = 0.025;
  scene.add(sun, sun.target, new T.HemisphereLight(0xfffaff, 0xadb488, 1.65));
  const obstacles = forest(scene);
  const crystals = gems.map(({ x, y, z }) => {
    const mesh = new T.Mesh(
      new T.OctahedronGeometry(0.4),
      new T.MeshStandardMaterial({ color: 0xffb600, emissive: 0xb84a00, flatShading: true }),
    );
    mesh.scale.y = 1.45;
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    scene.add(mesh);
    return mesh;
  });
  const loader = new GLTFLoader();
  const actors = await Promise.all(
    [0, 1].map(async slot => {
      const model = await loadModel(loader, "/fox.glb");
      model.scene.traverse(node => {
        if (node instanceof T.Mesh) {
          node.castShadow = true;
          if (slot && node.material.name === "Scarf") node.material.color.set(0x00aeff);
        }
      });
      scene.add(model.scene);
      return { root: model.scene, animation: animateCharacter(model, T) };
    }),
  );
  let last = performance.now();
  function draw(state: State, slot: number, connected: boolean[], orbit: boolean) {
    const now = performance.now(),
      elapsed = (now - last) / 1000,
      dt = Math.min(0.1, elapsed);
    last = now;
    actors.forEach(({ root, animation }, i) => {
      const player = state.players[i];
      if (!player) return;
      root.visible = Boolean(connected[i]);
      root.position.set(player.x, player.y, player.z);
      root.rotation.y = player.yaw;
      animation.update(state.won ? "idle" : player.motion, dt);
    });
    crystals.forEach((mesh, i) => {
      mesh.visible = !state.collected[i];
      mesh.rotation.y = now * 0.002;
      mesh.position.y = (gems[i]?.y ?? 0) + 0.1 * Math.sin(now * 0.004 + i);
    });
    const player = state.players[slot];
    updateView(camera, director, orbit, () => {
      if (player) director.update(player, obstacles, elapsed);
    });
    fog.density = camera.position.y > 15 ? 0.012 : 0.037;
    renderer.render(scene, camera);
  }
  return { director, draw, yaw: () => camera.rotation.y };
}

// Follow checks the near plane during update. Orbit needs the final playback state after a cut.
export function updateView(
  camera: T.PerspectiveCamera,
  director: { readonly playing: boolean },
  orbit: boolean,
  update: () => void,
) {
  if (orbit) update();
  const zoom = orbit && !director.playing ? orbitZoom(camera.aspect) : 1;
  if (camera.zoom !== zoom) {
    camera.zoom = zoom;
    camera.updateProjectionMatrix();
  }
  if (!orbit) update();
}
