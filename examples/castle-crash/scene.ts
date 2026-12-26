import * as T from "three";
import type { Body, View } from "./game.ts";
import { type Move, stones, trajectory } from "./shared.ts";

export function createScene(canvas: HTMLCanvasElement) {
  const renderer = new T.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(1.5, devicePixelRatio));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFShadowMap;
  const scene = new T.Scene();
  const sky = new T.DataTexture(
    new Uint8Array([195, 237, 245, 255, 195, 237, 245, 255, 102, 193, 249, 255]),
    1,
    3,
  );
  sky.colorSpace = T.SRGBColorSpace;
  sky.magFilter = T.LinearFilter;
  sky.repeat.y = 1.9;
  sky.offset.y = -1.07;
  sky.needsUpdate = true;
  scene.background = sky;
  scene.fog = new T.Fog(0xc3edf5, 36, 91);
  const camera = new T.PerspectiveCamera(42, 1, 0.1, 200);
  scene.add(new T.HemisphereLight(0xfffaff, 0x98abd9, 1.8));
  const sun = new T.DirectionalLight(0xffefd1, 2.15);
  sun.position.set(-12, 22, 10);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 1024);
  Object.assign(sun.shadow.camera, { left: -17, right: 17, top: 16, bottom: -16, far: 60 });
  sun.shadow.normalBias = 0.02;
  scene.add(sun);
  const cube = new T.BoxGeometry(),
    rock = new T.DodecahedronGeometry(0.5),
    cone = new T.ConeGeometry(0.5, 1, 7),
    drum = new T.CylinderGeometry(0.5, 0.5, 1, 12);
  const materials = new Map<number, T.MeshStandardMaterial>();
  function mesh(
    parent: T.Object3D,
    geo: T.BufferGeometry,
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
      material = new T.MeshStandardMaterial({ color, flatShading: true });
      materials.set(color, material);
    }
    const m = new T.Mesh(geo, material);
    m.position.set(x, y, z);
    m.scale.set(w, h, d);
    m.castShadow = m.receiveShadow = true;
    parent.add(m);
    return m;
  }
  const sea = mesh(scene, cube, 0x1caec5, 0, -1.1, 0, 260, 0.2, 260);
  sea.castShadow = false;
  let seed = 73;
  function random() {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  }
  // Batch the highlights into one draw call.
  const ripples = new T.InstancedMesh(
    cube,
    new T.MeshBasicMaterial({ color: 0x92eeee, transparent: true, opacity: 0.55 }),
    900,
  );
  const tmp = new T.Object3D();
  for (let i = 0; i < ripples.count; i++) {
    tmp.position.set(random() * 80 - 40, -0.985, random() * 60 - 45);
    tmp.scale.set(0.12 + random() * 1.2, 0.01, 0.04 + random() * 0.12);
    tmp.updateMatrix();
    ripples.setMatrixAt(i, tmp.matrix);
  }
  scene.add(ripples);
  for (let i = 0; i < 24; i++) {
    const x = random() * 130 - 65;
    const size = 5 + random() * 13;
    mesh(scene, cone, 0x5898ae, x, -2, -35 - random() * 24, size * 2, size, size).castShadow = false;
  }
  for (let i = 0; i < 6; i++) {
    const x = i * 22 - 55,
      y = 7 + random() * 4;
    for (let j = -1; j <= 1; j++)
      mesh(scene, rock, 0xffffff, x + j * 3, y, -46, 9, j ? 3 : 6, 5).castShadow = false;
  }
  const wood = 0x844222,
    gold = 0xffac0e;
  const arms: T.Group[] = [];
  for (const sign of [-1, 1]) {
    const x = 10 * sign;
    mesh(scene, cube, 0xb47c55, x, -0.66, 0, 7.98, 1.3, 6.98);
    mesh(scene, cube, 0x83be3a, x, -0.15, 0, 8.05, 0.3, 7.05);
    for (let j = 0; j < 36; j++) {
      const side = j % 2 === 0;
      const r = 0.6 + random() * 1.4;
      const dx = side ? random() * 8 - 4 : Math.sign((j % 4) - 2) * 3.85;
      const z = side ? Math.sign((j % 4) - 1) * 3.35 : random() * 7 - 3.5;
      mesh(scene, rock, j % 3 ? 0x766f6b : 0x958771, x + dx, -0.86, z, r, r * 0.87, r);
      mesh(scene, rock, 0x77f5ea, x + dx, -1, z, r * 1.7, 0.12, r * 1.6);
    }
    for (const [dx, z, h] of [
      [3, -2, 3.7],
      [2, -1, 2.6],
      [3, 0.8, 3],
      [2.2, 2, 1.9],
    ] as const) {
      const tx = x + sign * dx;
      mesh(scene, drum, wood, tx, 0.45, z, 0.24, 0.9, 0.24);
      for (let i = 0; i < 3; i++) {
        const width = h * (0.52 - i * 0.085);
        mesh(
          scene,
          cone,
          [0x126957, 0x188456, 0x47a34b][i] ?? 0,
          tx,
          h * (0.38 + i * 0.2),
          z,
          width,
          h * 0.48,
          width,
        );
      }
    }
    for (let j = 0; j < 16; j++)
      mesh(
        scene,
        rock,
        j % 2 ? 0x529331 : 0x99c43a,
        x + sign * (1.2 + random() * 2.5),
        0.15,
        random() * 6 - 3,
        0.8,
        0.7,
        0.7,
      );
    const cx = 7 * sign;
    for (const z of [-0.5, 0.5]) {
      mesh(scene, cube, wood, cx, 0.34, z, 1.8, 0.27, 0.22);
      mesh(scene, cube, wood, cx, 0.8, z, 0.23, 1, 0.25);
      for (const dx of [-0.65, 0.65]) {
        mesh(scene, drum, 0x482a21, cx + dx, 0.31, z * 1.28, 0.62, 0.2, 0.62).rotation.x = Math.PI / 2;
        mesh(scene, drum, gold, cx + dx, 0.31, z * 1.52, 0.21, 0.08, 0.21).rotation.x = Math.PI / 2;
      }
    }
    const arm = new T.Group();
    scene.add(arm);
    arms.push(arm);
    arm.position.set(cx, 1.1, 0);
    mesh(arm, cube, 0xbf6d32, sign * 0.22, 0, 0, 1.85, 0.2, 0.25);
    mesh(arm, drum, wood, sign * 0.95, 0.15, 0, 0.88, 0.22, 0.88);
    mesh(arm, rock, 0x313745, sign * 0.95, 0.51, 0, 0.78, 0.78, 0.78);
  }
  const dots = Array.from({ length: 45 }, () => mesh(scene, rock, 0xfffbd6, 0, 0, 0, 0.16, 0.16, 0.16));
  const models: T.Group[] = [];
  function model(b: Body, index: number) {
    const g = new T.Group();
    scene.add(g);
    const team = b.side ? 0x155bdc : 0xd42432;
    if (b.kind === "crown") {
      mesh(g, drum, gold, 0, -0.14, 0, 1.24, 0.52, 1.24);
      for (let i = 0; i < 7; i++) {
        const a = (i * 2 * Math.PI) / 7;
        const x = 0.51 * Math.cos(a),
          z = 0.51 * Math.sin(a);
        mesh(g, cone, gold, x, 0.37, z, 0.49, 0.78, 0.49);
        mesh(g, rock, 0xffdc44, x, 0.76, z, 0.19, 0.19, 0.19);
        mesh(g, rock, team, x * 1.2, -0.1, z * 1.2, 0.21, 0.26, 0.21);
      }
    } else if (b.kind === "block") {
      // Choose the trim from the whole castle. A page that reloads after a collapse then draws the same one.
      const height = stones[index]?.y ?? b.y;
      const stone = [0xe6c396, 0xf3d9b4, 0xffebc5, 0xe5cdae];
      mesh(g, cube, stone[index % 4] ?? 0, 0, 0, 0, b.w - 0.025, b.h - 0.025, b.d - 0.025);
      if (b.w > 2) {
        mesh(g, cube, team, 0, -0.21, 0, 2.17, 0.19, 2.17);
        mesh(g, cube, team, 0, -0.84, 1.06, 0.75, 1.25, 0.05);
        mesh(g, cube, gold, 0, -0.85, 1.1, 0.3, 0.3, 0.05).rotation.z = Math.PI / 4;
        if (height < 5) {
          mesh(g, cone, team, 0, 0.98, 0, 2.22, 1.85, 2.22);
          mesh(g, drum, wood, 0, 2.16, 0, 0.07, 1, 0.07);
          mesh(g, cube, team, b.side ? 0.44 : -0.44, 2.38, 0, 0.88, 0.46, 0.06);
          mesh(g, rock, gold, 0, 2.71, 0, 0.16, 0.16, 0.16);
        }
      } else if (b.h === 1 && height > 1) {
        mesh(g, cube, 0x453949, 0, 0, b.d / 2, 0.16, 0.54, 0.03);
        mesh(g, cube, 0x453949, ((b.side ? -1 : 1) * b.w) / 2, 0, 0, 0.03, 0.54, 0.16);
      }
    } else mesh(g, rock, 0x252941, 0, 0, 0, b.w, b.h, b.d);
    return g;
  }
  const link = mesh(scene, cube, 0x343746, 0, 0, 0, 0.09, 0.09, 1);
  const sparks = Array.from({ length: 32 }, (_, i) =>
    mesh(scene, rock, i % 2 ? 0xff7007 : 0xffd334, 0, 0, 0, 0.3, 0.3, 0.3),
  );
  let lastTurn = -1;
  return (view: View, move: Move, top: boolean, still: boolean, blast?: Body & { tick: number }) => {
    const { bodies, elapsed, turn } = view;
    if (lastTurn !== turn) {
      // Keep the original tower trim attached to the same stones after a collapse.
      const projectile = bodies.findIndex(b => b.kind === "ball");
      for (const m of models.splice(projectile < 0 ? bodies.length : projectile)) scene.remove(m);
      lastTurn = turn;
    }
    bodies.forEach((b, i) => {
      const m = models[i] ?? model(b, i);
      models[i] = m;
      m.position.set(b.x, b.y, b.z);
      m.quaternion.set(b.qx, b.qy, b.qz, b.qw);
    });
    for (const m of models.splice(bodies.length)) scene.remove(m);
    link.visible = false;
    const tail = bodies.at(-1);
    if (tail?.kind === "anchor") {
      const ball = models.at(-2),
        anchor = models.at(-1);
      if (ball && anchor) {
        link.visible = true;
        link.position.lerpVectors(ball.position, anchor.position, 0.5);
        link.scale.z = ball.position.distanceTo(anchor.position);
        link.lookAt(anchor.position);
      }
    }
    arms.forEach((arm, i) => {
      const released = elapsed && turn % 2 !== i;
      arm.rotation.z = (i ? 1 : -1) * (released ? 1.8 : 0.38);
      const stone = arm.children.at(-1);
      if (stone) stone.visible = !released;
    });
    dots.forEach((dot, i) => {
      const p = trajectory(move, (i + 1) * 0.048);
      dot.position.set(p.x, p.y, p.z);
      dot.visible = !elapsed && view.winner === null && p.y > 0 && Math.abs(p.x) < 10.1;
    });
    sparks.forEach((spark, i) => {
      spark.visible = !!blast && elapsed >= blast.tick && elapsed < blast.tick + 15;
      if (!blast || !spark.visible) return;
      const t = (elapsed - blast.tick) / 15;
      const r = (0.3 + t * 4) * (1 + (i % 3) * 0.3);
      spark.position.set(
        blast.x + Math.cos(i * 2.4) * r,
        blast.y + (i % 5) * t * 2 - 5 * t * t,
        blast.z + Math.sin(i * 2.4) * r,
      );
      spark.scale.setScalar((1 - t) * 0.85);
    });
    const w = canvas.clientWidth,
      h = canvas.clientHeight;
    if (
      canvas.width !== Math.floor(w * renderer.getPixelRatio()) ||
      canvas.height !== Math.floor(h * renderer.getPixelRatio())
    )
      renderer.setSize(w, h, false);
    camera.aspect = w / h;
    const distance = Math.max(29, 44 / camera.aspect);
    const follow = top || still ? 0 : Math.min(1, elapsed / 28, (100 - elapsed) / 23);
    const ball = bodies.find(b => b.kind === "ball");
    const focus = ball && elapsed < 36 ? ball.x : turn % 2 ? 10 : -10;
    const target = focus * follow;
    const radius = distance * (1 - 0.55 * follow);
    if (scene.fog instanceof T.Fog) {
      scene.fog.near = radius + 7;
      scene.fog.far = radius + 62;
    }
    camera.far = radius + 175;
    const angle = top ? 1.55 : 0.32;
    camera.position.set(target, radius * Math.sin(angle) + 2, radius * Math.cos(angle));
    camera.lookAt(target, 2 + follow * 1.4, 0);
    camera.updateProjectionMatrix();
    renderer.render(scene, camera);
  };
}
