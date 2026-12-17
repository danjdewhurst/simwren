import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseLevel } from "../../src/level3d.ts";
import { requireLocalHost } from "../../src/server.ts";
import { createHost } from "../../src/server/host.ts";
import { runHost } from "../host.ts";
import { createGame } from "./game.ts";
import { sample } from "./sample.ts";

function readLevel(path: string): unknown {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 4 * 1024 * 1024)
      throw new RangeError("Choose a regular level file of at most 4 MiB.");
    const bytes = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, null);
      if (!count) break;
      offset += count;
    }
    if (offset !== stat.size) throw new Error("Level size changed. Save the file and retry.");
    try {
      return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, offset)));
    } catch {
      throw new Error("Invalid UTF-8 or JSON. Choose a Studio level export.");
    }
  } finally {
    closeSync(fd);
  }
}

export function createStudioHost(level: unknown = sample) {
  const validated = parseLevel(level);
  const three = import.meta.resolve("three");
  const files: Parameters<typeof createHost>[1] = {
    "/": ["text/html", "examples/studio/index.html"],
    "/level.json": ["application/json", Buffer.from(JSON.stringify(validated))],
    "/three-license": ["text/plain", fileURLToPath(new URL("../LICENSE", three))],
  };
  for (const name of ["client", "gltf", "game", "viewport", "sample", "simulation", "transform"])
    files[`/${name}.js`] = ["text/javascript", `dist/examples/studio/${name}.js`];
  for (const name of ["level3d", "gltf", "world3d", "client/connection"])
    files[`/src/${name}.js`] = ["text/javascript", `dist/src/${name}.js`];
  for (const name of ["three.module.js", "three.core.js"])
    files[`/${name}`] = ["text/javascript", fileURLToPath(new URL(name, three))];
  for (const name of ["loaders/GLTFLoader", "utils/BufferGeometryUtils", "utils/SkeletonUtils"])
    files[`/addons/${name}.js`] = [
      "text/javascript",
      fileURLToPath(import.meta.resolve(`three/addons/${name}.js`)),
    ];
  const host = createHost(createGame(validated), files);
  requireLocalHost(host.server);
  return host;
}

runHost(
  import.meta,
  () => {
    const path = process.argv[2];
    return createStudioHost(path === undefined ? sample : readLevel(path));
  },
  "Studio",
  3184,
);
