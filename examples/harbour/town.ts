import * as T from "three";
import { harbour, rocks } from "./game.ts";

const box = new T.BoxGeometry();
const cone = new T.ConeGeometry(1, 1, 7);
const roof = new T.ConeGeometry(Math.SQRT1_2, 1, 4).rotateY(Math.PI / 4);
const drum = new T.CylinderGeometry(1, 1, 1, 10);
const stone = new T.DodecahedronGeometry();
/** Half of the opening to the sea, as an angle at the east end. */
const mouth = 0.45;

/** A point outside the harbour line by `out` metres, where `t` goes once around from the north side of the mouth. */
function quayside(t: number, out: number) {
  const { length, radius } = harbour;
  const arc = Math.PI / 2 - mouth;
  const parts = [arc * radius, 2 * length, Math.PI * radius, 2 * length, arc * radius];
  let left = t * parts.reduce((sum, part) => sum + part, 0);
  const r = radius + out;
  const bend = (x: number, angle: number) => ({ x: x + r * Math.cos(angle), z: r * Math.sin(angle), angle });
  for (const [i, part] of parts.entries()) {
    if (left > part && i < 4) {
      left -= part;
      continue;
    }
    if (i === 0) return bend(length, mouth + left / radius);
    if (i === 1) return { x: length - left, z: r, angle: Math.PI / 2 };
    if (i === 2) return bend(-length, Math.PI / 2 + left / radius);
    if (i === 3) return { x: left - length, z: -r, angle: -Math.PI / 2 };
    return bend(length, left / radius - Math.PI / 2);
  }
  throw new Error("Unreachable");
}

/** Everything that never moves. One batch for each shape keeps the number of draw calls low. */
export function createTown() {
  const root = new T.Group();
  const batches = new Map<T.BufferGeometry, { matrix: T.Matrix4; color: T.Color }[]>();
  const spot = new T.Object3D();
  let seed = 77;
  function random() {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  }
  function place(
    shape: T.BufferGeometry,
    color: number,
    [x, y, z]: readonly [number, number, number],
    [w, h, d]: readonly [number, number, number],
    turn = 0,
  ) {
    spot.position.set(x, y, z);
    spot.rotation.set(0, turn, 0);
    spot.scale.set(w, h, d);
    spot.updateMatrix();
    const batch = batches.get(shape) ?? [];
    batch.push({ matrix: spot.matrix.clone(), color: new T.Color(color) });
    batches.set(shape, batch);
  }

  // The quay is one plate with the harbour and the channel to the sea cut out.
  const steps = 72;
  const edge = Array.from({ length: steps + 1 }, (_, i) => quayside(i / steps, 0));
  const corners = [
    [96, -13],
    [96, -84],
    [-84, -84],
    [-84, 84],
    [96, 84],
    [96, 13],
  ] as const;
  const shape = new T.Shape([
    ...edge.map(({ x, z }) => new T.Vector2(x, z)),
    ...corners.map(([x, z]) => new T.Vector2(x, z)),
  ]);
  const plate = new T.Mesh(new T.ExtrudeGeometry(shape, { depth: 2.4, bevelEnabled: false }), [
    new T.MeshLambertMaterial({ color: 0xdcc39a }),
    new T.MeshLambertMaterial({ color: 0x9c7f6b }),
  ]);
  // The shape lies in the XY plane, so turn it flat with its top 1.2 metres above the water.
  plate.rotation.x = Math.PI / 2;
  plate.position.y = 1.2;
  root.add(plate);

  const count = 110;
  for (let i = 0; i < count; i++) {
    const { x, z, angle } = quayside((i + 0.5) / count, 0.55);
    place(box, i % 2 ? 0xf6e7c6 : 0xe9d3a8, [x, 1.25, z], [1.15, 0.24, 2.12], -angle);
    if (i % 4 === 0) {
      const wall = quayside((i + 0.5) / count, -0.12);
      place(drum, 0x40343f, [wall.x, 0.55, wall.z], [0.3, 1.1, 0.3]);
    }
    if (i % 8 === 2) {
      const post = quayside((i + 0.5) / count, 1.7);
      place(drum, 0x3f4a63, [post.x, 1.55, post.z], [0.24, 0.7, 0.24]);
      place(drum, 0xffc85c, [post.x, 1.95, post.z], [0.34, 0.14, 0.34]);
    }
    if (random() < 0.3) {
      const pile = quayside((i + 0.5) / count, 5 + random() * 3);
      const size = 0.8 + random() * 0.5;
      place(
        random() < 0.6 ? box : drum,
        [0xb87840, 0x4d8f8b, 0xc9563f][Math.floor(random() * 3)] ?? 0,
        [pile.x, 1.2 + size / 2, pile.z],
        [size, size, size],
        random() * 3,
      );
    }
  }

  // Warm houses on the north side and cool ones on the south side show the captain which way the boat points.
  const warm = [0xf08a5d, 0xf7c873, 0xe8685a, 0xf5dcb0];
  const cool = [0x7fc4c9, 0xf3efe2, 0x6a9fc0, 0xa9d6b8];
  const houses = 40;
  for (let i = 0; i < houses; i++) {
    const { x, z, angle } = quayside((i + 0.5) / houses, 15.5 + random() * 2);
    const width = 5 + random() * 1.4;
    const height = 5 + random() * 4.5;
    const colors = z > 0 ? cool : warm;
    const turn = -angle;
    place(box, colors[i % colors.length] ?? 0, [x, 1.2 + height / 2, z], [6, height, width], turn);
    place(roof, z > 0 ? 0x47627f : 0x9c4a3c, [x, 1.2 + height + 1.4, z], [7, 2.8, width + 0.8], turn);
    const nx = Math.cos(angle);
    const nz = Math.sin(angle);
    for (let floor = 0; floor < Math.floor(height / 2.4); floor++) {
      for (const side of [-1, 1]) {
        const door = !floor && side < 0;
        const at = [
          x - nx * 3 - nz * side * width * 0.24,
          2.6 + floor * 2.3 - (door ? 0.3 : 0),
          z - nz * 3 + nx * side * width * 0.24,
        ] as const;
        place(
          box,
          door ? 0x5b3f3a : random() < 0.4 ? 0xffe08a : 0x3a5470,
          at,
          [0.16, door ? 2.1 : 1.25, 1.05],
          turn,
        );
      }
    }
  }
  for (let i = 0; i < 90; i++) {
    const { x, z } = quayside(random(), 24 + random() * 24);
    const size = 1.6 + random() * 1.4;
    place(drum, 0x6a4a3c, [x, 1.8, z], [0.3, 1.6, 0.3]);
    for (const [level, color] of [0x2f7a5c, 0x4c9a62].entries())
      place(
        cone,
        color,
        [x, 1.9 + size * (1 + level * 0.8), z],
        [size * (1 - level * 0.3), size * 1.6, size * (1 - level * 0.3)],
      );
  }
  for (let i = 0; i < 22; i++) {
    const { x, z } = quayside((i + 0.5) / 22, 62 + random() * 14);
    const high = 16 + random() * 16;
    place(cone, i % 2 ? 0x6f9f86 : 0x7fae8d, [x, high / 2 - 2, z], [19, high, 19], random());
  }

  // The lighthouse beside the mouth.
  const light = [58, -22] as const;
  for (let i = 0; i < 6; i++) {
    const wide = 2.5 - i * 0.22;
    place(drum, i % 2 ? 0xe5533d : 0xfff4df, [light[0], 2.4 + i * 2.4, light[1]], [wide, 2.4, wide]);
  }
  place(drum, 0x3f4a63, [light[0], 15.7, light[1]], [1.9, 0.3, 1.9]);
  place(drum, 0xffe680, [light[0], 16.7, light[1]], [0.95, 1.8, 0.95]);
  place(cone, 0xc33f31, [light[0], 18.4, light[1]], [1.6, 1.7, 1.6]);
  // The clock tower behind the start.
  place(box, 0xf5e3bf, [-68, 9, 0], [6, 16, 6]);
  place(roof, 0x2f6d78, [-68, 20, 0], [8, 6.5, 8]);
  place(drum.clone().rotateZ(Math.PI / 2), 0xfffaf0, [-65, 13, 0], [0.2, 1.7, 1.7]);
  place(box, 0x33405c, [-64.8, 13.5, 0], [0.1, 1.2, 0.2]);
  place(box, 0x33405c, [-64.8, 13, 0.4], [0.1, 0.2, 0.9]);

  // The boats of the town lie at anchor outside the boom.
  for (const [x, z, color] of [
    [72, 7, 0x3f7fa8],
    [84, -6, 0xe08a4a],
    [112, 18, 0xd9574a],
    [118, -20, 0x4f9a86],
  ] as const) {
    place(box, color, [x, 0.4, z], [5, 1.1, 1.9], 0.4);
    place(drum, 0x7a5742, [x, 4.2, z], [0.1, 7, 0.1]);
    place(cone, 0xfff4df, [x + 0.3, 4.6, z], [1.9, 5, 0.12], 0.4);
  }
  // A boom of floats closes the mouth. The rules keep every boat inside it.
  const floats = 17;
  for (let i = 0; i < floats; i++) {
    const angle = ((i + 0.5) / floats - 0.5) * 2 * mouth;
    const x = harbour.length + (harbour.radius + 0.2) * Math.cos(angle);
    place(
      stone,
      i % 2 ? 0xfff4df : 0xf0643c,
      [x, 0.3, (harbour.radius + 0.2) * Math.sin(angle)],
      [0.75, 0.6, 0.75],
    );
  }

  const solid: T.Mesh[] = [];
  const foam = new T.MeshBasicMaterial({
    color: 0xe9fbf4,
    transparent: true,
    opacity: 0.55,
    depthWrite: false,
  });
  for (const [i, { x, z, radius }] of rocks.entries()) {
    place(stone, 0x7d7484, [x, 0, z], [radius * 0.95, radius * 0.62, radius * 0.95], i);
    place(
      stone,
      0x978b95,
      [x + radius * 0.25, 1, z - radius * 0.2],
      [radius * 0.55, radius * 0.55, radius * 0.5],
      i * 2,
    );
    place(
      stone,
      0x6a6274,
      [x - radius * 0.45, 0.2, z + radius * 0.4],
      [radius * 0.45, radius * 0.45, radius * 0.45],
      i + 1,
    );
    // A striped pole marks each rock from far away.
    for (let stripe = 0; stripe < 4; stripe++)
      place(drum, stripe % 2 ? 0xfff4df : 0xd9463b, [x, 2.4 + stripe * 0.75, z], [0.2, 0.75, 0.2]);
    place(cone, 0xd9463b, [x, 5.7, z], [0.6, 0.9, 0.6]);
    const ring = new T.Mesh(new T.RingGeometry(radius * 0.85, radius + 0.55, 14).rotateX(-Math.PI / 2), foam);
    ring.position.set(x, 0.3, z);
    root.add(ring);
    // The camera stays in front of a rock. A plain ball is a quick target for that check.
    const ball = new T.Mesh(new T.IcosahedronGeometry(radius * 0.9));
    ball.position.set(x, 0, z);
    solid.push(ball);
  }

  const paint = new T.MeshLambertMaterial({ flatShading: true });
  for (const [geometry, batch] of batches) {
    const mesh = new T.InstancedMesh(geometry, paint, batch.length);
    batch.forEach(({ matrix, color }, i) => {
      mesh.setMatrixAt(i, matrix);
      mesh.setColorAt(i, color);
    });
    root.add(mesh);
  }
  return { root, solid };
}
