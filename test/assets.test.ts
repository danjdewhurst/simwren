import assert from "node:assert/strict";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { writeMedia } from "../examples/assets/media.ts";
import { AssetError as BrowserAssetError, openAssets } from "../src/client/assets.ts";
import { AssetError, assetFiles, readAssetList } from "../src/server/assets.ts";
import { createHost } from "../src/server/host.ts";
import { listenHost } from "../src/server/listen.ts";

const example = JSON.parse(readFileSync("examples/assets/assets.json", "utf8"));

function project(t: TestContext, list?: unknown) {
  const root = mkdtempSync(join(tmpdir(), "simwren assets "));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeMedia(root);
  if (list !== undefined)
    writeFileSync(join(root, "assets.json"), typeof list === "string" ? list : JSON.stringify(list));
  return root;
}

function rejects(root: string, path: string | undefined, pattern: RegExp) {
  assert.throws(
    () => assetFiles(root),
    (error: unknown) => {
      assert(error instanceof AssetError);
      assert.equal(error.code, "assets");
      assert.equal(error.path, path);
      assert.match(error.reason, pattern);
      assert(error.nextStep.length > 10);
      assert.equal(error.message, error.reason + " " + error.nextStep);
      return true;
    },
  );
}

test("a project without assets.json serves only an empty asset list", t => {
  const files = assetFiles(project(t));
  assert.deepEqual(Object.keys(files), ["/simwren-assets.json"]);
  const [type, body] = files["/simwren-assets.json"] ?? [];
  assert.equal(type, "application/json");
  assert.deepEqual(JSON.parse(Buffer.from(body as Uint8Array).toString()), { version: 1, assets: [] });
});

test("each declared asset gets one route, a MIME type and a manifest entry without its file path", t => {
  const root = project(t, example);
  const files = assetFiles(root);
  assert.deepEqual(files["/assets/wren"], ["image/png", join(root, "assets/wren.png")]);
  assert.deepEqual(files["/assets/lamps"], ["image/png", join(root, "assets/lamps.png")]);
  assert.deepEqual(files["/assets/star"], ["font/ttf", join(root, "assets/star.ttf")]);
  assert.deepEqual(files["/assets/chime"], ["audio/wav", join(root, "assets/chime.wav")]);
  assert.equal(Object.keys(files).length, 5);
  const manifest = JSON.parse(Buffer.from(files["/simwren-assets.json"]?.[1] as Uint8Array).toString());
  assert.deepEqual(manifest, {
    version: 1,
    assets: [
      { name: "wren", type: "image", url: "/assets/wren" },
      { name: "lamps", type: "sheet", frameWidth: 16, frameHeight: 16, url: "/assets/lamps" },
      { name: "star", type: "font", family: "Last Light Icons", url: "/assets/star" },
      { name: "chime", type: "audio", url: "/assets/chime" },
    ],
  });
  // Optional family defaults to the name. Upper case extensions and boundary sizes are valid.
  cpSync(join(root, "assets/star.ttf"), join(root, "assets/STAR.TTF"));
  const name = "a".repeat(64);
  writeFileSync(
    join(root, "assets.json"),
    JSON.stringify({
      version: 1,
      assets: [
        { name, type: "font", file: "assets/STAR.TTF" },
        { name: "big", type: "sheet", file: "assets/lamps.png", frameWidth: 4096, frameHeight: 1 },
        { name: "same-file", type: "image", file: "assets/lamps.png" },
      ],
    }),
  );
  assert.deepEqual(readAssetList(root)[0], { name, type: "font", file: "assets/STAR.TTF", family: name });
  assert.equal(assetFiles(root)["/assets/" + name]?.[0], "font/ttf");
});

test("an invalid asset list names the field at fault and a next step", t => {
  const root = project(t);
  const asset = (fields: object) => ({ version: 1, assets: [{ ...example.assets[0], ...fields }] });
  const cases: [unknown, string | undefined, RegExp][] = [
    ["{", undefined, /not valid JSON/],
    [{ version: 2, assets: [] }, "$", /"version": 1/],
    [{ version: 1, assets: [], extra: true }, "$", /only/],
    [{ version: 1, assets: {} }, "$", /assets/],
    [{ version: 1, assets: [null] }, "$.assets[0]", /object/],
    [
      { version: 1, assets: [example.assets[0], example.assets[1], { ...example.assets[2], name: "wren" }] },
      "$.assets[2].name",
      /Duplicate asset name "wren" at \$\.assets\[0\] and \$\.assets\[2\]/,
    ],
    [asset({ name: "a".repeat(65) }), "$.assets[0].name", /1 to 64/],
    [asset({ name: "-wren" }), "$.assets[0].name", /start with a letter/],
    [asset({ name: "../wren" }), "$.assets[0].name", /letters/],
    [asset({ type: "video" }), "$.assets[0].type", /unknown type/],
    [asset({ frames: 4 }), "$.assets[0].frames", /unknown field frames/],
    [asset({ file: "../wren.png" }), "$.assets[0].file", /relative file path/],
    [asset({ file: "/etc/wren.png" }), "$.assets[0].file", /relative file path/],
    [asset({ file: "assets/.wren.png" }), "$.assets[0].file", /relative file path/],
    [asset({ file: "assets\\wren.png" }), "$.assets[0].file", /relative file path/],
    [asset({ file: "assets/chime.wav" }), "$.assets[0].file", /unsupported image file/],
    [
      asset({ file: "assets/missing.png" }),
      "$.assets[0].file",
      /Missing file assets\/missing\.png for asset "wren"/,
    ],
    [
      { version: 1, assets: [{ ...example.assets[1], frameWidth: 0 }] },
      "$.assets[0].frameWidth",
      /1 to 4096/,
    ],
    [
      { version: 1, assets: [{ ...example.assets[1], frameHeight: 4097 }] },
      "$.assets[0].frameHeight",
      /4096/,
    ],
    [{ version: 1, assets: [{ ...example.assets[1], frameWidth: 1.5 }] }, "$.assets[0].frameWidth", /whole/],
    [{ version: 1, assets: [{ ...example.assets[2], family: "a;b" }] }, "$.assets[0].family", /font family/],
    [{ version: 1, assets: Array.from({ length: 257 }, () => null) }, "$.assets", /more than 256/],
  ];
  for (const [list, path, pattern] of cases) {
    writeFileSync(join(root, "assets.json"), typeof list === "string" ? list : JSON.stringify(list));
    rejects(root, path, pattern);
  }
  // A directory with an image name is not a regular file.
  mkdirSync(join(root, "assets/folder.png"));
  writeFileSync(join(root, "assets.json"), JSON.stringify(asset({ file: "assets/folder.png" })));
  rejects(root, "$.assets[0].file", /regular file inside the project/);
});

test("asset files must stay inside the project and within the size limits", t => {
  const root = project(t);
  const outside = project(t);
  const use = (file: string) =>
    writeFileSync(
      join(root, "assets.json"),
      JSON.stringify({ version: 1, assets: [{ name: "wren", type: "image", file }] }),
    );
  symlinkSync(join(outside, "assets/wren.png"), join(root, "assets/linked.png"));
  use("assets/linked.png");
  rejects(root, "$.assets[0].file", /regular file inside the project/);
  symlinkSync(join(outside, "assets"), join(root, "elsewhere"));
  use("elsewhere/wren.png");
  rejects(root, "$.assets[0].file", /regular file inside the project/);

  const large = join(root, "assets/large.png");
  writeFileSync(large, "");
  truncateSync(large, 16 * 1024 * 1024);
  use("assets/large.png");
  assert.equal(readAssetList(root).length, 1);
  truncateSync(large, 16 * 1024 * 1024 + 1);
  rejects(root, "$.assets[0].file", /16 MiB per file or 64 MiB in total/);
  truncateSync(large, 16 * 1024 * 1024);
  const many = Array.from({ length: 5 }, (_, index) => ({
    name: "large" + index,
    type: "image",
    file: "assets/large.png",
  }));
  writeFileSync(join(root, "assets.json"), JSON.stringify({ version: 1, assets: many.slice(0, 4) }));
  assert.equal(readAssetList(root).length, 4);
  writeFileSync(join(root, "assets.json"), JSON.stringify({ version: 1, assets: many }));
  rejects(root, "$.assets[4].file", /64 MiB in total/);

  rmSync(join(root, "assets.json"));
  writeFileSync(join(outside, "assets.json"), JSON.stringify(example));
  symlinkSync(join(outside, "assets.json"), join(root, "assets.json"));
  rejects(root, undefined, /regular file/);
});

test("the host serves each declared file at its name and rejects other paths", async t => {
  const root = project(t, example);
  const game = {
    slots: 1,
    tickMs: 1000,
    initial: () => 0,
    accepts: (_value: unknown): _value is number => false,
    step: (state: number) => state,
  };
  const { port, close } = await listenHost(createHost(game, assetFiles(root)), 0, "127.0.0.1");
  t.after(close);
  const base = "http://127.0.0.1:" + port;
  for (const [name, type, file] of [
    ["wren", "image/png", "wren.png"],
    ["lamps", "image/png", "lamps.png"],
    ["star", "font/ttf", "star.ttf"],
    ["chime", "audio/wav", "chime.wav"],
  ]) {
    const response = await fetch(base + "/assets/" + name);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), type);
    assert.deepEqual(
      Buffer.from(await response.arrayBuffer()),
      readFileSync(join(root, "assets", file ?? "")),
    );
  }
  const manifest = await fetch(base + "/simwren-assets.json");
  assert.equal(manifest.headers.get("content-type"), "application/json");
  assert.equal((await manifest.json()).assets.length, 4);
  for (const path of [
    "/assets/hero",
    "/assets/WREN",
    "/assets/wren/",
    "/assets/wren?v=1",
    "/assets/wren.png",
    "/assets/assets/wren.png",
    "/assets/../assets.json",
    "/assets/%2e%2e/assets.json",
    "/assets.json",
    "/assets/",
    "/simwren-assets.json?x",
  ]) {
    assert.equal((await fetch(base + path)).status, 404, path);
  }
});

// Browser stubs record what the loader decodes, adds and releases.
class Bitmap {
  closed = false;
  width: number;
  height: number;
  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
  }
  close() {
    this.closed = true;
  }
}

function browser(t: TestContext, list: unknown, status = 200) {
  const server = { list, status };
  const requests: string[] = [];
  const bodies: Record<string, string> = {
    "/assets/wren": "image 32 32",
    "/assets/lamps": "image 64 16",
    "/assets/star": "font",
    "/assets/chime": "audio",
  };
  const missing = new Set<string>();
  const fonts = new Set<unknown>();
  const decoded: unknown[] = [];
  const gate: { wait?: Promise<void> } = {};
  const stubs: Record<string, unknown> = {
    fetch: async (url: string) => {
      requests.push(url);
      await gate.wait;
      if (url === "/simwren-assets.json")
        return new Response(JSON.stringify(server.list), { status: server.status });
      if (missing.has(url) || !bodies[url]) return new Response("", { status: 404 });
      return new Response(bodies[url]);
    },
    createImageBitmap: async (blob: Blob) => {
      const [kind, width, height] = (await blob.text()).split(" ");
      if (kind !== "image") throw new Error("decode");
      return new Bitmap(Number(width), Number(height));
    },
    FontFace: class {
      family: string;
      data: ArrayBuffer;
      constructor(family: string, data: ArrayBuffer) {
        this.family = family;
        this.data = data;
      }
      async load() {
        if (new TextDecoder().decode(this.data) !== "font") throw new Error("font");
        return this;
      }
    },
    OfflineAudioContext: class {
      async decodeAudioData(data: ArrayBuffer) {
        const buffer = { context: this, text: new TextDecoder().decode(data) };
        decoded.push(buffer);
        return buffer;
      }
    },
    document: {
      fonts: { add: (face: unknown) => fonts.add(face), delete: (face: unknown) => fonts.delete(face) },
    },
  };
  const previous = Object.keys(stubs).map(
    key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  );
  for (const [key, value] of Object.entries(stubs)) {
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  t.after(() => {
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
  });
  return { server, requests, bodies, missing, fonts, decoded, gate };
}

const manifest = {
  version: 1,
  assets: example.assets.map(({ file: _file, ...asset }: { file: string; name: string }) => ({
    ...asset,
    url: "/assets/" + asset.name,
  })),
};

async function failure(promise: Promise<unknown> | (() => unknown), code: string, pattern: RegExp) {
  try {
    await (typeof promise === "function" ? promise() : promise);
  } catch (error) {
    assert(error instanceof BrowserAssetError, String(error));
    assert.equal(error.code, code);
    assert.match(error.message, pattern);
    return error;
  }
  assert.fail("Expected an asset error.");
}

test("the browser loader decodes each type once by name and describes sprite frames", async t => {
  const stub = browser(t, manifest);
  const assets = await openAssets();
  assert.deepEqual(assets.names, ["wren", "lamps", "star", "chime"]);
  const [image, again] = await Promise.all([assets.image("wren"), assets.image("wren")]);
  assert.equal(image, again);
  assert.deepEqual([image.width, image.height], [32, 32]);
  const sheet = await assets.sheet("lamps");
  assert.deepEqual([sheet.columns, sheet.rows, sheet.count], [4, 1, 4]);
  assert.deepEqual(sheet.frame(0), { x: 0, y: 0, width: 16, height: 16 });
  assert.deepEqual(sheet.frame(3), { x: 48, y: 0, width: 16, height: 16 });
  for (const index of [-1, 4, 1.5, Number.NaN]) assert.throws(() => sheet.frame(index), /from 0 to 3/);
  const face = await assets.font("star");
  assert.equal((face as unknown as { family: string }).family, "Last Light Icons");
  assert(stub.fonts.has(face));
  const context = new OfflineAudioContext(1, 1, 8000);
  const clip = await assets.audio("chime", context);
  assert.deepEqual(clip, { context, text: "audio" });
  assert.equal(await assets.audio("chime"), clip);
  assert.deepEqual(stub.requests, [
    "/simwren-assets.json",
    "/assets/wren",
    "/assets/lamps",
    "/assets/star",
    "/assets/chime",
  ]);
});

test("release closes images, removes fonts and lets a later call load again", async t => {
  const stub = browser(t, manifest);
  const assets = await openAssets();
  const image = await assets.image("wren");
  const sheet = await assets.sheet("lamps");
  const face = await assets.font("star");
  await assets.audio("chime");
  assets.release("wren");
  assert((image as unknown as Bitmap).closed);
  assert(!(sheet.image as unknown as Bitmap).closed);
  const reloaded = await assets.image("wren");
  assert.notEqual(reloaded, image);
  assets.release();
  assert((sheet.image as unknown as Bitmap).closed);
  assert((reloaded as unknown as Bitmap).closed);
  assert(!stub.fonts.has(face));
  assets.release();
  assets.release("chime");
  await assets.audio("chime");
  assert.equal(stub.requests.filter(url => url === "/assets/chime").length, 2);
  await failure(() => assets.release("hero"), "missing", /"hero" is not declared/);

  // A release during a load closes the late result and rejects the pending call.
  let open = () => {};
  stub.gate.wait = new Promise(resolve => {
    open = resolve;
  });
  const pending = assets.image("wren");
  assets.release("wren");
  open();
  await failure(pending, "released", /released before it loaded/);
  stub.gate.wait = undefined;
  assert.equal((await assets.image("wren")).width, 32);
});

test("asset errors identify the name, the cause and a next step", async t => {
  const stub = browser(t, {
    ...manifest,
    assets: [
      ...manifest.assets,
      { name: "bad", type: "sheet", url: "/assets/bad", frameWidth: 10, frameHeight: 16 },
    ],
  });
  stub.bodies["/assets/bad"] = "image 64 16";
  const assets = await openAssets();
  const missing = await failure(assets.image("hero"), "missing", /assets\.json.*Declared: wren, lamps/);
  assert.equal(missing.asset, "hero");
  await failure(assets.image("chime"), "type", /declared as audio\. Load it with assets\.audio\("chime"\)/);
  await failure(assets.sheet("wren"), "type", /assets\.image\("wren"\)/);
  stub.missing.add("/assets/wren");
  await failure(assets.image("wren"), "load", /HTTP 404 for asset "wren".*Restart the host/);
  stub.missing.clear();
  assert.equal((await assets.image("wren")).width, 32);
  stub.bodies["/assets/lamps"] = "audio";
  await failure(assets.sheet("lamps"), "format", /Cannot decode asset "lamps" as an image/);
  stub.bodies["/assets/star"] = "other";
  await failure(assets.font("star"), "format", /as a font/);
  await failure(assets.sheet("bad"), "format", /64×16 pixels.*10×16 frames/);
});

test("the loader rejects a missing or invalid asset list", async t => {
  const stub = browser(t, manifest, 404);
  await failure(openAssets(), "manifest", /HTTP 404.*simwren dev/);
  stub.server.status = 200;
  for (const invalid of [
    null,
    { version: 2, assets: [] },
    { version: 1, assets: [{ name: "wren", type: "video", url: "/assets/wren" }] },
    { version: 1, assets: [{ name: "wren", type: "image", url: "https://example.invalid/wren" }] },
    {
      version: 1,
      assets: [{ name: "lamps", type: "sheet", url: "/assets/lamps", frameWidth: 0, frameHeight: 1 }],
    },
    { version: 1, assets: [manifest.assets[0], manifest.assets[0]] },
  ]) {
    stub.server.list = invalid;
    await failure(openAssets(), "manifest", /is invalid/);
  }
  stub.server.list = { version: 1, assets: [] };
  const empty = await openAssets();
  await failure(empty.audio("chime"), "missing", /Declared: none/);
});
