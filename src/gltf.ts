// Check the self-contained triangle subset before any loader can fetch or allocate resources.
type Entry = Record<string, unknown>;
const limit = 2 * 1024 * 1024;

function check(ok: unknown, detail: string): asserts ok {
  if (!ok) throw new TypeError(`Invalid glTF. ${detail}`);
}
function entry(value: unknown): Entry {
  check(value && typeof value === "object" && !Array.isArray(value), "Expected an object.");
  return value as Entry;
}
function list(value: unknown, max = 1024): unknown[] {
  check(Array.isArray(value) && value.length <= max, `Expected an array of at most ${max} items.`);
  return value;
}
function integer(value: unknown, max = limit): number {
  check(
    typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= max,
    "Check indices, lengths and counts.",
  );
  return value;
}
function at<T>(items: T[], index: unknown): T {
  return items[integer(index, items.length - 1)] as T;
}

export function decodeGLTF(data: string) {
  check(typeof data === "string" && data.length <= 4 * Math.ceil(limit / 3), "Use a file up to 2 MiB.");
  let raw: string;
  try {
    raw = atob(data);
  } catch (cause) {
    throw new TypeError("Invalid glTF base64.", { cause });
  }
  check(raw.length <= limit && btoa(raw) === data, "Use standard base64 and a file up to 2 MiB.");
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

const extensions = ["KHR_materials_unlit", "KHR_texture_transform", "KHR_materials_emissive_strength"];

function unpack(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const word = (i: number) => view.getUint32(i, true);
  let json = bytes,
    bin: Uint8Array | undefined;
  if (bytes.length >= 4 && word(0) === 0x46546c67) {
    check(
      bytes.length >= 20 && word(4) === 2 && word(8) === bytes.length && word(16) === 0x4e4f534a,
      "Check the GLB 2 header.",
    );
    const end = 20 + word(12);
    check(end % 4 === 0 && end <= bytes.length, "Check the GLB JSON length.");
    json = bytes.subarray(20, end);
    if (end !== bytes.length) {
      check(
        end + 8 <= bytes.length &&
          word(end + 4) === 0x004e4942 &&
          word(end) % 4 === 0 &&
          end + 8 + word(end) === bytes.length,
        "Check the GLB binary chunk.",
      );
      bin = bytes.subarray(end + 8);
    }
  }
  let document: unknown;
  try {
    document = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(json));
  } catch (cause) {
    throw new TypeError("Invalid glTF JSON.", { cause });
  }
  function inspect(value: unknown, depth: number) {
    check(
      depth <= 32 && (typeof value !== "number" || Number.isFinite(value)),
      "Use finite numbers and shallow JSON.",
    );
    if (!value || typeof value !== "object") return;
    for (const [key, child] of Object.entries(value)) {
      check(!["__proto__", "constructor", "prototype"].includes(key), "Remove unsafe properties.");
      if (key === "extensionsUsed" || key === "extensionsRequired")
        for (const name of list(child, 32))
          check(
            typeof name === "string" && extensions.includes(name),
            "Export core glTF materials and uncompressed meshes.",
          );
      if (key === "extensions")
        for (const name of Object.keys(entry(child)))
          check(extensions.includes(name), "Export core glTF materials and uncompressed meshes.");
      inspect(child, depth + 1);
    }
  }
  inspect(document, 0);
  return { root: entry(document), bin };
}

/** Convert a validated file to loader JSON without per-clone author metadata. */
export function loaderJSON(data: string) {
  const { root, bin } = unpack(decodeGLTF(data));
  if (bin) {
    const first = entry(list(root.buffers, 32)[0]);
    if (first.uri === undefined) {
      let raw = "";
      for (let i = 0; i < bin.length; i += 16384) raw += String.fromCharCode(...bin.subarray(i, i + 16384));
      first.uri = "data:application/octet-stream;base64," + btoa(raw);
    }
  }
  return JSON.stringify(root, (key, value) => (key === "extras" ? undefined : value));
}

function embedded(uri: unknown, types: string[]) {
  check(typeof uri === "string", "Embed all buffers and images as base64.");
  for (const type of types) {
    const prefix = `data:${type};base64,`;
    if (uri.startsWith(prefix)) return decodeGLTF(uri.slice(prefix.length));
  }
  throw new TypeError("Embed glTF buffers and PNG or JPEG images. External URLs are disabled.");
}

function pixels(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const u16 = (i: number) => view.getUint16(i);
  function area(w: number, h: number) {
    check(w > 0 && h > 0 && w <= 2048 && h <= 2048, "Use textures up to 2048 × 2048.");
    return w * h;
  }
  if (
    bytes.length >= 24 &&
    view.getUint32(0) === 0x89504e47 &&
    view.getUint32(4) === 0x0d0a1a0a &&
    view.getUint32(12) === 0x49484452
  )
    return area(view.getUint32(16), view.getUint32(20));
  if (bytes.length >= 2 && u16(0) === 0xffd8) {
    for (let offset = 2; offset + 9 <= bytes.length && bytes[offset] === 255; ) {
      const marker = u16(offset);
      if ([0xffc0, 0xffc1, 0xffc2].includes(marker)) return area(u16(offset + 7), u16(offset + 5));
      const length = u16(offset + 2);
      if (length < 2) break;
      offset += 2 + length;
    }
  }
  throw new TypeError("Invalid glTF texture. Use PNG or JPEG.");
}

/** Validate the embedded resources and scene graph. Return the rendered triangle count. */
export function validateGLTF(data: string): number {
  return measureGLTF(data).triangles;
}

export function measureGLTF(data: string) {
  const { root, bin } = unpack(decodeGLTF(data));
  check(entry(root.asset).version === "2.0", "Use glTF 2.0.");
  const entries = (key: string, max = 1024) => list(root[key] === undefined ? [] : root[key], max).map(entry);
  const buffers = entries("buffers", 32).map((buffer, i) => {
    const size = integer(buffer.byteLength);
    const bytes =
      i === 0 && buffer.uri === undefined
        ? bin
        : embedded(buffer.uri, ["application/octet-stream", "application/gltf-buffer"]);
    check(bytes && bytes.length >= size && bytes.length - size < 4, "Check buffer lengths.");
    return bytes.subarray(0, size);
  });
  let totalBytes = 0;
  const views = entries("bufferViews").map(view => {
    const buffer = at(buffers, view.buffer);
    const start = integer(view.byteOffset ?? 0),
      length = integer(view.byteLength);
    totalBytes += length;
    check(
      start + length <= buffer.length && totalBytes <= 4 * limit,
      "Reduce buffer views or check offsets.",
    );
    return { bytes: buffer.subarray(start, start + length), stride: integer(view.byteStride ?? 0, 252) };
  });
  let totalPixels = 0;
  const images = entries("images", 32).map(image => {
    const bytes =
      image.bufferView === undefined
        ? embedded(image.uri, ["image/png", "image/jpeg"])
        : at(views, image.bufferView).bytes;
    if (image.bufferView !== undefined)
      check(
        image.uri === undefined && ["image/png", "image/jpeg"].includes(String(image.mimeType)),
        "Use embedded PNG or JPEG.",
      );
    const count = pixels(bytes);
    totalPixels += count;
    check(totalPixels <= 4194304, "Use at most 4 megapixels of textures.");
    return count;
  });
  let texturePixels = 0;
  const textures = entries("textures", 32);
  for (const texture of textures) {
    texturePixels += at(images, texture.source);
    check(texturePixels <= 8388608, "Reduce texture copies.");
  }
  const materials = entries("materials", 128);
  for (const material of materials) {
    for (const group of [material, entry(material.pbrMetallicRoughness ?? {})])
      for (const [key, value] of Object.entries(group))
        if (key.endsWith("Texture")) at(textures, entry(value).index);
  }
  let decodedBytes = 0;
  const accessors = entries("accessors").map(accessor => {
    const view = at(views, accessor.bufferView);
    const count = integer(accessor.count, 100000);
    const components = new Map([
      ["SCALAR", 1],
      ["VEC2", 2],
      ["VEC3", 3],
      ["VEC4", 4],
      ["MAT4", 16],
    ]).get(String(accessor.type));
    const size = new Map([
      [5120, 1],
      [5121, 1],
      [5122, 2],
      [5123, 2],
      [5125, 4],
      [5126, 4],
    ]).get(integer(accessor.componentType));
    check(size && components && count && !accessor.sparse, "Use dense glTF accessors.");
    const start = integer(accessor.byteOffset ?? 0),
      width = components * size,
      stride = view.stride || width;
    check(
      stride >= width &&
        stride % size === 0 &&
        start % size === 0 &&
        start + (count - 1) * stride + width <= view.bytes.length,
      "Check accessor bounds.",
    );
    decodedBytes += count * width;
    check(decodedBytes <= limit * 8, "Reduce the total size of accessors.");
    const bytes = new DataView(view.bytes.buffer, view.bytes.byteOffset, view.bytes.length);
    if (accessor.componentType === 5126) {
      for (let i = 0; i < count; i++)
        for (let c = 0; c < width; c += 4)
          check(
            Number.isFinite(bytes.getFloat32(start + i * stride + c, true)),
            "Use finite attribute values.",
          );
    }
    return {
      count,
      type: accessor.type,
      component: accessor.componentType,
      index(i: number) {
        const offset = start + i * stride;
        return size === 4
          ? bytes.getUint32(offset, true)
          : size === 2
            ? bytes.getUint16(offset, true)
            : bytes.getUint8(offset);
      },
    };
  });
  const meshes = entries("meshes", 128).map(mesh => {
    if (mesh.weights !== undefined) list(mesh.weights, 8);
    let triangles = 0,
      vertices = 0;
    for (const primitive of list(mesh.primitives, 128).map(entry)) {
      const attributes = entry(primitive.attributes);
      const position = at(accessors, attributes.POSITION);
      check(
        position.type === "VEC3" && position.component === 5126 && (primitive.mode ?? 4) === 4,
        "Use triangle meshes with float positions.",
      );
      if (primitive.material !== undefined) at(materials, primitive.material);
      for (const group of [attributes, ...list(primitive.targets ?? [], 8).map(entry)]) {
        for (const index of Object.values(group))
          check(at(accessors, index).count === position.count, "Match vertex counts.");
      }
      vertices += position.count;
      let count = position.count;
      if (primitive.indices !== undefined) {
        const indices = at(accessors, primitive.indices);
        check(
          indices.type === "SCALAR" && [5121, 5123, 5125].includes(Number(indices.component)),
          "Use unsigned scalar indices.",
        );
        count = indices.count;
        check(count / 3 + triangles <= 32768, "Use at most 32768 triangles.");
        for (let i = 0; i < count; i++) check(indices.index(i) < position.count, "Check vertex indices.");
      }
      check(count % 3 === 0, "Use complete triangles.");
      triangles += count / 3;
    }
    return { triangles, vertices };
  });
  const nodes = entries("nodes", 512);
  for (const node of nodes) {
    for (const [key, n] of [
      ["translation", 3],
      ["scale", 3],
      ["rotation", 4],
      ["matrix", 16],
    ] as const)
      if (node[key] !== undefined) {
        const values = list(node[key], n);
        check(values.length === n && values.every(Number.isFinite), "Check node transforms.");
      }
    if (node.weights !== undefined) list(node.weights, 8);
  }
  const skins = entries("skins", 64);
  for (const skin of skins) {
    const joints = list(skin.joints, 256);
    check(joints.length, "A skin needs joints.");
    for (const joint of joints) at(nodes, joint);
    if (skin.inverseBindMatrices !== undefined) {
      const matrices = at(accessors, skin.inverseBindMatrices);
      check(matrices.type === "MAT4" && matrices.count === joints.length, "Match skin matrices to joints.");
    }
  }
  const targets = new Set<Entry>(),
    otherTargets = new Set<Entry>();
  let tracks = 0;
  for (const [clip, animation] of entries("animations", 32).entries()) {
    check(animation.parameters === undefined, "Use glTF 2 animation samplers.");
    const samplers = list(animation.samplers, 512).map(entry);
    for (const channel of list(animation.channels, 512).map(entry)) {
      const target = entry(channel.target);
      (clip === 0 ? targets : otherTargets).add(at(nodes, target.node));
      check(
        ["rotation", "translation", "scale", "weights"].includes(String(target.path)),
        "Check animation target.",
      );
      const sampler = at(samplers, channel.sampler);
      const input = at(accessors, sampler.input),
        output = at(accessors, sampler.output);
      const interpolation = sampler.interpolation ?? "LINEAR";
      check(
        interpolation === "LINEAR" || interpolation === "STEP" || interpolation === "CUBICSPLINE",
        "Check interpolation.",
      );
      const frames = input.count * (interpolation === "CUBICSPLINE" ? 3 : 1);
      const shape = target.path === "weights" ? "SCALAR" : target.path === "rotation" ? "VEC4" : "VEC3";
      check(
        output.type === shape &&
          (target.path === "weights"
            ? output.count % frames === 0 && output.count / frames <= 8
            : output.count === frames),
        "Match animation values to keyframes.",
      );
      tracks += output.count + input.count;
      check(
        input.type === "SCALAR" && input.component === 5126 && tracks <= 250000,
        "Check animation times or reduce keyframes.",
      );
    }
  }
  entries("cameras", 32);
  const scenes = entries("scenes", 16);
  const active = at(scenes, root.scene ?? 0);
  let vertices = 0,
    total = 0,
    rendered = 0;
  for (const scene of scenes) {
    const visited = new Set<Entry>();
    function visit(index: unknown, depth: number) {
      const node = at(nodes, index);
      check(depth <= 64 && !visited.has(node), "Use a scene tree without cycles or duplicate nodes.");
      visited.add(node);
      if (node.skin !== undefined) at(skins, node.skin);
      if (node.mesh !== undefined) {
        const { triangles: count, vertices: points } = at(meshes, node.mesh);
        vertices += points;
        check(vertices <= 250000, "Use at most 250000 vertices.");
        total += count;
        if (scene === active) rendered += count;
      }
      for (const child of list(node.children ?? [], 512)) visit(child, depth + 1);
    }
    for (const node of list(scene.nodes, 512)) visit(node, 0);
    for (const node of visited) {
      otherTargets.delete(node);
      if (node.skin === undefined) continue;
      for (const joint of list(at(skins, node.skin).joints, 256))
        check(visited.has(at(nodes, joint)), "Keep skin joints in the same scene as the mesh.");
    }
    if (scene === active)
      for (const target of targets)
        check(visited.has(target), "Keep animation targets in the default scene.");
  }
  check(rendered && total <= 32768, "Use 1–32768 triangles and a nonempty default scene.");
  check(!otherTargets.size, "Keep secondary animation targets in a validated scene.");
  return { triangles: rendered, vertices };
}
