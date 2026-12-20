import * as T from "three";
import type { Pose, View } from "./game.ts";

export function createScene(canvas: HTMLCanvasElement) {
  const renderer = new T.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(1.5, devicePixelRatio));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFShadowMap;
  const scene = new T.Scene();
  scene.background = new T.Color(0x24355a);
  const camera = new T.OrthographicCamera(-12, 12, 7, -7, 0.1, 100);
  let overhead = false;
  function resize() {
    const w = canvas.clientWidth,
      h = canvas.clientHeight;
    if (!w || !h) return;
    const size = Math.max(overhead ? 7.6 : 7.15, (11 * h) / w);
    camera.left = (-size * w) / h;
    camera.right = -camera.left;
    camera.top = size;
    camera.bottom = -size;
    camera.position.set(0, overhead ? 30 : 19, overhead ? 0.01 : 24);
    camera.lookAt(0, 0, overhead ? 0 : -0.75);
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
  }
  new ResizeObserver(resize).observe(canvas);
  resize();
  scene.add(new T.HemisphereLight(0xa7cdff, 0x9385c7, 1.9));
  const key = new T.DirectionalLight(0xffe2ca, 1.7);
  key.position.set(-7, 14, -4);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  Object.assign(key.shadow.camera, { left: -13, right: 13, top: 13, bottom: -13, far: 42 });
  key.shadow.normalBias = 0.025;
  scene.add(key);

  const box = new T.BoxGeometry();
  const round = new T.SphereGeometry(1, 20, 12);
  const pine = new T.ConeGeometry(1, 1, 7);
  const stone = new T.DodecahedronGeometry(1);
  const cylinder = new T.CylinderGeometry(1, 1, 1, 16);
  const materials = new Map<number, T.MeshStandardMaterial>();
  function mesh(
    parent: T.Object3D,
    shape: T.BufferGeometry,
    color: number,
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
  ) {
    let material = materials.get(color);
    if (!material) {
      material = new T.MeshStandardMaterial({ color, roughness: 0.82 });
      materials.set(color, material);
    }
    const part = new T.Mesh(shape, material);
    part.position.set(x, y, z);
    part.scale.set(w, h, d);
    part.castShadow = true;
    part.receiveShadow = true;
    parent.add(part);
    return part;
  }
  const timber = 0x723e36,
    dark = 0x30273d,
    gold = 0xffc15b;
  const glow = 0xff893c;
  const halo = new T.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: T.AdditiveBlending,
    vertexShader: `varying vec2 xy; void main(){xy=uv-.5;vec4 center=modelViewMatrix*vec4(0.,0.,0.,1.);center.xy+=position.xy*3.;gl_Position=projectionMatrix*center;}`,
    fragmentShader: `varying vec2 xy; void main(){float a=pow(max(0.,1.-2.*length(xy)),3.);gl_FragColor=vec4(1.,.34,.055,a*.85);}`,
  });
  const plane = new T.PlaneGeometry();
  function lamp(parent: T.Object3D, x: number, y: number, z: number) {
    mesh(parent, cylinder, dark, x, y, z, 0.21, 0.74, 0.21);
    const glass = mesh(parent, round, glow, x, y, z, 0.29, 0.34, 0.29);
    glass.material.emissive.set(0xff5320);
    glass.material.emissiveIntensity = 1.7;
    const light = new T.Mesh(plane, halo);
    light.position.set(x, y, z);
    scene.add(light);
    mesh(parent, cylinder, gold, x, y - 0.42, z, 0.05, 0.22, 0.05);
  }
  // Batch the static scenery by geometry and material.
  const scenery = new T.Group();
  const plank = (x: number, y: number, z: number, w: number, h: number, d: number, c = timber) =>
    mesh(scenery, box, c, x, y, z, w, h, d);
  const water = plank(0, -0.78, 0, 90, 0.3, 90, 0x143863);
  water.castShadow = false;
  let seed = 79;
  function rand() {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  }
  for (let i = 0; i < 430; i++)
    plank(rand() * 36 - 18, -0.62, rand() * 32 - 16, rand() * 0.8 + 0.2, 0.015, 0.04, 0x537994);
  plank(0, -0.39, 0, 18.6, 0.58, 12.6);
  for (let x = 0; x < 12; x++)
    for (let z = 0; z < 8; z++) {
      plank(x * 1.5 - 8.25, -0.1, z * 1.5 - 5.25, 1.48, 0.2, 1.48, (x + z) % 2 ? 0x486380 : 0x526e85);
    }
  for (const side of [-1, 1]) {
    plank(0, 0, side * 6.14, 18.6, 0.16, 0.28, 0xc37043);
    plank(side * 9.14, 0, 0, 0.28, 0.16, 12, 0xc37043);
    for (const x of [-8.9, -4.5, 0, 4.5, 8.9]) {
      plank(x, -0.37, side * 6.17, 0.38, 1.2, 0.38, dark);
      plank(x, 0.26, side * 6.17, 0.4, 0.1, 0.4, gold);
    }
    for (const z of [-5, -1, 3, 6]) {
      const x = side * (11.4 + rand() * 1.4);
      mesh(scenery, stone, 0x414567, x, -0.78, z, 1.9, 1.4, 2);
      for (let i = 0; i < 3; i++) {
        const px = x + rand() * 1.9 - 0.95,
          pz = z + rand() * 2 - 1;
        plank(px, 0.72, pz, 0.26, 1.6, 0.26, dark);
        for (let j = 0; j < 3; j++)
          mesh(
            scenery,
            pine,
            j === 0 ? 0x124454 : 0x1d6569,
            px,
            1.4 + j * 0.65,
            pz,
            1 - j * 0.18,
            1.8,
            1 - j * 0.18,
          );
      }
    }
  }
  const paint = new T.MeshBasicMaterial({ color: 0xffcb7e, transparent: true, opacity: 0.56 });
  for (const radius of [1.6, 1.75]) {
    const ring = new T.Mesh(new T.RingGeometry(radius, radius + 0.035, 64), paint);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.01;
    scene.add(ring);
  }
  for (const side of [-1, 1]) {
    for (const z of [-5.5, 5.5]) {
      plank(side * 7.7, 0.012, z, 1.6, 0.01, 0.06, gold);
      plank(side * 8.47, 0.012, z - Math.sign(z) * 0.75, 0.06, 0.01, 1.55, gold);
    }
    const warm = new T.PointLight(0xff7336, 17, 6);
    warm.position.set(side * 8.8, 2, 0);
    scene.add(warm);
  }
  // Paper lanterns over the far edge.
  for (const x of [-8.6, 0, 8.6]) {
    plank(x, 1.8, -6.4, 0.22, 4.5, 0.22, 0xa64331);
    plank(x, 4.03, -6.4, 0.55, 0.17, 0.55, gold);
    plank(x, 4.19, -6.4, 0.72, 0.16, 0.72, dark);
  }
  for (const side of [-1, 1]) {
    for (let i = 0; i < 12; i++) {
      const angle = (i + 0.5) / 12;
      const x = side * 8.6 * angle,
        y = 3.86 - 3.6 * angle * (1 - angle);
      plank(x, y, -6.4, 0.79, 0.055, 0.055, dark).rotation.z = (side * 3.6 * (2 * angle - 1)) / 8.6;
      if (i % 2) lamp(scenery, x, y - 0.38, -6.4);
    }
    for (const z of [-3.6, 3.6]) {
      const x = side * 9.45;
      plank(x, 0.55, z, 0.22, 2.6, 0.22, timber);
      lamp(scenery, x, 1.8, z);
      plank(x, 2.23, z, 0.75, 0.14, 0.75, dark);
    }
  }
  for (let i = 0; i < 18; i++) {
    const x = rand() * 28 - 14,
      z = -10 - rand() * 5;
    mesh(scenery, stone, 0x343d60, x, -0.72, z, 2, 1 + rand() * 3, 1.8);
  }
  const batches = new Map<string, T.Mesh<T.BufferGeometry, T.MeshStandardMaterial>[]>();
  for (const node of scenery.children) {
    if (!(node instanceof T.Mesh)) continue;
    const id = node.geometry.uuid + node.material.uuid;
    const group = batches.get(id) ?? [];
    group.push(node);
    batches.set(id, group);
  }
  for (const parts of batches.values()) {
    const first = parts[0];
    if (!first) continue;
    const batch = new T.InstancedMesh(first.geometry, first.material, parts.length);
    parts.forEach((part, i) => {
      part.updateMatrix();
      batch.setMatrixAt(i, part.matrix);
    });
    batch.receiveShadow = true;
    batch.castShadow = first.castShadow;
    scene.add(batch);
  }

  function crate() {
    const group = new T.Group();
    mesh(group, box, 0xaa5733, 0, 0, 0, 1.13, 1.13, 1.13);
    for (let axis = 0; axis < 3; axis++) {
      const beams = new T.Group();
      if (axis === 1) beams.rotation.z = Math.PI / 2;
      if (axis === 2) beams.rotation.y = Math.PI / 2;
      for (const a of [-0.53, 0.53])
        for (const b of [-0.53, 0.53]) mesh(beams, box, 0xe69c52, 0, a, b, 1.2, 0.13, 0.13);
      group.add(beams);
    }
    for (let i = 0; i < 6; i++) {
      const face = new T.Group();
      if (i < 4) face.rotation.y = (i * Math.PI) / 2;
      else face.rotation.x = i === 4 ? Math.PI / 2 : -Math.PI / 2;
      mesh(face, box, 0xf0aa60, 0, 0, 0.58, 1.26, 0.12, 0.035).rotation.z = 0.785;
      group.add(face);
    }
    scene.add(group);
    return group;
  }
  function courier(color: number) {
    const root = new T.Group();
    const legs = [-0.17, 0.17].map(x => mesh(root, box, dark, x, -0.56, 0, 0.24, 0.38, 0.33));
    mesh(root, cylinder, color, 0, -0.16, 0, 0.37, 0.54, 0.37);
    mesh(root, cylinder, gold, 0, -0.32, 0, 0.38, 0.065, 0.38);
    mesh(root, round, color, 0, 0.34, 0, 0.47, 0.46, 0.45);
    mesh(root, round, dark, 0, 0.32, 0.275, 0.39, 0.29, 0.22);
    mesh(root, round, 0xffda75, 0, 0.84, 0, 0.135, 0.135, 0.135);
    for (const side of [-1, 1]) {
      mesh(root, round, 0xffefc6, 0.145 * side, 0.33, 0.48, 0.045, 0.082, 0.035);
      mesh(root, round, color, 0.4 * side, -0.13, 0, 0.13, 0.22, 0.15);
      mesh(root, box, 0xffd17c, 0.14 * side, 0.39, -0.42, 0.105, 0.08, 0.05);
    }
    mesh(root, box, 0x623b36, 0, -0.09, -0.345, 0.42, 0.39, 0.22);
    mesh(root, box, gold, 0, -0.02, -0.46, 0.15, 0.12, 0.04);
    scene.add(root);
    return { root, legs };
  }
  const players = [courier(0xf34d27), courier(0x079d90)];
  const marker = mesh(scene, pine, 0xffeb81, 0, 0, 0, 0.18, 0.32, 0.18);
  marker.rotation.z = Math.PI;
  marker.material.emissive.set(0xc98e1c);
  const crates = Array.from({ length: 6 }, crate);
  const balls = Array.from({ length: 8 }, () => mesh(scene, round, 0xffdf56, 0, 0, 0, 0.32, 0.32, 0.32));
  for (const b of balls) b.visible = false;
  const target = new T.Vector3();
  function position(obj: T.Object3D, p: Pose, factor: number) {
    obj.position.lerp(target.set(p.x, p.y, p.z), factor);
  }
  const rotation = new T.Quaternion();
  let latest: View | undefined,
    slot = 0,
    previous = 0;
  function animate(time: number) {
    const s = latest;
    if (!s) return;
    const factor = previous ? 1 - Math.exp((previous - time) / 42) : 1;
    previous = time;
    s.players.forEach((p, i) => {
      const pilot = players[i];
      if (!pilot) return;
      const { root, legs } = pilot;
      const moving = Math.hypot(root.position.x - p.x, root.position.z - p.z) > 0.05;
      position(root, p, factor);
      root.rotation.y = Math.atan2(p.dx, p.dz);
      legs.forEach((leg, j) => {
        leg.rotation.x = moving ? Math.sin(time * 0.018 + j * Math.PI) * 0.55 : 0;
      });
      if (slot === i) marker.position.copy(root.position).y += 1.38 + 0.06 * Math.sin(time * 0.005);
    });
    s.crates.forEach((p, i) => {
      const obj = crates[i];
      if (!obj) return;
      position(obj, p, factor);
      obj.quaternion.slerp(rotation.set(p.qx, p.qy, p.qz, p.qw), factor);
    });
    balls.forEach((obj, i) => {
      const p = s.balls[i];
      obj.visible = !!p;
      if (p)
        position(
          obj,
          p,
          Math.hypot(obj.position.x - p.x, obj.position.y - p.y, obj.position.z - p.z) > 1.6 ? 1 : factor,
        );
    });
    renderer.render(scene, camera);
  }
  renderer.setAnimationLoop(animate);
  return {
    toggle() {
      overhead = !overhead;
      resize();
      return overhead;
    },
    update(state: View, local: number, snap = false) {
      if (snap && latest === state && local === slot) return;
      if (snap || !latest || state.tick <= latest.tick) previous = 0;
      latest = state;
      slot = local;
      if (snap) {
        animate(performance.now());
        previous = 0;
      }
    },
  };
}
