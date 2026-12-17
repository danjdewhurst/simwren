// One textured triangle, with all three vertices attached to a moving joint.
export function gltfFixture(binary: boolean) {
  const bytes = Buffer.concat([
    Buffer.from(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1]).buffer),
    Buffer.alloc(12),
    Buffer.from(new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0.5, 0]).buffer),
  ]);
  const document = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0, 1] }],
    nodes: [{ mesh: 0, skin: 0 }, { name: "Joint" }],
    skins: [{ joints: [1] }],
    meshes: [
      {
        primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1, JOINTS_0: 2, WEIGHTS_0: 3 }, material: 0 }],
      },
    ],
    animations: [
      {
        samplers: [{ input: 4, output: 5 }],
        channels: [{ sampler: 0, target: { node: 1, path: "translation" } }],
      },
    ],
    images: [
      {
        uri: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC",
      },
    ],
    textures: [{ source: 0 }],
    materials: [
      {
        doubleSided: true,
        pbrMetallicRoughness: { baseColorFactor: [1, 0.25, 0, 1], baseColorTexture: { index: 0 } },
      },
    ],
    buffers: [
      {
        byteLength: bytes.length,
        uri: binary ? undefined : `data:application/octet-stream;base64,${bytes.toString("base64")}`,
      },
    ],
    bufferViews: [0, 36, 60, 72, 120, 128].map((byteOffset, i, offsets) => ({
      buffer: 0,
      byteOffset,
      byteLength: (offsets[i + 1] ?? bytes.length) - byteOffset,
    })),
    accessors: ["VEC3", "VEC2", "VEC4", "VEC4", "SCALAR", "VEC3"].map((type, bufferView) => ({
      type,
      bufferView,
      count: bufferView < 4 ? 3 : 2,
      componentType: bufferView === 2 ? 5121 : 5126,
      ...(bufferView === 0
        ? { min: [0, 0, 0], max: [1, 1, 0] }
        : bufferView === 4
          ? { min: [0], max: [1] }
          : {}),
    })),
  };
  const json = Buffer.from(JSON.stringify(document));
  if (!binary) return json;
  const padded = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 32)]);
  const words = (...values: number[]) => Buffer.from(new Uint32Array(values).buffer);
  return Buffer.concat([
    words(0x46546c67, 2, 28 + padded.length + bytes.length, padded.length, 0x4e4f534a),
    padded,
    words(bytes.length, 0x004e4942),
    bytes,
  ]);
}
