import * as T from "three";
import { type Environment, environmentAt } from "../../src/environment.ts";
import type { Snapshot } from "../../src/game.ts";
import type { Asset, Cell, Level, Placement } from "../../src/level3d.ts";
import { createPredictor } from "../../src/predict.ts";
import { applyAppearance } from "./appearance.ts";
import { blend, type Gait, newStart, samePicture, walk } from "./display.ts";
import type { State } from "./game.ts";
import { createModel } from "./gltf.ts";
import type { Segment } from "./navigation.ts";

const home = Math.PI / 8;
const elevation = 0.73;
const box = new T.BoxGeometry();
const ball = new T.SphereGeometry(0.5, 16, 12);
const crown = new T.ConeGeometry(0.5, 1, 8);
const stone = new T.DodecahedronGeometry(0.51);
const pole = new T.CylinderGeometry(0.5, 0.5, 1, 10);
const diamond = new T.OctahedronGeometry(0.5);
const ring = new T.TorusGeometry(0.48, 0.047, 6, 32);

function part(
  parent: T.Group,
  geometry: T.BufferGeometry,
  color: T.ColorRepresentation,
  x: number,
  y: number,
  z: number,
  w: number,
  h: number,
  d: number,
) {
  const mesh = new T.Mesh(
    geometry,
    new T.MeshStandardMaterial({ color, flatShading: true, side: T.DoubleSide }),
  );
  mesh.position.set(x, y, z);
  mesh.scale.set(w, h, d);
  mesh.castShadow = mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function prop(asset: Asset, seed: number) {
  const model = new T.Group();
  const color = new T.Color(asset.color);
  model.scale.set(asset.width, asset.height, asset.depth);
  // Tree colliders cover trunks. Leaves overhang nearby cells.
  if (asset.id === "pine" || asset.id === "oak") model.scale.multiply(new T.Vector3(2.55, 1, 2.55));
  if (asset.vertices.length) {
    const shape = new T.BufferGeometry();
    shape.setAttribute("position", new T.Float32BufferAttribute(asset.vertices, 3));
    shape.computeVertexNormals();
    part(model, shape, color, 0, 0, 0, 1, 1, 1);
  } else if (asset.id === "pine") {
    part(model, pole, 0x855139, 0, 0.18, 0, 0.19, 0.36, 0.19);
    for (let i = 0; i < 3; i++) {
      const width = 1 - i * 0.19;
      part(
        model,
        crown,
        color.clone().multiplyScalar(0.65 + i * 0.34),
        0,
        0.4 + i * 0.19,
        0,
        width,
        0.44,
        width,
      ).rotation.y = seed + i * 0.4;
    }
  } else if (asset.id === "oak") {
    part(model, pole, 0x825639, 0, 0.24, 0, 0.16, 0.48, 0.16);
    part(model, stone, color, 0, 0.72, 0, 0.82, 0.58, 0.85).rotation.y = seed;
    part(model, stone, color.clone().multiplyScalar(0.8), -0.22, 0.55, 0.08, 0.57, 0.45, 0.62);
    part(model, stone, color.clone().multiplyScalar(1.18), 0.22, 0.6, -0.08, 0.56, 0.5, 0.68);
  } else if (asset.id === "rock") {
    part(model, stone, color, -0.06, 0.4, 0, 0.86, 1.19, 0.96).rotation.y = seed;
    part(model, stone, color.clone().multiplyScalar(0.75), 0.3, 0.18, 0.22, 0.46, 0.52, 0.51);
  } else {
    part(model, box, color.clone().multiplyScalar(0.6), 0, 0.5, 0, 0.94, 0.94, 0.94);
    for (const side of [-1, 1]) {
      for (const end of [-1, 1]) {
        part(model, box, color, side * 0.43, 0.5, end * 0.43, 0.14, 1, 0.14);
        part(model, box, color, 0, 0.5 + side * 0.43, end * 0.43, 1, 0.14, 0.14);
        part(model, box, color, end * 0.43, 0.5 + side * 0.43, 0, 0.14, 0.14, 1);
      }
      part(model, box, color, 0, 0.5, side * 0.472, 0.125, 1.12, 0.05).rotation.z = 0.785;
      part(model, box, color, side * 0.472, 0.5, 0, 0.05, 1.12, 0.125).rotation.x = 0.785;
    }
    part(model, box, color, 0, 0.972, 0, 0.125, 0.05, 1.12).rotation.y = 0.785;
  }
  return model;
}

const channels = [0x14cee5, 0xff7335, 0xb088ff, 0xff5e97, 0x49e577, 0xffcc20, 0x5084ff, 0xf2ede5];

function channelTag(label: string, color: number) {
  const canvas = document.createElement("canvas");
  canvas.width = 128;
  canvas.height = 88;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Studio needs Canvas 2D for channel labels");
  ctx.beginPath();
  ctx.roundRect(3, 3, 122, 82, 28);
  ctx.fillStyle = new T.Color(color).getStyle();
  ctx.fill();
  ctx.lineWidth = 6;
  ctx.strokeStyle = ctx.fillStyle = "#1d253c";
  ctx.stroke();
  ctx.font = "bold 62px sans-serif";
  ctx.textAlign = "center";
  ctx.fillText(label, 64, 66);
  const map = new T.CanvasTexture(canvas);
  map.colorSpace = T.SRGBColorSpace;
  const sprite = new T.Sprite(new T.SpriteMaterial({ map }));
  sprite.scale.set(1.04, 0.715, 1);
  return sprite;
}

export function instance(object: Placement, asset: Asset, models: ReturnType<typeof createModel>[]) {
  const group = new T.Group();
  const { role, channel = 1 } = object;
  const { width, height, depth } = asset;
  const color = channels[channel - 1] ?? 0xffffff;
  const plate = role === "switch" || role === "trigger" || role === "lift";
  const sphere = role === "dynamic" && object.shape === "ball";
  const size = Math.min(width, depth);
  const pivot = sphere ? new T.Group() : undefined;
  group.rotation.y = sphere ? 0 : T.MathUtils.degToRad(object.rotation ?? 0);
  group.scale.setScalar(object.scale ?? 1);
  const restYaw = group.rotation.y;
  const deck = object.joint === "suspension";
  if (deck) {
    part(group, box, asset.color, 0, -0.08, 0, width, 0.16, depth);
  } else if (plate) {
    part(group, box, 0x344461, 0, -0.05, 0, width, 0.18, depth);
  } else if (pivot) {
    pivot.position.y = size / 2;
    group.add(pivot);
    part(pivot, ball, asset.color, 0, 0, 0, size, size, size);
  } else if (asset.gltf) {
    const model = createModel(asset);
    models.push(model);
    group.add(model.group);
  } else {
    group.add(prop(asset, object.x * 0.67 + object.z * 0.19));
  }
  if (role === "dynamic") {
    const band = sphere ? size : Math.hypot(width, depth);
    part(pivot ?? group, ring, 0xffeeb0, 0, sphere ? 0 : 0.09, 0, band, band, band).rotation.x = Math.PI / 2;
  } else if (role === "objective") {
    part(group, diamond, 0xffc500, 0, height + 0.48, 0, 0.58, 0.86, 0.58).material.emissive.set(0x976a00);
  }
  const lamp = plate
    ? part(group, role === "trigger" ? pole : box, color, 0, 0.06, 0, width * 0.86, 0.07, depth * 0.86)
    : undefined;
  if (plate || role === "door") {
    const tag = channelTag(role.charAt(0).toUpperCase() + channel, color);
    tag.position.y = (plate ? 0.15 : height) + 0.5 / (object.scale ?? 1);
    tag.scale.divideScalar(object.scale ?? 1);
    group.add(tag);
  }
  function update(point: State["objects"][number] | undefined, ground: number) {
    group.rotation.y = restYaw + (point?.yaw ?? 0);
    group.visible =
      !(point?.broken && !object.joint) && !(point?.active && (role === "door" || role === "objective"));
    const y = ground + (role === "dynamic" ? (object.elevation ?? 0) : 0);
    group.position.set(point?.x ?? object.x, point?.y ?? y, point?.z ?? object.z);
    if (pivot) {
      pivot.rotation.x = point?.rollX ?? 0;
      pivot.rotation.z = point?.rollZ ?? 0;
    }
    if (lamp) {
      lamp.material.emissive.set(point?.active ? 0x35ed68 : 0x000000);
      lamp.position.y = point?.pressed ? 0.025 : 0.06;
    }
  }
  return { group, update };
}

function explorer(color: number) {
  const model = new T.Group();
  part(model, box, color, 0, 0.48, 0, 0.55, 0.52, 0.4);
  part(model, box, 0xffcc95, 0, 0.92, 0, 0.59, 0.53, 0.51);
  part(model, pole, color, 0, 1.2, 0, 0.79, 0.15, 0.79);
  part(model, pole, color, 0, 1.32, 0, 0.58, 0.19, 0.58);
  part(model, box, 0x945739, 0, 0.55, -0.26, 0.46, 0.43, 0.22);
  const boots: T.Group[] = [];
  for (const side of [-1, 1]) {
    // Each boot swings about its top edge, under the body.
    const boot = new T.Group();
    boot.position.set(side * 0.16, 0.28, 0.04);
    part(boot, box, 0x393043, 0, -0.14, 0, 0.21, 0.28, 0.31);
    model.add(boot);
    boots.push(boot);
    part(model, box, 0xffcc95, side * 0.33, 0.49, 0, 0.14, 0.33, 0.2);
    part(model, box, 0x301c23, side * 0.135, 0.93, 0.26, 0.064, 0.098, 0.025);
  }
  let gait: Gait | undefined;
  function pose(yaw: number, swing: number) {
    model.rotation.y = yaw;
    boots.forEach((boot, i) => {
      boot.rotation.x = i ? swing : -swing;
    });
  }
  return {
    model,
    /** Look at the camera until the first step. */
    face(angle: number, reset = false) {
      if (reset) gait = undefined;
      if (!gait) pose(angle, 0);
    },
    /** Follow one drawn step. Return true while the explorer walks or turns. */
    step(dx: number, dz: number, seconds: number, still: boolean) {
      if (!gait && !dx && !dz) return false;
      const yaw = model.rotation.y;
      gait = walk(gait ?? { yaw, heading: yaw, phase: 0, pace: 0 }, dx, dz, seconds, still);
      pose(gait.yaw, Math.sin(gait.phase) * gait.pace * 0.7);
      return gait.pace > 0 || gait.yaw !== gait.heading;
    },
  };
}

type Explorer = ReturnType<typeof explorer>;

function flag(color: number) {
  const model = new T.Group();
  part(model, ring, color, 0, 0.065, 0, 1, 1, 1).rotation.x = Math.PI / 2;
  part(model, pole, 0xfef3d9, 0, 0.8, 0, 0.095, 1.6, 0.095);
  part(model, stone, 0xffcc55, 0, 1.63, 0, 0.21, 0.21, 0.21);
  part(model, box, color, 0.41, 1.2, 0, 0.79, 0.55, 0.08);
  part(model, box, 0xffffff, 0.4, 1.2, 0.046, 0.2, 0.2, 0.015).rotation.z = Math.PI / 4;
  return model;
}

function crystal() {
  const gem = new T.Group();
  const jewel = part(gem, diamond, 0xffc500, 0, 0.78, 0, 0.78, 1.21, 0.78);
  jewel.material.emissive.set(0x976a00);
  jewel.rotation.y = 0.55;
  part(gem, diamond, 0xfff6b4, 0.29, 1.16, 0.12, 0.16, 0.39, 0.16);
  return gem;
}

function terrain(heights: readonly (readonly number[])[]) {
  const positions: number[] = [],
    colors: number[] = [],
    lines: number[] = [];
  function quad(a: number[], b: number[], c: number[], d: number[], color: number, tone: number) {
    positions.push(...a, ...c, ...b, ...b, ...c, ...d);
    const rgb = new T.Color(color).multiplyScalar(tone);
    for (let i = 0; i < 6; i++) colors.push(rgb.r, rgb.g, rgb.b);
  }
  function point(x: number, z: number) {
    return [x, heights[z]?.[x] ?? 0, z];
  }
  function meadow(x: number, y: number, z: number, flowers: boolean) {
    for (const sign of [-1, 1]) {
      const u = x + sign * 0.063;
      const tip = [u + sign * 0.095, y + 0.2 + sign * 0.045, z];
      quad([u - 0.06, y - 0.04, z], [u + 0.06, y - 0.04, z], tip, tip, 0x529636, 0.97);
      if (flowers) {
        const top = y + 0.23 + sign * 0.045;
        const center = u + sign * 0.095;
        quad(
          [center - 0.086, top, z - 0.08],
          [center + 0.086, top, z - 0.08],
          [center - 0.086, top, z + 0.08],
          [center + 0.086, top, z + 0.08],
          0xfff7e6,
          1.1,
        );
      }
    }
  }
  function coast(x: number, z: number, u: number, v: number) {
    const first = point(x, z),
      last = point(u, v);
    const seed = ((x * 157 + z * 47) % 37) / 37;
    const band = -0.52 - seed * 0.33;
    const a = [x, (first[1] ?? 0) - 0.23, z],
      b = [u, (last[1] ?? 0) - 0.23, v];
    quad(first, last, a, b, 0x699c46, 0.9 + 0.15 * seed);
    quad(a, b, [x, band, z], [u, band, v], 0xc28554, 0.89 + 0.22 * seed);
    quad([x, band, z], [u, band, v], [x, -1.35, z], [u, -1.35, v], 0x855243, 0.86 + 0.26 * seed);
  }
  // Match the diagonal of each triangle pair in world3d.
  for (let z = 0; z <= 16; z++) {
    for (let x = 0; x <= 20; x++) {
      const a = point(x, z),
        b = point(x + 1, z),
        c = point(x, z + 1);
      if (x < 20 && z < 16) {
        const seed = ((x * 157 + z * 47 + x * z * 23) % 37) / 37;
        quad(a, b, c, point(x + 1, z + 1), 0x91c96a, 0.95 + 0.09 * seed);
        if (seed < 0.22) {
          const y = (a[1] ?? 0) * 0.3 + (b[1] ?? 0) * 0.35 + (c[1] ?? 0) * 0.35;
          meadow(x + 0.35, y, z + 0.35, seed < 0.065);
        }
      }
      if (x < 20) lines.push(...a, ...b);
      if (z < 16) lines.push(...a, ...c);
      if ((x === 0 || x === 20) && z < 16) coast(x, z, x, z + 1);
      if ((z === 0 || z === 16) && x < 20) coast(x, z, x + 1, z);
    }
  }
  const surface = new T.BufferGeometry();
  surface.setAttribute("position", new T.Float32BufferAttribute(positions, 3));
  surface.setAttribute("color", new T.Float32BufferAttribute(colors, 3));
  surface.computeVertexNormals();
  const land = new T.Mesh(surface, new T.MeshStandardMaterial({ vertexColors: true, side: T.DoubleSide }));
  land.receiveShadow = land.castShadow = true;
  const geometry = new T.BufferGeometry();
  geometry.setAttribute("position", new T.Float32BufferAttribute(lines, 3));
  const grid = new T.LineSegments(
    geometry,
    new T.LineBasicMaterial({ color: 0x255d40, opacity: 0.23, transparent: true }),
  );
  grid.position.y = 0.015;
  return { land, grid };
}

function marker(color: number, order = 3) {
  const group = new T.Group();
  for (const sign of [-1, 1]) {
    for (const turn of [false, true]) {
      const line = new T.Mesh(box, new T.MeshBasicMaterial({ color, depthTest: false, transparent: true }));
      line.scale.set(turn ? 0.075 : 1.07, 0.035, turn ? 1.07 : 0.075);
      line.position.set(turn ? sign * 0.5 : 0, 0, turn ? 0 : sign * 0.5);
      line.renderOrder = order;
      group.add(line);
    }
  }
  group.visible = false;
  return group;
}

/** One square for each cell of a brush, in one draw. */
function patch() {
  const mesh = new T.Mesh(
    new T.BufferGeometry(),
    new T.MeshBasicMaterial({
      color: 0xffb52e,
      opacity: 0.45,
      transparent: true,
      depthTest: false,
      side: T.DoubleSide,
    }),
  );
  mesh.renderOrder = 3;
  mesh.frustumCulled = false;
  mesh.visible = false;
  return {
    mesh,
    show(cells: Cell[], heights: readonly (readonly number[])[]) {
      const corners = cells.flatMap(({ x, z }) => {
        // Follow the slope between the vertices, and stop at the edge of the map.
        const at = (right: number, down: number) => {
          const u = Math.max(0, Math.min(20, x + right * 0.46));
          const v = Math.max(0, Math.min(16, z + down * 0.46));
          const i = Math.floor(u);
          const j = Math.floor(v);
          const row = (z: number) => {
            const y = heights[z]?.[i] ?? 0;
            return y + ((heights[z]?.[i + 1] ?? y) - y) * (u - i);
          };
          const y = row(j);
          return [u, y + ((v > j ? row(j + 1) : y) - y) * (v - j) + 0.03, v];
        };
        return [at(-1, -1), at(-1, 1), at(1, -1), at(1, -1), at(-1, 1), at(1, 1)].flat();
      });
      mesh.geometry.dispose();
      mesh.geometry = new T.BufferGeometry();
      mesh.geometry.setAttribute("position", new T.Float32BufferAttribute(corners, 3));
      mesh.visible = !!cells.length;
    },
  };
}

function sea(scene: T.Scene) {
  const shadow = new T.Mesh(
    new T.PlaneGeometry(120, 120),
    new T.ShadowMaterial({ color: 0x377e95, opacity: 0.29 }),
  );
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = -1.36;
  shadow.receiveShadow = true;
  scene.add(shadow);
  const ripples = new T.InstancedMesh(
    box,
    new T.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.51 }),
    190,
  );
  const matrix = new T.Matrix4();
  for (let i = 0; i < ripples.count; i++) {
    const x = ((i * 43) % 191) * 0.27 - 16,
      z = ((i * i * 31) % 193) * 0.22 - 13;
    matrix.makeScale(0.22 + (i % 6) * 0.12, 0.015, 0.093).setPosition(x, -1.34, z);
    ripples.setMatrixAt(i, matrix);
  }
  scene.add(ripples);
}

export function createViewport(canvas: HTMLCanvasElement) {
  const renderer = new T.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFShadowMap;
  canvas.style.background = "linear-gradient(#cbe9f1, #9ad9e4)";
  const scene = new T.Scene();
  sea(scene);
  const camera = new T.OrthographicCamera(-1, 1, 1, -1, 0.1, 100);
  const sun = new T.DirectionalLight(0xfff2d5, 2.25);
  sun.position.set(-2, 21, 15);
  sun.target.position.set(10, 0, 8);
  sun.castShadow = true;
  Object.assign(sun.shadow.camera, { left: -15, right: 15, top: 15, bottom: -15, far: 50 });
  sun.shadow.mapSize.set(1024, 1024);
  sun.shadow.normalBias = 0.035;
  sun.shadow.bias = -0.0002;
  scene.add(sun, sun.target, new T.HemisphereLight(0xf6fbff, 0xffdecb, 1.82));
  const selection = marker(0x005cff),
    hover = marker(0xffffff);
  const map = new T.Group();
  const fragments = new T.Group();
  scene.add(fragments);
  const chips = Array.from({ length: 32 }, () => part(fragments, stone, 0xffac42, 0, 0, 0, 0.18, 0.18, 0.18));
  let links: ((state?: State) => void)[] = [];
  const peers = new T.Group();
  const warnings = new T.Group();
  const models: ReturnType<typeof createModel>[] = [];
  let instances: ReturnType<typeof instance>[] = [];
  let particles: ReturnType<typeof applyAppearance>;
  const poses = document.createElement("div");
  poses.className = "poses";
  poses.style.cssText =
    "position:absolute;left:50%;transform:translateX(-50%);top:70px;background:#fffffff2;padding:8px 12px;border-radius:12px;color:#173d35;display:flex;align-items:center;gap:10px;font:14px system-ui;max-width:95%;flex-wrap:wrap";
  poses.innerHTML =
    '<label>Speed <input type="range" min="0" max="2" step="0.05" value="0" style="width:100px;vertical-align:middle"></label><label><input type="checkbox"> Reach</label><button type="button" style="width:auto;height:auto;padding:6px;font:inherit">Ragdoll</button>';
  const speed = poses.querySelector("input") as HTMLInputElement;
  const reach = poses.querySelector('input[type="checkbox"]') as HTMLInputElement;
  const toggle = poses.querySelector("button") as HTMLButtonElement;
  speed.onkeydown = e => {
    if (e.key.startsWith("Arrow")) e.stopPropagation();
  };
  // Movement keys do nothing while a field has focus. Give them back after a pointer uses one.
  poses.onclick = e => {
    if (e.detail && document.activeElement instanceof HTMLInputElement) document.activeElement.blur();
  };
  let fallen = false;
  function fall(value: boolean) {
    fallen = value;
    toggle.textContent = value ? "Recover" : "Ragdoll";
    speed.disabled = reach.disabled = value;
  }
  toggle.onclick = () => fall(!fallen);
  // Smoothing only. The game rules decide where everything moves. They step every 50 ms.
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  const display = createPredictor<State, never>({ tickMs: 50, blend });
  let drawn: State | undefined;
  let animation = 0;
  let previous = 0;
  // The only frame loop. It ends when the picture shows the latest snapshot and no effect needs another frame.
  function animate(now: number) {
    animation = 0;
    const delta = Math.max(0, Math.min(0.1, (now - previous) / 1000));
    previous = now;
    const state = still.matches ? display.latest?.state : display.view(now);
    const moves = !!state && advance(state, delta);
    particles?.update(delta);
    for (const model of models) model.update(delta, speed.valueAsNumber, reach.checked, fallen);
    render();
    if (moves || particles || models.length) wake();
  }
  function wake() {
    animation ||= requestAnimationFrame(animate);
  }
  function advance(state: State, delta: number) {
    const last = drawn;
    drawn = state;
    if (!last || !samePicture(last, state)) pose(state);
    let moves = false;
    const step = (body: Explorer, from?: Cell, to?: Cell) => {
      if (from && to && body.step(to.x - from.x, to.z - from.z, delta, still.matches)) moves = true;
    };
    players.forEach((player, i) => {
      step(player, last?.players[i], state.players[i]);
    });
    step(npc, last?.npc, state.npc);
    const latest = display.latest?.state;
    return moves || (!!latest && !samePicture(state, latest));
  }
  const colors = [0x276aff, 0xff5436];
  const players = colors.map(explorer);
  const flags = colors.map(flag);
  const npc = explorer(0x8e37d6);
  const bodies = [npc, ...players];
  const tags: T.Sprite[] = [];
  const area = patch();
  scene.add(map, peers, selection, hover, area.mesh, ...bodies.map(body => body.model), ...flags);
  let surface: ReturnType<typeof terrain>;
  // The terrain before an open stroke. The pointer keeps its cell while the ground under it moves.
  let origin: ReturnType<typeof terrain> | undefined;
  let heights: readonly (readonly number[])[] = [];
  let gems: T.Group[] = [];
  let angle = home,
    magnification = 1;
  let editing = true,
    visibleGrid = true;
  let level: Level, selected: Cell | undefined;

  let observer: ((gl: WebGL2RenderingContext, draw: () => number) => void) | undefined;
  function render() {
    if (observer)
      observer(renderer.getContext() as WebGL2RenderingContext, () => {
        renderer.render(scene, camera);
        return renderer.info.render.calls;
      });
    else renderer.render(scene, camera);
  }
  function frame() {
    const { clientWidth: w, clientHeight: h } = canvas;
    if (!w || !h) return;
    if (!renderer.getSize(new T.Vector2()).equals(new T.Vector2(w, h))) renderer.setSize(w, h, false);
    const s = Math.sin(angle),
      c = Math.cos(angle);
    const width = 20 * Math.abs(c) + 16 * Math.abs(s);
    const depth = 16 * Math.abs(c) + 20 * Math.abs(s);
    const scale =
      Math.max((width + 3) / w, (depth * Math.sin(elevation) + 4) / Math.max(h * 0.76, h - 112)) /
      magnification;
    hover.visible = false;
    camera.left = (-w * scale) / 2;
    camera.right = (w * scale) / 2;
    camera.top = (h * scale) / 2;
    camera.bottom = (-h * scale) / 2;
    camera.position.set(10 + 35 * s, 0.45 + 35 * Math.tan(elevation), 8 + 35 * c);
    camera.lookAt(10, 0.45, 8);
    camera.updateProjectionMatrix();
    for (const flag of flags) flag.rotation.y = angle;
    for (const body of bodies) body.face(angle);
    render();
  }
  function place(group: T.Group, cell?: Cell) {
    group.visible = !!cell;
    if (cell) group.position.set(cell.x, level.heights[cell.z]?.[cell.x] ?? 0, cell.z);
  }
  let sky: Environment | undefined;
  function effects(next?: Environment) {
    const prior = particles;
    sky = next;
    particles = applyAppearance(
      scene,
      sun,
      renderer,
      level.appearance,
      still.matches,
      level.heights,
      sky,
      prior,
    );
    if (particles !== prior) prior?.dispose();
    if (models.length || particles) wake();
  }
  /** Forget the way to the last picture. The next one starts with every explorer at rest. */
  function restart() {
    display.reset();
    drawn = undefined;
    for (const body of bodies) body.face(angle, true);
  }
  /** Leave the match and draw the level for the editor. */
  function edit() {
    restart();
    pose();
    // A pending frame draws this pose too.
    if (!animation) render();
  }
  function pose(state?: State) {
    const current = state?.environment;
    if (
      current &&
      (current.phase !== sky?.phase ||
        current.weather !== sky.weather ||
        current.season !== sky.season ||
        current.wind.west !== sky.wind.west ||
        current.wind.east !== sky.wind.east)
    )
      effects(current);
    editing = !state;
    area.mesh.visible = false;
    surface.grid.visible = editing && visibleGrid;
    hover.visible = false;
    place(selection, editing ? selected : undefined);
    peers.visible = editing;
    if (state?.npc) {
      npc.model.visible = true;
      npc.model.position.set(state.npc.x, state.npc.y, state.npc.z);
    } else place(npc.model, level.npc);
    level.objects.forEach((object, i) => {
      instances[i]?.update(state?.objects[i], level.heights[object.z]?.[object.x] ?? 0);
    });
    for (const update of links) update(state);
    chips.forEach((chip, i) => {
      const burst = state?.debris?.[Math.floor(i / 4)];
      chip.visible = !!burst;
      if (!burst) return;
      const t = burst.age / 20;
      chip.position.set(
        burst.x + (i % 2 ? 1 : -1) * t,
        burst.y + 0.2 + t * (3.5 - 5 * t),
        burst.z + (i % 4 < 2 ? 1 : -1) * t,
      );
      chip.rotation.set(t * 6, i, t * 4);
    });
    flags.forEach((flag, i) => {
      flag.visible = editing && !!level.spawns[i];
    });
    players.forEach(({ model }, i) => {
      const point = state?.players[i];
      model.visible = !!point;
      if (point) model.position.set(point.x, point.y, point.z);
    });
    gems.forEach((gem, i) => {
      gem.visible = !state?.collected[i];
    });
  }
  function dispose(node: T.Object3D) {
    if (node instanceof T.Sprite) {
      node.material.map?.dispose();
      node.material.dispose();
    }
    if (node instanceof T.Mesh || node instanceof T.LineSegments) {
      node.material.dispose();
      if (![box, ball, crown, stone, pole, diamond, ring].includes(node.geometry)) node.geometry.dispose();
    }
  }
  function stopEffects() {
    poses.remove();
    cancelAnimationFrame(animation);
    animation = 0;
    particles?.dispose();
    particles = undefined;
  }
  function show(next: Level, cell?: Cell, exits: Cell[] = [], segments: Segment[] = []) {
    level = next;
    selected = cell;
    for (const model of models) {
      model.group.removeFromParent();
      model.dispose();
    }
    models.length = 0;
    poses.remove();
    fall(false);
    speed.value = "0";
    reach.checked = false;
    peers.traverse(dispose);
    peers.clear();
    warnings.clear();
    peers.add(warnings);
    for (const { from, to, path } of segments) {
      const color = path.length ? 0x00706b : 0xe12246;
      const stop = marker(color);
      place(stop, to);
      peers.add(stop);
      const points = path.length ? path : [from, to];
      const position = ({ x, z }: Cell) => new T.Vector3(x, (level.heights[z]?.[x] ?? 0) + 0.08, z);
      for (let i = 1; i < points.length; i++) {
        const a = points[i - 1],
          b = points[i];
        if (!a || !b) continue;
        const start = position(a),
          end = position(b);
        const bar = new T.Mesh(box, new T.MeshBasicMaterial({ color, depthTest: false, transparent: true }));
        bar.scale.set(0.13, 0.07, start.distanceTo(end) + 0.05);
        bar.position.lerpVectors(start, end, 0.5);
        bar.lookAt(end);
        bar.renderOrder = path.length ? 1 : 2;
        peers.add(bar);
      }
    }
    map.traverse(dispose);
    map.clear();
    if (origin) for (const part of [origin.land, origin.grid]) dispose(part);
    origin = undefined;
    heights = level.heights;
    surface = terrain(heights);
    map.add(surface.land, surface.grid);
    function add(model: T.Group, cell: Cell) {
      place(model, cell);
      model.userData.cell = cell;
      map.add(model);
      return model;
    }
    const group = level.objects.find(o => o.x === cell?.x && o.z === cell.z)?.group;
    instances = level.objects.map(object => {
      const asset = level.assets.find(a => a.id === object.asset);
      if (!asset) throw new Error(`Missing asset ${object.asset}`);
      const item = instance(object, asset, models);
      add(item.group, object);
      if (group && object.group === group && (object.x !== cell?.x || object.z !== cell.z)) {
        const peer = marker(0x62edff);
        place(peer, object);
        peers.add(peer);
      }
      return item;
    });
    for (const model of models)
      void model.ready.then(() => {
        if (!animation || !model.rig || !models.includes(model)) return;
        if (reach.parentElement) reach.parentElement.hidden = !models.some(m => m.rig?.canReach);
        if (!poses.isConnected) canvas.after(poses);
      });
    links = [];
    level.objects.forEach((object, i) => {
      const item = instances[i];
      if (!object.joint || !item) return;
      const offset = new T.Vector3(object.anchorX, 0, object.anchorZ).applyQuaternion(item.group.quaternion);
      const x = object.x + Math.round(offset.x),
        z = object.z + Math.round(offset.z);
      const support = level.objects.find(o => o.x === x && o.z === z);
      const asset = level.assets.find(a => a.id === support?.asset);
      const high = (level.heights[z]?.[x] ?? 0) + (asset?.height ?? 1) * (support?.scale ?? 1);
      const mount = new T.Group();
      map.add(mount);
      const pin = (size: number) => {
        const mesh = part(mount, ball, 0x00ede4, 0, 0, 0, size, size, size);
        mesh.material.emissive.set(0x008688);
        return mesh;
      };
      const a = pin(0.37),
        b = pin(0.32);
      const bar = part(mount, box, 0x004b64, 0, 0, 0, 0.09, 0.09, 1);
      const height =
        object.joint === "suspension"
          ? 0.1
          : (level.assets.find(o => o.id === object.asset)?.height ?? 1) * (object.scale ?? 1) + 0.1;
      a.position.set(x, high + 0.1, z);
      mount.traverse(node => {
        node.raycast = () => {};
      });
      links.push(state => {
        mount.visible = !state?.objects[i]?.broken;
        b.position.copy(item.group.position);
        b.position.y += height;
        bar.position.lerpVectors(a.position, b.position, 0.5);
        bar.scale.z = a.position.distanceTo(b.position);
        bar.lookAt(a.position);
      });
    });
    stopEffects();
    effects(next.environment ? environmentAt(next.environment, 0) : undefined);
    for (const exit of exits) {
      const portal = add(new T.Group(), exit);
      for (const side of [-1, 1]) part(portal, box, 0x6939ad, side * 0.48, 0.85, 0, 0.15, 1.7, 0.22);
      part(portal, box, 0xbe8bff, 0, 1.7, 0, 1.13, 0.2, 0.24);
      part(portal, ring, 0xf5bbff, 0, 0.1, 0, 1, 1, 1).rotation.x = Math.PI / 2;
    }
    gems = level.gems.map(g => add(crystal(), g));
    flags.forEach((flag, i) => {
      place(flag, level.spawns[i]);
      flag.userData.cell = level.spawns[i];
    });
    edit();
  }
  /** Draw other heights without the rest of the level, or restore the heights of the level. */
  function sculpt(next?: readonly (readonly number[])[]) {
    if (!next && !origin) return;
    map.remove(surface.land, surface.grid);
    if (origin) for (const part of [surface.land, surface.grid]) dispose(part);
    else origin = surface;
    heights = next ?? level.heights;
    surface = next ? terrain(next) : origin;
    if (!next) origin = undefined;
    surface.grid.visible = editing && visibleGrid;
    map.add(surface.land, surface.grid);
    wake();
  }
  const ray = new T.Raycaster();
  /** Find the cell under the pointer. Ground ignores the objects in front of the terrain. */
  function pick(event: Pick<MouseEvent, "clientX" | "clientY">, ground = false): Cell | undefined {
    if (!editing || !level) return;
    const bounds = canvas.getBoundingClientRect();
    ray.setFromCamera(
      new T.Vector2(
        (2 * (event.clientX - bounds.left)) / bounds.width - 1,
        1 - (2 * (event.clientY - bounds.top)) / bounds.height,
      ),
      camera,
    );
    const hit = ground
      ? ray.intersectObject((origin ?? surface).land)[0]
      : ray.intersectObjects([map, ...flags]).find(hit => hit.object !== surface.grid);
    if (!hit) return;
    // Imported scenes may nest meshes under several transform nodes.
    for (let node = hit.object.parent; node; node = node.parent) {
      if (node.parent !== map && node.parent !== scene) continue;
      const cell = node.userData.cell;
      if (cell) return { x: cell.x, z: cell.z };
    }
    const x = Math.round(hit.point.x),
      z = Math.round(hit.point.z);
    if (x >= 0 && x <= 20 && z >= 0 && z <= 16) return { x, z };
  }
  new ResizeObserver(frame).observe(canvas);
  // A restored WebGL context starts empty, and the editor draws only after a change.
  canvas.addEventListener("webglcontextrestored", render);
  frame();
  return {
    observeRender(next?: typeof observer) {
      observer = next;
    },
    show,
    stopEffects,
    warn(cells: Cell[]) {
      warnings.traverse(dispose);
      warnings.clear();
      for (const cell of cells) {
        const outline = marker(0xff2351, 4);
        place(outline, cell);
        warnings.add(outline);
      }
      render();
    },
    /** Name the explorers in a match with both players on one screen. */
    labels(visible: boolean) {
      if (visible && !tags.length)
        players.forEach(({ model }, i) => {
          const tag = channelTag("P" + (i + 1), colors[i] ?? 0xffffff);
          tag.position.y = 1.95;
          model.add(tag);
          tags.push(tag);
        });
      for (const tag of tags) tag.visible = visible;
    },
    ready: () => Promise.all(models.map(model => model.ready)),
    pick,
    sculpt,
    /** Mark the cell under the pointer, or every cell of a brush. */
    highlight(cell?: Cell, cells?: Cell[]) {
      if (cells || area.mesh.visible) {
        hover.visible = false;
        area.show(cells ?? [], heights);
        wake();
        if (cells) return;
      }
      if (cell && hover.visible && hover.position.x === cell.x && hover.position.z === cell.z) return;
      if (!cell && !hover.visible) return;
      place(hover, cell);
      render();
    },
    edit,
    /** Draw this snapshot and the way to it. Call show() first when the level changes. */
    receive(snapshot: Snapshot<State>) {
      if (display.latest && newStart(display.latest, snapshot)) restart();
      display.receive(snapshot, performance.now());
      if (!drawn || !samePicture(drawn, snapshot.state)) wake();
    },
    grid(visible: boolean) {
      visibleGrid = visible;
      surface.grid.visible = visible && editing;
      render();
    },
    rotate(direction: number) {
      angle += (direction * Math.PI) / 4;
      frame();
    },
    zoom(delta: number) {
      magnification = T.MathUtils.clamp(magnification * 1.18 ** delta, 0.55, 3);
      frame();
    },
    fit() {
      angle = home;
      magnification = 1;
      frame();
    },
  };
}
