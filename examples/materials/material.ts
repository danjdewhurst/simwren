import * as T from "three/webgpu";
import { parseGraph } from "./graph.ts";

function tile(kind: "grain" | "checker" | "normal") {
  const size = 128;
  const pixels = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const u = (x * Math.PI * 2) / size,
        v = (y * Math.PI * 2) / size;
      const shade =
        kind === "checker"
          ? ((x >> 5) ^ (y >> 5)) & 1
            ? 255
            : 70
          : 240 + 14 * Math.sin(23 * u + 4 * Math.cos(v * 5) + Math.sin(11 * v));
      const dx = 0.42 * Math.cos(3 * u + 2 * Math.sin(4 * v)) + 0.13 * Math.sin(9 * v + u);
      const dy = 0.52 * Math.cos(6 * v + Math.cos(4 * u)) + 0.16 * Math.sin(13 * u + v);
      pixels.set(
        kind === "normal"
          ? [128 + 127 * dx, 128 + 127 * dy, 128 + 127 * Math.sqrt(1 - dx * dx - dy * dy), 255]
          : [shade, shade, shade, 255],
        4 * (y * size + x),
      );
    }
  const map = new T.DataTexture(pixels, size, size);
  map.wrapS = map.wrapT = T.RepeatWrapping;
  map.magFilter = T.LinearFilter;
  map.minFilter = T.LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  map.repeat.set(3, 2);
  map.needsUpdate = true;
  return map;
}

/** One instance can serve multiple UV meshes. The caller owns its lifetime. */
export function createMaterial(input: unknown) {
  const graph = parseGraph(input);
  const { links } = graph;
  function scalar(key: "metalness" | "roughness", fallback: number) {
    const source = links[key];
    return source === "metalness" || source === "roughness" ? graph[source] : fallback;
  }
  const normalMap = links.normal ? tile("normal") : null;
  const map = links.texture ? tile(graph.texture) : null;
  const material = new T.MeshStandardMaterial({
    color: links.colour ? graph.colour : "#ffffff",
    map,
    normalMap,
    normalScale: new T.Vector2(graph.normal, graph.normal),
    metalness: scalar("metalness", 0),
    roughness: scalar("roughness", 0.5),
  });
  return {
    material,
    update(seconds: number) {
      normalMap?.offset.set(seconds * 0.055, seconds * 0.09);
    },
    dispose() {
      normalMap?.dispose();
      map?.dispose();
      material.dispose();
    },
  };
}
