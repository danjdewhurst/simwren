import type { Environment } from "../../src/environment.ts";
import * as T from "three";
import type { Appearance } from "../../src/level3d.ts";

const directions = { west: [-12, 7], east: [12, -7], north: [-7, -12], south: [7, 12] } as const;

type Particles = {
  snow: boolean;
  setSky: (next?: Environment) => void;
  update: (delta: number) => void;
  dispose: () => void;
};

export function applyAppearance(
  scene: T.Scene,
  sun: T.DirectionalLight,
  renderer: T.WebGLRenderer,
  look: Appearance | undefined,
  reducedMotion: boolean,
  heights?: number[][],
  sky?: Environment,
  existing?: Particles,
): Particles | undefined {
  sun.intensity = sky?.phase === "night" ? 0.45 : sky?.phase === "dawn" || sky?.phase === "dusk" ? 1.5 : 2.25;
  if (sky) {
    look = {
      shadows: look?.shadows ?? "standard",
      reduced: look?.reduced ?? false,
      sun: sky.phase === "dawn" ? "east" : sky.phase === "dusk" ? "west" : (look?.sun ?? "west"),
      fog: sky.weather !== "clear" ? "mist" : sky.phase === "day" ? "clear" : "dusk",
      particles: sky.weather === "snow" ? "snow" : (look?.particles ?? "none"),
    };
  }
  const [x, z] = directions[look?.sun ?? "west"];
  sun.position.set(10 + x, 21, 8 + z);
  const size = look?.shadows === "low" ? 512 : 1024;
  const shadows = !look?.reduced && look?.shadows !== "off";
  if (sun.shadow.map && (!shadows || sun.shadow.mapSize.x !== size)) {
    sun.shadow.dispose();
    sun.shadow.map = null;
  }
  sun.shadow.mapSize.set(size, size);
  renderer.shadowMap.enabled = sun.castShadow = shadows;
  const dusk = look?.fog === "dusk";
  const mist = look?.fog === "mist";
  sun.color.setHex(dusk ? 0xffb679 : mist ? 0xddeeff : 0xfff2d5);
  scene.fog = dusk ? new T.Fog(0xffccae, 36, 63) : mist ? new T.Fog(0xeafaff, 35, 64) : null;
  renderer.domElement.style.background = dusk
    ? "linear-gradient(#ffbc96,#b798c8)"
    : mist
      ? "linear-gradient(#effaff,#98bfdc)"
      : "linear-gradient(#cbe9f1, #9ad9e4)";
  if (sky) {
    const tint = { spring: 0xffedcd, summer: 0xffdf99, autumn: 0xffaa6b, winter: 0xcce8ff };
    sun.color.setHex(sky.phase === "night" ? 0x8297df : tint[sky.season]);
    if (sky.phase === "night") {
      renderer.domElement.style.background = "linear-gradient(#172048,#596299)";
      scene.fog = new T.Fog(0x4d5587, sky.weather === "clear" ? 36 : 26, 63);
    } else if (sky.phase === "dawn")
      renderer.domElement.style.background = "linear-gradient(#ffc39b,#d89dbf)";
  }
  if (!look || reducedMotion || look.reduced || look.particles === "none") return;

  // A single instanced draw, independent of camera zoom and display pixel ratio.
  const snow = look.particles === "snow";
  if (existing?.snow === snow) {
    existing.setSky(sky);
    return existing;
  }
  const count = snow ? 240 : 80;
  const geometry = new T.OctahedronGeometry(1);
  const material = new T.MeshBasicMaterial({ color: snow ? 0xffffff : 0xfffd82, fog: false });
  const swarm = new T.InstancedMesh(geometry, material, count);
  swarm.frustumCulled = false;
  const matrix = new T.Matrix4();
  // Match the two triangles per terrain cell. Clamp drifts beyond the shoreline.
  function ground(x: number, z: number) {
    if (!heights) return 0;
    const u = Math.max(0, Math.min(20, x)),
      v = Math.max(0, Math.min(16, z));
    const i = Math.min(19, Math.floor(u)),
      j = Math.min(15, Math.floor(v));
    const dx = u - i,
      dz = v - j;
    const a = heights[j]?.[i] ?? 0,
      b = heights[j]?.[i + 1] ?? 0;
    const c = heights[j + 1]?.[i] ?? 0,
      d = heights[j + 1]?.[i + 1] ?? 0;
    return dx + dz <= 1 ? a + dx * (b - a) + dz * (c - a) : d + (1 - dx) * (c - d) + (1 - dz) * (b - d);
  }
  let time = 0,
    west = 0,
    east = 0;
  function update(delta: number) {
    time += delta;
    west += delta * (sky?.wind.west ?? 0);
    east += delta * (sky?.wind.east ?? 0);
    for (let i = 0; i < count; i++) {
      const phase = i * 2.39996;
      const origin = (((i * 137) % 251) / 251) * 26 - 3;
      const distance = origin < 10 ? west : east;
      const edge = origin < 10 ? -3 : 10;
      const drift = distance ? edge + ((((origin - edge + distance) % 13) + 13) % 13) : origin;
      const x = drift + Math.sin(time + phase);
      const z = (((i * 89) % 241) / 241) * 21 - 2 + 0.6 * Math.cos(time * 0.7 + phase);
      const y = snow
        ? 9 - ((i * 0.731 + time * (1.2 + (i % 5) * 0.19)) % 10)
        : ground(x, z) + 1.6 + Math.sin(phase + time) * 0.85;
      const radius = snow ? 0.04 + (i % 4) * 0.012 : 0.078 + 0.044 * Math.sin(time * 3 + phase);
      matrix.makeScale(radius, radius, radius).setPosition(x, y, z);
      swarm.setMatrixAt(i, matrix);
    }
    swarm.instanceMatrix.needsUpdate = true;
  }
  update(0);
  scene.add(swarm);
  return {
    snow,
    setSky(next) {
      sky = next;
    },
    update,
    dispose() {
      swarm.removeFromParent();
      swarm.dispose();
      geometry.dispose();
      material.dispose();
    },
  };
}
