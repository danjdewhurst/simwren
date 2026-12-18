import * as T from "three";
import { GLTFExporter } from "three/addons/exporters/GLTFExporter.js";

export interface AssetProvider {
  source: string;
  permissions: string;
  generate(glaze: string, signal: AbortSignal): Promise<unknown>;
}

// The provider supplies a radial profile and glaze only. Studio owns the exported document.
export const pottery: AssetProvider = {
  source: "Local pottery wheel · original design",
  permissions: "Use, modify and share this model freely.",
  async generate(glaze, signal) {
    signal.throwIfAborted();
    return {
      glaze,
      profile: [
        [0, 0],
        [0.34, 0],
        [0.36, 0.06],
        [0.34, 0.1],
        [0.46, 0.32],
        [0.5, 0.53],
        [0.48, 0.68],
        [0.4, 0.8],
        [0.23, 0.94],
        [0.21, 1.12],
        [0.26, 1.16],
        [0.26, 1.22],
        [0.18, 1.22],
        [0.16, 0.94],
        [0, 0.86],
      ],
    };
  },
};

export async function requestDesign(provider: AssetProvider, glaze: string, signal: AbortSignal) {
  const result = await provider.generate(glaze, signal);
  signal.throwIfAborted();
  if (
    !result ||
    typeof result !== "object" ||
    !("glaze" in result) ||
    result.glaze !== glaze ||
    !/^#[0-9a-f]{6}$/i.test(glaze) ||
    !("profile" in result) ||
    !Array.isArray(result.profile) ||
    result.profile.length < 3 ||
    result.profile.length > 128
  )
    throw new Error("Invalid pottery design.");
  const profile = Array.from(result.profile, point => {
    if (
      !Array.isArray(point) ||
      point.length !== 2 ||
      ![point[0], point[1]].every(n => Number.isFinite(n) && n >= 0 && n <= 4)
    )
      throw new Error("Invalid pottery profile.");
    return new T.Vector2(point[0], point[1]);
  });
  return { glaze, profile };
}

export async function makePot(
  design: Awaited<ReturnType<typeof requestDesign>>,
  segments: number,
  pixels: number,
) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = pixels;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Cannot draw glaze.");
  ctx.scale(pixels / 256, pixels / 256);
  ctx.fillStyle = design.glaze;
  ctx.fillRect(0, 0, 256, 256);
  ctx.fillStyle = "#fff0cc";
  for (const y of [28, 34, 84, 120, 190]) ctx.fillRect(0, y, 256, 3);
  for (let x = 8; x < 256; x += 16) {
    ctx.save();
    ctx.translate(x, 103);
    ctx.rotate(Math.PI / 4);
    ctx.fillRect(-5, -5, 10, 10);
    ctx.restore();
  }
  const map = new T.CanvasTexture(canvas);
  map.colorSpace = T.SRGBColorSpace;
  const geometry = new T.LatheGeometry(design.profile, segments);
  const material = new T.MeshStandardMaterial({ map });
  try {
    const data = await new GLTFExporter().parseAsync(new T.Mesh(geometry, material), { binary: true });
    if (!(data instanceof ArrayBuffer)) throw new Error("Expected GLB.");
    return {
      bytes: new Uint8Array(data),
      triangles: geometry.index?.count
        ? geometry.index.count / 3
        : geometry.getAttribute("position").count / 3,
      pixels,
    };
  } finally {
    geometry.dispose();
    material.dispose();
    map.dispose();
  }
}
