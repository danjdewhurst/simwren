import * as T from "three";
import type { Asset } from "../../src/level3d.ts";
import { importGLTF } from "./editor.ts";
import { load, release } from "./gltf.ts";
import { type AssetProvider, pottery, requestDesign, makePot } from "./pottery.ts";

async function preview(data: string, signal: AbortSignal) {
  const { model } = await load(data);
  try {
    signal.throwIfAborted();
    const renderer = new T.WebGLRenderer({ antialias: true });
    try {
      renderer.setSize(600, 460);
      renderer.setClearColor(0xeaf2ee);
      const camera = new T.OrthographicCamera(-1, 1, 0.77, -0.77, 0.1, 20);
      camera.position.set(2, 2, 4);
      camera.lookAt(0, 0.61, 0);
      const key = new T.DirectionalLight(0xfff6ed, 2.6);
      key.position.set(3, 4, 1);
      model.scene.add(key, new T.HemisphereLight(0xffffff, 0xffe3cb, 1.6));
      renderer.render(model.scene, camera);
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
  control("p").textContent = provider.source + " · " + id;
  control("small").textContent = provider.permissions;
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
      const design = await requestDesign(provider, glaze.value, signal);
      const before = await makePot(design, 48, 256);
      signal.throwIfAborted();
      const after = segments === 48 && pixels === 256 ? before : await makePot(design, segments, pixels);
      signal.throwIfAborted();
      const asset = await importGLTF(after.bytes, id);
      signal.throwIfAborted();
      if (!asset.gltf) throw new Error("Missing model.");
      const url = await preview(asset.gltf, signal);
      signal.throwIfAborted();
      image.src = url;
      image.hidden = false;
      status.textContent = `Triangles    ${before.triangles} → ${after.triangles}\nTexture    256 × 256 → ${pixels} × ${pixels} px\nGLB    ${before.bytes.length} → ${after.bytes.length} bytes`;
      candidate = asset;
      approve.disabled = false;
    } catch {
      if (!signal.aborted) status.textContent = "Cannot prepare this model. Change the settings or cancel.";
    }
  }
  function cancel() {
    job?.abort();
    candidate = undefined;
    image.removeAttribute("src");
    dialog.close();
  }
  dialog.oncancel = cancel;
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
