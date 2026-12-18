import * as T from "three";
import type { Asset } from "../../src/level3d.ts";
import { importGLTF } from "./editor.ts";
import { load, release } from "./gltf.ts";
import { type AssetProvider, fileProvider, pottery, requestDesign, makePot } from "./pottery.ts";

async function preview(asset: Asset, signal: AbortSignal) {
  if (!asset.gltf) throw new Error("Missing model.");
  const { model, size, base } = await load(asset.gltf);
  try {
    signal.throwIfAborted();
    const renderer = new T.WebGLRenderer({ antialias: true });
    try {
      renderer.setSize(600, 460);
      renderer.setClearColor(0xeaf2ee);
      const camera = new T.OrthographicCamera(-1, 1, 0.77, -0.77, 0.1, 20);
      const dimensions = new T.Vector3(asset.width, asset.height, asset.depth);
      const center = base.clone();
      center.y += size.y / 2;
      const scene = new T.Scene();
      model.scene.position.copy(center).negate();
      const placement = new T.Group();
      placement.scale.copy(dimensions).divide(size);
      placement.add(model.scene);
      scene.add(placement);
      camera.zoom = 1.34 / dimensions.length();
      camera.updateProjectionMatrix();
      camera.position.set(4, 4, 8);
      camera.lookAt(0, 0, 0);
      const key = new T.DirectionalLight(0xfff6ed, 2.6);
      key.position.set(3, 4, 1);
      scene.add(key, new T.HemisphereLight(0xffffff, 0xffe3cb, 1.6));
      renderer.render(scene, camera);
      return renderer.domElement.toDataURL();
    } finally {
      renderer.dispose();
      renderer.forceContextLoss();
    }
  } finally {
    release(model);
  }
}

export function reviewAsset(
  dialog: HTMLDialogElement,
  id: string,
  accept: (asset: Asset) => void,
  provider: AssetProvider = pottery,
) {
  function control<T extends HTMLElement = HTMLElement>(selector: string) {
    const node = dialog.querySelector<T>(selector);
    if (!node) throw new Error("Missing review control " + selector);
    return node;
  }
  const glaze = control<HTMLSelectElement>("select");
  const geometry = control<HTMLInputElement>("#reduceMesh");
  const texture = control<HTMLInputElement>("#reduceTexture");
  const image = control<HTMLImageElement>("img");
  const status = control("output");
  const approve = control<HTMLButtonElement>("#approveAsset");
  const input = control<HTMLInputElement>("input[type=file]");
  input.value = "";
  control<HTMLDetailsElement>("details").open = false;
  let cached:
    | {
        file: File | undefined;
        glaze: string;
        design: Awaited<ReturnType<typeof requestDesign>>;
        origin: AssetProvider;
      }
    | undefined;
  let job: AbortController | undefined;
  let candidate: Asset | undefined;
  async function update() {
    job?.abort();
    job = new AbortController();
    const { signal } = job;
    candidate = undefined;
    approve.disabled = true;
    image.hidden = true;
    status.textContent = "Preparing preview…";
    const segments = geometry.checked ? 12 : 48;
    const pixels = texture.checked ? 64 : 256;
    try {
      const file = input.files?.[0];
      control("p").textContent = file ? "Local profile" : provider.source + " · " + id;
      control("small").textContent = file ? "Check permissions before import." : provider.permissions;
      if (file && file.size > 16384) throw new Error("Use at most 16 KiB.");
      if (!cached || cached.file !== file || cached.glaze !== glaze.value) {
        const origin = file
          ? fileProvider(new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()))
          : provider;
        signal.throwIfAborted();
        const design = await requestDesign(origin, glaze.value, signal);
        signal.throwIfAborted();
        cached = { file, glaze: glaze.value, design, origin };
      }
      const { design, origin } = cached;
      control("p").textContent = origin.source + " · " + id;
      control("small").textContent = origin.permissions;
      const before = await makePot(design, 48, 256);
      signal.throwIfAborted();
      const after = segments === 48 && pixels === 256 ? before : await makePot(design, segments, pixels);
      signal.throwIfAborted();
      const asset = await importGLTF(after.bytes, id);
      signal.throwIfAborted();
      const url = await preview(asset, signal);
      signal.throwIfAborted();
      image.src = url;
      await image.decode();
      signal.throwIfAborted();
      image.hidden = false;
      status.textContent = `Triangles    ${before.triangles} → ${after.triangles}\nTexture    256 × 256 → ${pixels} × ${pixels} px\nGLB    ${before.bytes.length} → ${after.bytes.length} bytes`;
      candidate = asset;
      approve.disabled = false;
    } catch {
      if (!signal.aborted)
        status.textContent = input.files?.length
          ? "Invalid profile. Check the JSON fields and dimensions (16 KiB maximum)."
          : "Cannot prepare this model. Change the settings or cancel.";
    }
  }
  function cancel() {
    job?.abort();
    cached = undefined;
    input.value = "";
    candidate = undefined;
    image.removeAttribute("src");
    dialog.close();
  }
  dialog.oncancel = event => {
    if (event.target === dialog) cancel();
  };
  control("button").onclick = cancel;
  dialog.onchange = update;
  approve.onclick = () => {
    if (!candidate) return;
    try {
      accept(candidate);
      cancel();
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : "Cannot import model.";
    }
  };
  dialog.showModal();
  void update();
}
