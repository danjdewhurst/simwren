// Regenerate the original Wildwood character with node examples/wildwood/make-fox.mjs.
import { writeFile } from "node:fs/promises";
import * as T from "three";
import { GLTFExporter } from "three/addons/exporters/GLTFExporter.js";
import { ConvexGeometry } from "three/addons/geometries/ConvexGeometry.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

// Binary export uses the browser FileReader interface even for an in-memory Blob.
globalThis.FileReader ??= class {
  async readAsArrayBuffer(blob) {
    this.result = await blob.arrayBuffer();
    this.onloadend();
  }
};

const scene = new T.Scene();
const bones = [];
function joint(name, parent, x, y, z) {
  const bone = new T.Bone();
  bone.name = name;
  bone.position.set(x, y, z);
  parent.add(bone);
  bones.push(bone);
  return bone;
}
const hips = joint("Hips", scene, 0, 0.48, 0);
const torso = joint("Torso", hips, 0, 0.06, 0);
const head = joint("Head", torso, 0, 0.48, 0.02);
const tail = joint("Tail", hips, 0, 0.04, -0.15);
const cloth = joint("Ribbon", torso, -0.21, 0.46, -0.15);
const body = [],
  scarf = [];
const russet = 0xf06a21,
  honey = 0xff9a35,
  cream = 0xffedc3,
  ink = 0x251d2c;
const leather = 0x71372a,
  tan = 0xc67839,
  gold = 0xffca47,
  pine = 0x18746c;

// Model in rest-pose coordinates. Each facet follows one joint.
function add(bone, color, shape) {
  const geom = shape.index ? shape.toNonIndexed() : shape;
  geom.deleteAttribute("uv");
  geom.computeVertexNormals();
  const count = geom.attributes.position.count;
  const indices = new T.Uint16BufferAttribute(new Uint16Array(count * 4), 4);
  const weights = new T.Float32BufferAttribute(new Float32Array(count * 4), 4);
  const colors = new T.Uint8BufferAttribute(new Uint8Array(count * 4), 4, true);
  const tint = new T.Color(color ?? 0xffffff);
  for (let i = 0; i < count; i++) {
    indices.setX(i, bones.indexOf(bone));
    weights.setX(i, 1);
    colors.setXYZW(i, tint.r, tint.g, tint.b, 1);
  }
  geom.setAttribute("skinIndex", indices);
  geom.setAttribute("skinWeight", weights);
  geom.setAttribute("color", colors);
  (color === null ? scarf : body).push(geom);
}
function oval(bone, color, x, y, z, w, h, d, tilt = 0) {
  add(bone, color, new T.IcosahedronGeometry(1, 1).scale(w, h, d).rotateZ(tilt).translate(x, y, z));
}
function box(bone, color, x, y, z, w, h, d, tilt = 0) {
  add(bone, color, new T.BoxGeometry(w, h, d).rotateZ(tilt).translate(x, y, z));
}
function hull(bone, color, points) {
  add(bone, color, new ConvexGeometry(points.map(p => new T.Vector3(...p))));
}

oval(hips, 0x284452, 0, 0.493, 0, 0.23, 0.15, 0.175);
add(torso, pine, new T.CylinderGeometry(0.18, 0.26, 0.42, 10).translate(0, 0.746, 0));
add(torso, leather, new T.CylinderGeometry(0.244, 0.255, 0.078, 10).translate(0, 0.612, 0));
box(torso, gold, 0, 0.61, 0.255, 0.106, 0.079, 0.022);
box(torso, leather, 0, 0.61, 0.27, 0.066, 0.043, 0.01);

// Leather rucksack and rolled blanket.
box(torso, leather, 0, 0.757, -0.255, 0.394, 0.349, 0.21);
box(torso, tan, 0, 0.82, -0.368, 0.408, 0.155, 0.04);
box(torso, leather, 0, 0.763, -0.401, 0.074, 0.13, 0.03);
box(torso, gold, 0, 0.741, -0.423, 0.05, 0.044, 0.02);
add(
  torso,
  0x7abda4,
  new T.CylinderGeometry(0.078, 0.078, 0.495, 10).rotateZ(Math.PI / 2).translate(0, 0.97, -0.283),
);

oval(head, russet, 0, 1.25, 0.05, 0.383, 0.293, 0.31);
oval(head, cream, 0, 1.148, 0.26, 0.207, 0.124, 0.167);
oval(head, ink, 0, 1.202, 0.414, 0.075, 0.052, 0.048);
oval(head, 0x887488, -0.022, 1.222, 0.454, 0.018, 0.009, 0.006);
oval(torso, null, 0, 1.004, 0, 0.326, 0.115, 0.313);
oval(torso, null, -0.216, 0.976, -0.186, 0.11, 0.105, 0.113);
box(cloth, null, -0.329, 0.846, -0.225, 0.116, 0.361, 0.056, -0.54);

for (const s of [-1, 1]) {
  const mirror = points => points.map(([x, y, z]) => [x * s, y, z]);
  hull(
    head,
    ink,
    mirror([
      [0.08, 1.403, 0.13],
      [0.355, 1.31, 0.086],
      [0.235, 1.376, -0.135],
      [0.336, 1.747, 0.008],
    ]),
  );
  hull(
    head,
    russet,
    mirror([
      [0.074, 1.394, 0.15],
      [0.365, 1.298, 0.106],
      [0.236, 1.369, -0.148],
      [0.322, 1.66, 0.069],
      [0.287, 1.631, -0.061],
    ]),
  );
  hull(
    head,
    0xffae82,
    mirror([
      [0.145, 1.424, 0.154],
      [0.323, 1.365, 0.14],
      [0.29, 1.6, 0.1],
      [0.25, 1.416, 0.167],
    ]),
  );
  hull(
    head,
    cream,
    mirror([
      [0.06, 1.162, 0.342],
      [0.445, 1.234, 0.09],
      [0.285, 1.09, 0.007],
      [0.131, 1.041, 0.199],
      [0.32, 1.195, 0.244],
    ]),
  );
  oval(head, ink, s * 0.152, 1.274, 0.325, 0.045, 0.064, 0.033);
  oval(head, 0xffffff, s * 0.152 - 0.009, 1.298, 0.354, 0.013, 0.016, 0.008);
  oval(head, honey, s * 0.157, 1.364, 0.282, 0.059, 0.024, 0.02, -s * 0.24);
  box(torso, leather, s * 0.146, 0.794, 0.161, 0.044, 0.31, 0.056, s * 0.09);
  box(torso, gold, s * 0.149, 0.753, 0.195, 0.054, 0.045, 0.018);
  add(
    torso,
    leather,
    new T.CylinderGeometry(0.083, 0.083, 0.04, 10).rotateZ(Math.PI / 2).translate(0.15 * s, 0.97, -0.283),
  );

  const arm = joint("Arm" + s, torso, s * 0.228, 0.343, 0);
  oval(arm, pine, s * 0.255, 0.819, 0, 0.114, 0.147, 0.124, s * 0.27);
  oval(arm, russet, s * 0.299, 0.678, 0.017, 0.08, 0.161, 0.09, s * 0.25);
  oval(arm, leather, s * 0.319, 0.613, 0.039, 0.093, 0.068, 0.103);
  oval(arm, ink, s * 0.328, 0.546, 0.052, 0.087, 0.108, 0.098);
  const thigh = joint("Thigh" + s, hips, s * 0.122, 0, 0);
  const shin = joint("Shin" + s, thigh, 0, -0.198, 0);
  oval(thigh, 0x284452, s * 0.122, 0.373, 0, 0.106, 0.184, 0.114);
  oval(shin, leather, s * 0.122, 0.2, 0, 0.1, 0.137, 0.105);
  oval(shin, tan, s * 0.122, 0.249, 0, 0.116, 0.058, 0.12);
  oval(shin, leather, s * 0.122, 0.106, 0.046, 0.117, 0.102, 0.174);
  box(shin, ink, s * 0.122, 0.03, 0.048, 0.198, 0.06, 0.287);
}

// Octagonal sections produce a tapered brush with a cream tip.
function ring(y, z, r) {
  return Array.from({ length: 8 }, (_, i) => {
    const a = (i * Math.PI) / 4;
    return [r * Math.cos(a), y + r * Math.sin(a), z];
  });
}
const brush = ring(0.48, -0.576, 0.193);
hull(tail, russet, [...ring(0.52, -0.12, 0.076), ...brush, ...ring(0.427, -0.397, 0.145)]);
hull(tail, cream, [...brush, ...ring(0.555, -0.765, 0.132), [0, 0.716, -0.923]]);

scene.updateMatrixWorld(true);
const skeleton = new T.Skeleton(bones);
for (const [parts, name, color] of [
  [body, "Fox", 0xffffff],
  [scarf, "Scarf", 0xf32b31],
]) {
  const material = new T.MeshStandardMaterial({ color, vertexColors: true });
  material.name = name;
  const mesh = new T.SkinnedMesh(mergeGeometries(parts), material);
  mesh.name = name;
  scene.add(mesh);
  mesh.bind(skeleton);
}

function clip(name, duration, stride) {
  const times = Array.from({ length: 17 }, (_, i) => (duration * i) / 16);
  const phase = times.map(t => (2 * Math.PI * t) / duration);
  const leap = a => (name === "Jump" ? Math.sin(a / 2) : 0);
  const tracks = [
    new T.VectorKeyframeTrack(
      "Hips.position",
      times,
      phase.flatMap(a => [0, 0.48 + 0.052 * stride * Math.cos(a) ** 2, 0]),
    ),
  ];
  function rotate(bone, angles) {
    tracks.push(
      new T.QuaternionKeyframeTrack(
        bone.name + ".quaternion",
        times,
        phase.flatMap(a => new T.Quaternion().setFromEuler(new T.Euler(...angles(a))).toArray()),
      ),
    );
  }
  rotate(torso, a => [0.21 * stride + 0.29 * leap(a), 0.17 * stride * Math.sin(a), 0]);
  rotate(head, a => [-0.16 * stride + 0.034 * Math.sin(a), -0.08 * Math.sin(a), 0.035 * Math.cos(a)]);
  rotate(tail, a => [0.11 * Math.sin(a) + 0.2 * stride, 0.34 * Math.cos(a), 0]);
  rotate(cloth, a => [0.19 + 0.9 * stride + 0.13 * Math.sin(2 * a), 0, 0.12 * Math.cos(a)]);
  for (const s of [-1, 1]) {
    rotate(
      bones.find(b => b.name === "Arm" + s),
      a => [s * stride * Math.sin(a) - 0.15, 0, s * (0.14 + 1.31 * leap(a))],
    );
    rotate(
      bones.find(b => b.name === "Thigh" + s),
      a => [-s * stride * Math.sin(a) - (0.82 + 0.31 * s) * leap(a), 0, 0],
    );
    rotate(
      bones.find(b => b.name === "Shin" + s),
      a => [stride * Math.max(0, s * Math.cos(a)) + 1.19 * leap(a), 0, 0],
    );
  }
  return new T.AnimationClip(name, duration, tracks);
}
const animations = [
  clip("Idle", 3, 0),
  clip("Walk", 0.86, 0.53),
  clip("Run", 0.55, 0.96),
  clip("Jump", 0.78, 0),
];
const data = await new GLTFExporter().parseAsync(scene, { binary: true, animations });
await writeFile(new URL("fox.glb", import.meta.url), new Uint8Array(data));
