import * as T from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { createFollowCamera } from "../../src/client/follow3d.ts";
import { loadModel, animateCharacter } from "../../src/client/model3d.ts";
import { observeCanvas } from "../../src/client/ui.ts";
import { heightAt, type World } from "../../src/world3d.ts";
import { terrain, walls, type State } from "./game.ts";

const box = new T.BoxGeometry(),
  stone = new T.DodecahedronGeometry(),
  cone = new T.ConeGeometry(1, 1, 7);
const paint = new T.MeshStandardMaterial({ flatShading: true });
const proxy = new T.MeshBasicMaterial({ side: T.DoubleSide });

function landscape(world: World, autumn: boolean) {
  const root = new T.Group();
  const obstacles: T.Object3D[] = [];
  // Match the diagonal and origin of each heightmap cell exactly.
  const vertices: number[] = [],
    colors: number[] = [];
  let seed = 452;
  function random() {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  }
  const grass = autumn ? 0xb4be58 : 0x86bd66;
  function triangle(x: number, z: number, sign: number) {
    const points = [
      [x, z],
      [x, z + sign],
      [x + sign, z],
    ] as const;
    const heights = points.map(([u, v]) => heightAt(world, u, v));
    const steep = Math.max(...heights) - Math.min(...heights) > 0.65;
    const color = new T.Color(steep ? 0x907470 : grass).multiplyScalar(0.86 + random() * 0.19);
    points.forEach(([u, v], i) => {
      vertices.push(u, heights[i] ?? 0, v);
      colors.push(color.r, color.g, color.b);
    });
  }
  for (const [row, values] of world.heights.slice(1).entries()) {
    for (let col = 1; col < values.length; col++) {
      const x = world.origin.x + col - 1,
        z = world.origin.z + row;
      triangle(x, z, 1);
      triangle(x + 1, z + 1, -1);
    }
  }
  const land = new T.BufferGeometry();
  land.setAttribute("position", new T.Float32BufferAttribute(vertices, 3));
  land.setAttribute("color", new T.Float32BufferAttribute(colors, 3));
  const ground = new T.Mesh(
    land,
    new T.MeshStandardMaterial({ flatShading: true, vertexColors: true, side: T.DoubleSide }),
  );
  ground.receiveShadow = true;
  root.add(ground);
  obstacles.push(ground);
  const batches = new Map<T.BufferGeometry, { transform: T.Matrix4; color: T.Color }[]>();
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
  ) {
    const item = new T.Mesh(shape, proxy);
    item.position.set(x, y, z);
    item.scale.set(w, h, d);
    item.updateMatrix();
    if (solid) obstacles.push(item);
    const batch = batches.get(shape) ?? [];
    batch.push({ transform: item.matrix, color: new T.Color(color) });
    batches.set(shape, batch);
  }
  function tree(x: number, y: number, z: number, s: number, solid: boolean) {
    place(box, 0x624037, x, y + 2.5 * s, z, 0.8 * s, 5 * s, 0.8 * s, solid);
    const warm = autumn || random() < 0.4;
    for (let i = 0; i < 3; i++) {
      const r = (2.3 - 0.51 * i) * s;
      place(
        cone,
        (warm ? [0xc9532b, 0xf58933, 0xffbc45] : [0x155047, 0x207759, 0x439462])[i] ?? 0,
        x,
        y + (3.9 + i * 1.42) * s,
        z,
        r,
        s * 3.1,
        r,
        solid,
      );
    }
  }
  for (const p of world.placements) {
    const base = heightAt(world, p.x, p.z);
    if (p.kind === "tree") tree(p.x, base, p.z, 1, true);
    else
      place(
        stone,
        0x85858d,
        p.x,
        (base + p.top) / 2,
        p.z,
        p.width * 0.55,
        (p.top - base) * 0.55,
        p.depth * 0.55,
        true,
      );
  }
  for (let i = 0; i < 130; i++) {
    const x = (random() > 0.5 ? 1 : -1) * (14 + random() * 13),
      z = random() * 50 - 26;
    tree(x, 0, z, 0.9 + random() * 1.4, false);
    if (i % 3 === 0) tree(random() * 30 - 15, 2, -21 - random() * 10, 1 + random(), false);
  }
  for (let i = 0; i < 32; i++) {
    const x = random() * 84 - 42,
      h = 16 + random() * 27;
    place(cone, 0x66708c, x, 0, -36, 10, h, 11);
    place(cone, 0xffeee0, x, h * 0.41, -36, 1.85, h * 0.18, 2.04);
  }
  place(box, 0x599c94, 0, -0.95, 0, 140, 0.1, 140);
  place(box, 0x74614a, 0, -0.55, -2, 24, 1.09, 32);
  for (let i = 0; i < 65; i++) {
    const x = random() * 23 - 11.5;
    place(stone, i % 3 ? 0x538a44 : 0x949285, x, heightAt(world, x, 14), 14.24, 0.72, 0.53, 0.56);
  }
  for (let i = 0; i < 100; i++) {
    const x = (autumn ? 3 : -1) + (random() - 0.5) * 2.25;
    place(stone, i % 2 ? 0xceb067 : 0xd8bd7e, x, -0.045, 7 + random() * 6.9, 0.26, 0.06, 0.22);
  }
  for (let i = 0; i < 1000; i++) {
    const x = random() * 23 - 11.5,
      z = random() * 31 - 17.5;
    const y = heightAt(world, x, z);
    if ((Math.abs(x) < 2 && z > -6) || Math.abs(z + 4.5) < 0.6) continue;
    place(cone, random() < 0.5 ? 0x638f37 : 0xc6ce56, x, y + 0.08, z, 0.11, 0.28, 0.1);
    if (i % 4 === 0) place(stone, i % 8 === 0 ? 0xfff0b3 : 0xff765c, x, y + 0.23, z, 0.105, 0.096, 0.105);
    if (i % 11 === 0) place(stone, 0x549443, x, y + 0.15, z, 0.55, 0.41, 0.53);
  }
  for (const [shape, batch] of batches) {
    const group = new T.InstancedMesh(shape, paint, batch.length);
    batch.forEach(({ transform, color }, i) => {
      group.setMatrixAt(i, transform);
      group.setColorAt(i, color);
    });
    group.castShadow = group.receiveShadow = true;
    root.add(group);
  }
  return { root, obstacles };
}

function piece(
  parent: T.Object3D,
  color: number,
  x: number,
  y: number,
  z: number,
  w: number,
  h: number,
  d: number,
  shape: T.BufferGeometry = box,
) {
  const mesh = new T.Mesh(
    shape,
    new T.MeshStandardMaterial({ color, flatShading: true, side: T.DoubleSide }),
  );
  mesh.position.set(x, y, z);
  mesh.scale.set(w, h, d);
  mesh.castShadow = mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function puzzle(state: State) {
  const root = new T.Group(),
    crate = new T.Group(),
    door = new T.Group(),
    lift = new T.Group(),
    bird = new T.Group();
  root.add(crate, door, lift, bird);
  const obstacles: T.Object3D[] = [crate, door, lift];
  const gold = 0xffca48,
    wood = 0x74402a,
    trim = 0x502d31;
  for (const wall of walls(state.door.x)) {
    obstacles.push(piece(root, 0x96684b, wall.x, wall.top / 2, wall.z, wall.width, wall.top, wall.depth));
    for (let i = 0; i < wall.width; i++) {
      const x = wall.x - wall.width / 2 + i + 0.5;
      piece(root, i % 2 ? 0x88523b : 0x995e3c, x, wall.top / 2, wall.z, 0.95, wall.top, 0.6);
    }
    for (const y of [0.4, wall.top - 0.2]) piece(root, trim, wall.x, y, wall.z, wall.width, 0.28, 0.8);
  }
  const gate = state.door.x;
  for (const side of [-1, 1]) {
    const x = gate + side * 2.22;
    piece(root, trim, x, 2.45, 0, 0.45, 4.9, 0.95);
    piece(root, gold, x, 4.9, 0, 0.58, 0.6, 0.6);
    piece(root, 0x246369, x, 5.35, 0, 0.64, 0.55, 0.65, cone);
  }
  piece(door, 0x215359, 0, 4.47, 0, 5.65, 0.44, 1.25);
  piece(door, gold, 0, 4.25, 0.65, 0.48, 0.48, 0.1).rotation.z = Math.PI / 4;
  for (let i = 0; i < 8; i++) piece(door, i % 2 ? 0x266469 : 0x317779, i * 0.5 - 1.75, 2, 0, 0.49, 4, 0.5);
  for (const y of [0.55, 3.5]) piece(door, trim, 0, y, 0, 4, 0.25, 0.64);
  piece(door, gold, 0, 2, 0.34, 0.9, 0.9, 0.15).rotation.z = Math.PI / 4;
  piece(door, trim, 0, 2, 0.43, 0.35, 0.35, 0.1).rotation.z = Math.PI / 4;
  piece(root, 0xb46d3d, gate, 2.9, -4.5, 3, 0.2, 1);
  piece(lift, 0x513a35, 0, -0.2, 0, 3, 0.38, 3);
  for (let i = 0; i < 6; i++) piece(lift, i % 2 ? 0xe5a052 : gold, 0, -0.05, i * 0.5 - 1.25, 3, 0.1, 0.48);
  const plate = piece(root, gold, state.plate.x, 0.04, state.plate.z, 2, 0.08, 2);
  for (const side of [-1, 1]) {
    piece(root, wood, state.plate.x + side * 0.68, 0.03, 5, 0.09, 0.06, 4);
  }
  piece(crate, 0xc47532, 0, 0.8, 0, 1.5, 1.5, 1.5);
  for (const side of [-1, 1]) {
    for (const dir of [-1, 1]) {
      piece(crate, wood, side * 0.72, 0.8, dir * 0.72, 0.17, 1.6, 0.17);
      piece(crate, wood, 0, 0.8 + dir * 0.71, side * 0.72, 1.6, 0.18, 0.16);
      piece(crate, wood, side * 0.72, 0.8 + dir * 0.71, 0, 0.16, 0.18, 1.6);
    }
    piece(crate, 0xf2ac53, 0, 0.8, side * 0.76, 1.86, 0.18, 0.08).rotation.z = side * 0.78;
  }
  piece(crate, gold, 0, 0.8, 0.85, 0.54, 0.54, 0.08).rotation.z = Math.PI / 4;
  piece(bird, 0xffbb23, 0, 0.15, 0, 0.54, 0.56, 0.52, stone);
  for (const side of [-1, 1]) {
    piece(bird, 0x43243c, side * 0.19, 0.27, 0.46, 0.065, 0.09, 0.055, stone);
    piece(bird, 0xff7029, side * 0.53, 0.16, 0, 0.24, 0.14, 0.33, stone);
  }
  piece(bird, 0xf14b1b, 0, 0.12, 0.55, 0.14, 0.14, 0.2, stone);
  return {
    root,
    obstacles,
    update(s: State) {
      crate.position.copy(s.crate);
      lift.position.copy(s.lift);
      door.position.copy(s.door);
      door.visible = !s.open;
      plate.material.color.set(s.open ? 0x40e7ac : gold);
      bird.position.copy(s.animal);
      bird.position.y += 0.55 + 0.1 * Math.sin(s.tick * 0.26);
    },
  };
}
export async function createScene(canvas: HTMLCanvasElement) {
  const renderer = new T.WebGLRenderer({ canvas, antialias: true });
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFShadowMap;
  const scene = new T.Scene();
  scene.background = new T.Color(0xffdea2);
  scene.fog = new T.FogExp2(0xffdda8, 0.032);
  const camera = new T.PerspectiveCamera(58, 1, 0.08, 110);
  const follow = createFollowCamera(camera, T);
  follow.orbit(0, 0.11);
  follow.zoom(1.6);
  observeCanvas(
    canvas,
    ({ width, height, ratio }) => {
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      renderer.setDrawingBufferSize(width, height, ratio);
      // A new bitmap is blank. Draw again, because the last view stays on screen after a disconnect.
      if (renderer.info.render.frame) renderer.render(scene, camera);
    },
    { maxRatio: 1.5 },
  );
  const sun = new T.DirectionalLight(0xffebc3, 2.25);
  sun.position.set(-12, 22, 11);
  sun.target.position.z = 0;
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  Object.assign(sun.shadow.camera, { left: -24, right: 24, top: 24, bottom: -24, far: 65 });
  sun.shadow.normalBias = 0.025;
  scene.add(sun, sun.target, new T.HemisphereLight(0xfffaff, 0xadb488, 1.65));
  const levels = terrain.map((world, i) => landscape(world, i === 1));
  let current: ReturnType<typeof puzzle> | undefined;
  let previous = -1;
  const puzzles = new Map<number, ReturnType<typeof puzzle>>();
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
  function draw(state: State, slot: number, connected: boolean[]) {
    const now = performance.now(),
      dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    actors.forEach(({ root, animation }, i) => {
      const player = state.players[i];
      if (!player) return;
      root.visible = Boolean(connected[i]);
      root.position.set(player.x, player.y, player.z);
      root.rotation.y = player.yaw;
      animation.update(state.won ? "idle" : player.motion, dt);
    });
    const level = levels[state.level];
    if (!level) return;
    if (previous !== state.level) {
      if (current) scene.remove(current.root);
      const old = levels[previous];
      if (old) scene.remove(old.root);
      current = puzzles.get(state.level) ?? puzzle(state);
      puzzles.set(state.level, current);
      scene.add(level.root, current.root);
      previous = state.level;
    }
    if (!current) return;
    current.update(state);
    const player = state.players[slot];
    if (player)
      follow.update(player, [...level.obstacles, ...current.obstacles.filter(node => node.visible)], dt);
    renderer.render(scene, camera);
  }
  return { follow, draw };
}
