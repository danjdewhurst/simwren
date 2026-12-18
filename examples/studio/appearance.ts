import * as T from "three";
import type { Appearance } from "../../src/level3d.ts";

const directions = { west: [-12, 7], east: [12, -7], north: [-7, -12], south: [7, 12] } as const;

export function applyAppearance(
  scene: T.Scene,
  sun: T.DirectionalLight,
  renderer: T.WebGLRenderer,
  look: Appearance | undefined,
  reducedMotion: boolean,
  heights?: number[][],
) {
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
  if (!look || reducedMotion || look.reduced || look.particles === "none") return;

  // A single instanced draw, independent of camera zoom and display pixel ratio.
  const snow = look.particles === "snow";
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
  let time = 0;
  function update(delta: number) {
    time += delta;
    for (let i = 0; i < count; i++) {
      const phase = i * 2.39996;
      const x = (((i * 137) % 251) / 251) * 26 - 3 + Math.sin(time + phase);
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
    update,
    dispose() {
      swarm.removeFromParent();
      swarm.dispose();
      geometry.dispose();
      material.dispose();
    },
  };
}
