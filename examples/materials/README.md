# Material editor

Run `npm ci` on a fresh checkout, then `npm run build && node dist/examples/materials/serve.js`. Open the local page on port 3189. Set `PORT` to change the port. This example uses the checkout’s Three.js dependency and runs independently of Studio projects.

## Try both samples

1. Start with **Polished teal**. Change **Texture** to **checker**. Connect **Surface → Roughness** to **metalness** to make one scalar drive two properties. Watch the reflections blur.
2. Connect **Normal** to **colour**. The status identifies `Surface.normal`, the last valid surface stays visible, and Save and Export become unavailable. Use **Undo** to restore the wire. The last 80 graph edits and selections stay in memory until reload.
3. Enter a distinct name and select **Save**. Confirm a repeated name to replace that local copy. Undo covers edits and library selections, not saved copies. Saves require Web Locks. If another tab changes the library, export your graph before you reload. The two sample names are reserved. Reload to reopen the last save. Browser storage belongs to this origin and browser profile. Export JSON before you change ports or clear storage. Import accepts one graph up to 16 KiB.
4. Choose **Ripple water** and **Plane**. Pause the moving normal map, then switch renderers. Reduced motion starts paused. Choose **Sphere** to reuse the same material on another mesh.

## Reuse in a Three.js view

Import [createMaterial](material.ts) from the example in a view that uses `three/webgpu`. Supply parsed JSON from **Export JSON**. Use meshes with UVs and normals and supply lights and an environment map for reflections.

<!-- guide: fragment -->
```ts
const finish = createMaterial(data);
hull.material = trim.material = finish.material;
// In the display loop, before render:
finish.update(elapsedSeconds);
// After both meshes release the material:
finish.dispose();
```

[Version 1](graph.ts) has five fixed source nodes and one Surface. Each `links` entry names one compatible source or the empty string for Off. Textures multiply the sRGB hex tint. The normal node controls the strength of a scrolling tangent-space ripple map. Strength, roughness and metalness range from 0 to 1. Off gives no texture, white tint, geometric normals, roughness 0.5 and metalness 0 respectively. The two scalar outputs are interchangeable. Sources have no inputs, so cycles are impossible. Invalid inputs throw `GraphError` with a `node` property.

The shader uses opaque MeshStandardMaterial with procedural grain or checker textures. Water simulates waves through normals. It has no displacement, transparency or refraction. The graph accepts no custom shader code, external images or glTF extensions. The preview reflects a synthetic panorama, not other meshes. This example does not change Studio’s project format.

WebGL 2 is the default. WebGPU needs a secure context and a suitable adapter. Three.js falls back to WebGL 2 if WebGPU cannot initialise. The label below the preview reports the actual backend. After device loss, switch renderer to retry. If neither works, graph edits and JSON export remain available. Different devices can vary in filtering and precision.

After the build, run `CHROME_PATH=/path/to/chrome node test/materials-browser.ts`. The test checks desktop edits, undo, reload, file reuse, motion, a 320 px viewport and forced fallback. It compares the reopened checker sample on both backends at 64 × 64 with a mean absolute RGBA tolerance below 12 out of 255. Check the printed backend before you claim WebGPU coverage. A fallback compares two WebGL runs.
