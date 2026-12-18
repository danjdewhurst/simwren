import assert from "node:assert/strict";
import { test } from "node:test";
import { sample } from "../examples/studio/sample.ts";
import { createStudioHost } from "../examples/studio/serve.ts";
import { loaderJSON, validateGLTF } from "../src/gltf.ts";
import { parseLevel } from "../src/level3d.ts";
import { gltfFixture } from "./gltf-fixture.ts";

function withModel(gltf: string) {
  const asset = { id: "demo", width: 1, height: 1, depth: 0.1, vertices: [], color: "#ffffff", gltf };
  return { ...sample, assets: [asset], objects: [{ asset: "demo", x: 10, z: 8 }] };
}
function encode(value: unknown) {
  return Buffer.from(JSON.stringify(value)).toString("base64");
}
test("Studio preserves GLB and JSON glTF 2 through a level round trip", () => {
  for (const binary of [true, false]) {
    const data = gltfFixture(binary).toString("base64");
    assert.equal(validateGLTF(data), 1);
    const level = withModel(data);
    assert.deepEqual(parseLevel(JSON.parse(JSON.stringify(level))), level);
  }
});
test("the host rejects external buffers and textures before it listens", () => {
  for (const key of ["buffers", "images"]) {
    for (const uri of [
      "../asset.bin",
      "https://example.org/file",
      "blob:untrusted",
      "data:image/svg+xml;base64,AA==",
    ]) {
      const model = JSON.parse(gltfFixture(false).toString());
      model[key][0].uri = uri;
      assert.throws(() => createStudioHost(withModel(encode(model))), /Embed glTF/);
    }
  }
});
test("glTF rejects invalid sizes, references, unsupported features and cycles", () => {
  const model = JSON.parse(gltfFixture(false).toString());
  for (const patch of [
    { asset: { version: "1.0" } },
    { nodes: [{ mesh: 0, children: [0] }, {}] },
    { accessors: [{ ...model.accessors[0], count: 999999999 }] },
    { bufferViews: [{ buffer: 0, byteOffset: 150, byteLength: 10 }] },
    { skins: [{ joints: [100] }] },
    { extensionsUsed: ["EXT_mesh_gpu_instancing"] },
    {
      animations: [
        { ...model.animations[0], channels: [{ sampler: 0, target: { node: 1, path: "unknown" } }] },
      ],
    },
    { meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 0 }] }] },
    { images: [{ uri: "data:image/png;base64,AA==" }] },
    { textures: [{ source: 1 }] },
  ])
    assert.throws(() => validateGLTF(encode({ ...model, ...patch })), /glTF/);
  const bytes = gltfFixture(true);
  assert.throws(() => validateGLTF(bytes.subarray(0, bytes.length - 1).toString("base64")), /GLB/);
  assert.throws(() => validateGLTF("!invalid"), /base64/);
  assert.throws(() => validateGLTF("A".repeat(3 * 1024 * 1024)), /2 MiB/);
});

test("skins and clips require nodes in the rendered scene", () => {
  const model = JSON.parse(gltfFixture(false).toString());
  assert.throws(() => validateGLTF(encode({ ...model, animations: [], scenes: [{ nodes: [0] }] })), /joint/);
  assert.throws(
    () =>
      validateGLTF(encode({ ...model, nodes: [{ mesh: 0 }, { children: [999] }], scenes: [{ nodes: [0] }] })),
    /animation/,
  );
});

test("the loader does not clone author extras", () => {
  const model = JSON.parse(gltfFixture(false).toString());
  model.meshes[0].extras = { note: "unused metadata" };
  assert.equal(JSON.parse(loaderJSON(encode(model))).meshes[0].extras, undefined);
});

test("a viewport refresh reuses a pending glTF decode", async t => {
  const { GLTFLoader } = await import("three/addons/loaders/GLTFLoader.js");
  const { createModel } = await import("../examples/studio/gltf.ts");
  let finish!: () => void;
  const delayed = new Promise<void>(resolve => {
    finish = resolve;
  });
  const parse = t.mock.method(GLTFLoader.prototype, "parseAsync", async () => {
    await delayed;
    throw new Error("Mock decoder stopped");
  });
  const asset = withModel(gltfFixture(false).toString("base64")).assets[0];
  assert(asset);
  createModel(asset).dispose();
  createModel(asset).dispose();
  finish();
  await delayed;
  assert.equal(parse.mock.callCount(), 1);
});

test("secondary clips may target another validated scene", () => {
  const model = JSON.parse(gltfFixture(false).toString());
  model.nodes.push({ name: "Secondary" });
  model.scenes.push({ nodes: [2] });
  const clip = structuredClone(model.animations[0]);
  clip.channels[0].target.node = 2;
  model.animations.push(clip);
  assert.equal(validateGLTF(encode(model)), 1);
  model.animations.reverse();
  assert.throws(() => validateGLTF(encode(model)), /default scene/);
});

test("indexed geometry shares a level-wide vertex budget across placements", () => {
  const vertices = 90000;
  const bytes = Buffer.alloc(vertices * 12 + 3);
  bytes.set([0, 1, 2], vertices * 12);
  const data = encode({
    asset: { version: "2.0" },
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    buffers: [
      { byteLength: bytes.length, uri: "data:application/octet-stream;base64," + bytes.toString("base64") },
    ],
    bufferViews: [
      { buffer: 0, byteLength: vertices * 12 },
      { buffer: 0, byteOffset: vertices * 12, byteLength: 3 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, type: "VEC3", count: vertices },
      { bufferView: 1, componentType: 5121, type: "SCALAR", count: 3 },
    ],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
  });
  assert.equal(validateGLTF(data), 1);
  assert.throws(
    () => parseLevel({ ...withModel(data), objects: [8, 10, 12].map(x => ({ x, z: 8, asset: "demo" })) }),
    /vertices/,
  );
});
