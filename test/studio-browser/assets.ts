import { validateGLTF } from "../../src/gltf.ts";
import assert from "node:assert/strict";
import { type StudioFixture, exportLevel } from "./fixture.ts";

export async function assets({ open }: StudioFixture) {
  const editor = await open();
  await editor.setViewportSize({ width: 1280, height: 860 });
  const review = editor.locator("#assetReview");
  const initial = (await exportLevel(editor)).level;
  await editor.click("#generateAsset");
  await review.getByText("Cancel").click();
  assert.deepEqual((await exportLevel(editor)).level, initial);
  await editor.click("#generateAsset");
  await review.locator("img").waitFor();
  const first = await review.locator("img").getAttribute("src");
  assert(first?.startsWith("data:image/png"));
  await review.locator("select").selectOption("#345394");
  await review.locator("#reduceMesh").uncheck();
  await review.locator("#reduceTexture").uncheck();
  await review.locator("output").filter({ hasText: "256 × 256 → 256 × 256" }).waitFor();
  assert.match(await review.locator("output").innerText(), /1344 → 1344/);
  assert.notEqual(await review.locator("img").getAttribute("src"), first);
  await review.locator("#reduceMesh").check();
  await review.locator("#reduceTexture").check();
  await review.locator("output").filter({ hasText: "256 × 256 → 64 × 64" }).waitFor();
  if (process.env.ASSET_SCREENSHOT) await editor.screenshot({ path: "docs/assets/asset-review-after.png" });
  await editor.click("#approveAsset");
  const asset = (await exportLevel(editor)).level.assets.at(-1);
  assert.equal(asset?.id, "vase1");
  assert(asset?.gltf);
  assert.equal(validateGLTF(asset.gltf), 336);
  const bytes = Buffer.from(asset.gltf, "base64");
  const png = bytes.indexOf(Buffer.from("89504e470d0a1a0a", "hex"));
  assert(png > 0);
  assert.equal(bytes.readUInt32BE(png + 16), 64);
  assert.equal(bytes.readUInt32BE(png + 20), 64);
  await editor.click("#undo");
  await editor.click("#generateAsset");
  await review.locator("summary").click();
  const profile = (data: unknown) =>
    review.getByLabel("Profile JSON").setInputFiles({
      name: "design.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(data)),
    });
  await profile({});
  await review.getByText(/Invalid profile/).waitFor();
  assert(await editor.isDisabled("#approveAsset"));
  await profile({
    source: "Studio test",
    token: "unused-fixture-field",
    permissions: "Test use only",
    profile: [
      [0, 0],
      [0.4, 0],
      [0.6, 0.4],
      [0.55, 0.4],
      [0, 0.1],
    ],
  });
  await review.getByText(/Declared permissions · Test use only/).waitFor();
  await review.locator("output").filter({ hasText: "384 → 96" }).waitFor();
  await review.getByLabel("Profile JSON").dispatchEvent("cancel", { bubbles: true });
  assert(await review.isVisible());
  // The approved bowl is 0.5 units tall after import. The unscaled bowl appears too flat.
  const silhouette = await review.locator("img").evaluate(node => {
    const img = node as HTMLImageElement;
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("No canvas context");
    ctx.drawImage(img, 0, 0);
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    let first = canvas.height,
      last = 0;
    for (let y = 0; y < canvas.height; y++) {
      if (data[(y * canvas.width + canvas.width / 2) * 4] === data[0]) continue;
      first = Math.min(first, y);
      last = y;
    }
    return last - first;
  });
  assert(silhouette > 195 && silhouette < 225, "Preview must use the imported height");
  await editor.click("#approveAsset");
  const custom = await exportLevel(editor);

  const model = custom.level.assets.at(-1);
  assert(model?.gltf);
  assert.equal(model.height, 0.5);
  for (const value of ["Test use only", "Studio test", "unused-fixture-field"]) {
    assert(!custom.bytes.includes(value));
    assert(!Buffer.from(model.gltf, "base64").includes(value));
  }
  assert.equal(validateGLTF(model.gltf), 96);
  await editor.click("#undo");
  assert.deepEqual((await exportLevel(editor)).level, initial);
  await editor.close();
}
