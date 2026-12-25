import * as T from "three";
import { aim, gravity, hands } from "./aim.ts";
import type { Snapshot } from "../../src/game.ts";
import type { Player, Pose, View } from "./game.ts";
import { safeTicks, tickMs } from "./timing.ts";

/** A place on the screen in CSS pixels. `metres` is the distance to a target outside the picture. */
export type Pointer = { x: number; y: number; angle: number; metres?: number };

/**
 * Draw the yard. `calm` turns off the effects of a hit. `point` gets the place of the pointer to the target after each
 * picture, and `margins` gives the pixels at each edge that the interface covers.
 */
export function createScene(
  canvas: HTMLCanvasElement,
  options: {
    calm: () => boolean;
    point: (place: Pointer | undefined) => void;
    margins: () => { top: number; right: number; bottom: number; left: number };
  },
) {
  const renderer = new T.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(1.5, devicePixelRatio));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFShadowMap;
  const scene = new T.Scene();
  scene.background = new T.Color(0x24355a);
  const camera = new T.OrthographicCamera(-12, 12, 7, -7, 0.1, 100);
  let overhead = false;
  // A narrow screen shows a part of the yard and follows the courier.
  const middle = new T.Vector3();
  let room = 0;
  let focus = 0;
  /** Half of the width of the picture in metres. */
  let span = 0;
  function frameCamera() {
    camera.position.copy(middle).add(eye);
    camera.position.x += focus;
    camera.updateMatrixWorld();
  }
  const eye = new T.Vector3();
  function resize() {
    const w = canvas.clientWidth,
      h = canvas.clientHeight;
    if (!w || !h) return;
    const tall = h > w;
    // Look down more steeply on a tall screen, so the yard fills more of it.
    const lift = overhead ? Math.PI / 2 - 0.001 : tall ? 0.95 : 0.66;
    eye.set(0, 30 * Math.sin(lift), 30 * Math.cos(lift));
    middle.set(0, 0, overhead ? 0 : tall ? -0.2 : -1);
    let wide = tall ? 5.6 : Math.max(10.2, ((h < 480 ? 7 : 6.7) * w) / h);
    // Keep the front edge of the yard out of the touch buttons. Move the yard up if it fits below the header.
    const { top, right, bottom, left } = options.margins();
    const pixels = w / 2 / wide;
    const edge = (z: number) => h / 2 + (z - middle.z) * Math.sin(lift) * pixels;
    const over = bottom ? Math.max(0, edge(6) + 8 - (h - bottom)) : 0;
    const space = Math.max(0, edge(-6) - top);
    let [x, y] = [0, 0];
    if (tall || over <= space) y = -Math.min(over, space) / pixels;
    else {
      // Otherwise fit its whole width between the buttons at both sides.
      const half = (w - left - right) / 2 - 8;
      wide = Math.max(wide, (9.1 * w) / 2 / half);
      x = ((right - left) / 2) * ((2 * wide) / w);
    }
    span = wide;
    // Half of the hidden width of the yard, with its lanterns.
    room = Math.max(0, 10.2 - wide);
    const high = (wide * h) / w;
    Object.assign(camera, { left: x - wide, right: x + wide, top: y + high, bottom: y - high });
    camera.position.copy(eye);
    camera.lookAt(0, 0, 0);
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
    frameCamera();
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
  const lanterns = [0, 1, 2].map(() => {
    const group = new T.Group();
    mesh(group, cylinder, dark, 0, 0.05, 0, 0.3, 0.1, 0.3);
    const glass = mesh(group, round, glow, 0, 0.42, 0, 0.32, 0.36, 0.32);
    glass.castShadow = false;
    mesh(group, cylinder, gold, 0, 0.8, 0, 0.14, 0.1, 0.14);
    const light = new T.Mesh(plane, halo);
    light.position.y = 0.42;
    group.add(light);
    scene.add(group);
    return group;
  });
  // A ball in flight has the colour of its thrower. A spent ball is grey.
  const spent = new T.MeshStandardMaterial({ color: 0x8d8799, roughness: 0.9 });
  const flying = [0xff5a2e, 0x19d3bd].map(
    color => new T.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.75 }),
  );
  const balls = Array.from({ length: 8 }, () => mesh(scene, round, 0xffdf56, 0, 0, 0, 0.32, 0.32, 0.32));
  for (const b of balls) b.visible = false;
  // A courier in a bubble cannot be hit.
  const bubbles = players.map(({ root }) => {
    const material = new T.MeshBasicMaterial({
      color: 0xfff6d8,
      transparent: true,
      opacity: 0.4,
      depthWrite: false,
    });
    const bubble = new T.Mesh(round, material);
    bubble.scale.setScalar(0.98);
    bubble.position.y = 0.1;
    bubble.visible = false;
    root.add(bubble);
    return bubble;
  });
  const dots = Array.from({ length: 9 }, () => {
    const dot = new T.Mesh(round, new T.MeshBasicMaterial({ transparent: true, depthWrite: false }));
    scene.add(dot);
    return dot;
  });
  /** Draw the path of the next throw. It turns gold when the throw turns to a target. */
  function drawPath(me: Player | undefined, from: T.Vector3, targets: Pose[]) {
    for (const dot of dots) dot.visible = !!me;
    if (!me) return;
    const throwing = aim(me, targets);
    const target = targets[throwing.target];
    // Without a target the path ends at the floor.
    const flight = target
      ? Math.hypot(target.x - me.x, target.z - me.z) / Math.hypot(throwing.x, throwing.z)
      : 0.5;
    dots.forEach((dot, i) => {
      const time = (flight * (i + 1)) / (dots.length + (target ? 1 : 0));
      dot.position.set(
        from.x + throwing.x * time,
        from.y + hands + throwing.y * time - (gravity / 2) * time * (time + tickMs / 1000),
        from.z + throwing.z * time,
      );
      // A wall stops the ball.
      dot.visible = Math.abs(dot.position.x) < 8.7 && Math.abs(dot.position.z) < 5.7;
      dot.scale.setScalar(target ? 0.1 : 0.07);
      dot.material.color.set(target ? 0xffd84a : 0xffffff);
      dot.material.opacity = target ? 0.95 : 0.4;
    });
  }

  const spot = new T.Vector3();
  /** Put the pointer above the target, or at the edge of the picture on the way to it. */
  function place(goal: T.Vector3, height: number, me: T.Vector3): Pointer {
    const [w, h] = [canvas.clientWidth, canvas.clientHeight];
    const project = (x: number, y: number, z: number) => {
      spot.set(x, y, z).project(camera);
      return { x: ((spot.x + 1) / 2) * w, y: ((1 - spot.y) / 2) * h };
    };
    const over = project(goal.x, goal.y + height, goal.z);
    const { top, bottom } = options.margins();
    if (over.x > 20 && over.x < w - 20 && over.y > 20) return { x: over.x, y: over.y - 20, angle: Math.PI };
    const own = project(me.x, me.y, me.z);
    return {
      x: Math.max(34, Math.min(w - 34, over.x)),
      y: Math.max(top + 60, Math.min(h - bottom - 34, over.y)),
      angle: Math.atan2(over.x - own.x, own.y - over.y),
      metres: Math.hypot(goal.x - me.x, goal.z - me.z),
    };
  }

  const target = new T.Vector3();
  function position(obj: T.Object3D, p: Pose, factor: number) {
    obj.position.lerp(target.set(p.x, p.y, p.z), factor);
  }
  const rotation = new T.Quaternion();
  let latest: View | undefined,
    slot = 0,
    here: readonly boolean[] = [],
    previous = 0;
  function animate(time: number) {
    const s = latest;
    if (!s) return;
    const calm = options.calm();
    const factor = previous ? 1 - Math.exp((previous - time) / 42) : 1;
    const glide = previous ? 1 - Math.exp((previous - time) / 260) : 1;
    previous = time;
    s.players.forEach((p, i) => {
      const pilot = players[i];
      const bubble = bubbles[i];
      if (!pilot || !bubble) return;
      const { root, legs } = pilot;
      // The yard learns of a rival only after its first command.
      root.visible = !s.solo || here[i] === true;
      const moving = Math.hypot(root.position.x - p.x, root.position.z - p.z) > 0.05;
      position(root, p, factor);
      root.rotation.y = Math.atan2(p.dx, p.dz);
      legs.forEach((leg, j) => {
        leg.rotation.x = moving ? Math.sin(time * 0.018 + j * Math.PI) * 0.55 : 0;
      });
      bubble.visible = p.safe > 0;
      // The first quarter of a second shows the hit itself.
      const fresh = calm ? 0 : Math.max(0, (p.safe - safeTicks + 6) / 6);
      bubble.scale.setScalar(0.98 + fresh * 0.45);
      bubble.material.opacity = 0.32 + fresh * 0.4;
      root.scale.set(1 + fresh * 0.18, 1 - fresh * 0.22, 1 + fresh * 0.18);
      if (slot === i)
        marker.position.copy(root.position).y += 1.38 + (calm ? 0 : 0.06 * Math.sin(time * 0.005));
    });
    s.crates.forEach((p, i) => {
      const obj = crates[i];
      if (!obj) return;
      position(obj, p, factor);
      obj.quaternion.slerp(rotation.set(p.qx, p.qy, p.qz, p.qw), factor);
    });
    lanterns.forEach((lantern, i) => {
      const crate = crates[s.lit[i] ?? -1];
      lantern.visible = s.solo && !!crate;
      if (crate) lantern.position.copy(crate.position).y += 0.6;
    });
    balls.forEach((obj, i) => {
      const p = s.balls[i];
      obj.visible = !!p;
      if (!p) return;
      obj.material = (p.live === null ? undefined : flying[p.live]) ?? spent;
      const far = Math.hypot(obj.position.x - p.x, obj.position.y - p.y, obj.position.z - p.z) > 1.6;
      position(obj, p, far ? 1 : factor);
    });

    const me = players[slot]?.root.position;
    const own = s.players[slot];
    if (!me || !own) return;
    const goals = s.solo
      ? s.lit.flatMap(i => crates[i]?.position ?? [])
      : players.filter((_, i) => i !== slot).map(({ root }) => root.position);
    const distance = (to: T.Vector3) => Math.hypot(to.x - me.x, to.z - me.z);
    const goal = goals.reduce((a, b) => (distance(b) < distance(a) ? b : a), goals[0] ?? me);
    // Keep both the courier and the target in the picture if they fit.
    const reach = Math.max(0, span - 1.6);
    const middle = Math.max(me.x - reach, Math.min(me.x + reach, (me.x + goal.x) / 2));
    focus += (Math.max(-room, Math.min(room, middle)) - focus) * glide;
    frameCamera();
    const shown = s.solo ? s.lit.flatMap(i => s.crates[i] ?? []) : s.players.filter((_, i) => i !== slot);
    drawPath(s.restIn ? undefined : own, me, shown);
    renderer.render(scene, camera);
    options.point(s.restIn ? undefined : place(goal, s.solo ? 1.75 : 1.25, me));
  }
  renderer.setAnimationLoop(animate);
  return {
    toggle() {
      overhead = !overhead;
      resize();
      return overhead;
    },
    update({ state, slot: local, connected }: Snapshot<View>, snap = false) {
      here = connected;
      if (snap && latest === state && local === slot) return;
      // A new round puts every body in a new place.
      if (snap || !latest || state.tick <= latest.tick || state.round !== latest.round) previous = 0;
      latest = state;
      slot = local;
      if (snap) {
        animate(performance.now());
        previous = 0;
      }
    },
  };
}
