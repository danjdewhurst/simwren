import assert from "node:assert/strict";
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { type IncomingMessage, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { gunzipSync } from "node:zlib";
import { writeMedia } from "../examples/assets/media.ts";
import { AssetError as BrowserAssetError, openAssets } from "../src/client/assets.ts";
import { AssetListError, assetFiles, readAssetList } from "../src/server/assets.ts";
import { createHost, createRoomHost } from "../src/server/host.ts";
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
      assert(error instanceof AssetListError);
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
  // The routes carry the bytes read once at this call. A later change to a file needs a new call.
  const before = readFileSync(join(root, "assets/wren.png"));
  writeFileSync(join(root, "assets/wren.png"), "changed");
  for (const [name, type, file] of [
    ["wren", "image/png", before],
    ["lamps", "image/png", readFileSync(join(root, "assets/lamps.png"))],
    ["star", "font/ttf", readFileSync(join(root, "assets/star.ttf"))],
    ["chime", "audio/wav", readFileSync(join(root, "assets/chime.wav"))],
  ] as const) {
    const [mime, body] = files["/assets/" + name] ?? [];
    assert.equal(mime, type);
    assert(body instanceof Uint8Array);
    assert.deepEqual(Buffer.from(body), file);
  }
  writeFileSync(join(root, "assets/wren.png"), before);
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
    [asset({ file: `assets/${"a".repeat(250)}.png` }), "$.assets[0].file", /relative file path/],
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
    [{ version: 1, assets: [{ ...example.assets[2], family: null }] }, "$.assets[0].family", /font family/],
    [{ version: 1, assets: [{ ...example.assets[2], family: 7 }] }, "$.assets[0].family", /font family/],
    [asset({ file: "png" }), "$.assets[0].file", /unsupported image file: png/],
    [asset({ file: "assets.png/wren" }), "$.assets[0].file", /unsupported image file/],
    [{ version: 1, assets: Array.from({ length: 257 }, () => null) }, "$.assets", /more than 256/],
  ];
  for (const [list, path, pattern] of cases) {
    writeFileSync(join(root, "assets.json"), typeof list === "string" ? list : JSON.stringify(list));
    rejects(root, path, pattern);
  }
  // The next step names the allowed characters and the length limit, because the reason does not.
  writeFileSync(join(root, "assets.json"), JSON.stringify(asset({ file: "assets/my hero.png" })));
  assert.throws(() => assetFiles(root), /up to 256 characters: ASCII letters, digits, dots, hyphens/);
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
  // A final link fails even when it resolves inside the project. A linked directory inside the project passes.
  symlinkSync(join(root, "assets/wren.png"), join(root, "assets/inside.png"));
  use("assets/inside.png");
  rejects(root, "$.assets[0].file", /regular file inside the project/);
  symlinkSync(join(root, "assets"), join(root, "images"));
  use("images/wren.png");
  assert.equal(readAssetList(root).length, 1);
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

test("a named pipe in place of an asset fails at once instead of blocking the host", {
  skip: process.platform === "win32",
}, t => {
  const root = project(t);
  execFileSync("mkfifo", [join(root, "assets/pipe.png")]);
  writeFileSync(
    join(root, "assets.json"),
    JSON.stringify({ version: 1, assets: [{ name: "pipe", type: "image", file: "assets/pipe.png" }] }),
  );
  rejects(root, "$.assets[0].file", /regular file inside the project/);
  assert.throws(() => readAssetList(root), AssetListError);
});

test("an unreadable list or asset file reports the assets code", {
  skip: process.platform === "win32" || process.getuid?.() === 0,
}, t => {
  const root = project(t, example);
  chmodSync(join(root, "assets/chime.wav"), 0);
  rejects(root, "$.assets[3].file", /Cannot read assets\/chime\.wav for asset "chime": EACCES/);
  assert.throws(() => readAssetList(root), AssetListError);
  chmodSync(join(root, "assets.json"), 0);
  rejects(root, undefined, /Cannot read assets\.json: EACCES/);
});

test("host responses carry nosniff, no-cache and a content ETag that answers 304", async t => {
  const game = {
    slots: 1,
    tickMs: 1000,
    initial: () => 0,
    accepts: (_value: unknown): _value is number => false,
    step: (state: number) => state,
  };
  // A view into a larger buffer serves only its own bytes.
  const shared = new Uint8Array([1, 2, 3, 4, 5, 6]);
  const root = project(t);
  writeFileSync(join(root, "page.html"), "<p>hi</p>");
  const host = createHost(game, {
    "/": ["text/html", join(root, "page.html")],
    "/part": ["application/octet-stream", shared.subarray(2, 4)],
    "/same": ["application/octet-stream", new Uint8Array([3, 4])],
  });
  const { port, close } = await listenHost(host, 0, "127.0.0.1");
  t.after(close);
  const base = "http://127.0.0.1:" + port;
  const part = await fetch(base + "/part");
  assert.deepEqual(new Uint8Array(await part.arrayBuffer()), new Uint8Array([3, 4]));
  assert.equal(part.headers.get("x-content-type-options"), "nosniff");
  assert.equal(part.headers.get("cache-control"), "no-cache");
  const etag = part.headers.get("etag") ?? "";
  assert.match(etag, /^"[\w-]{43}"$/);
  assert.equal((await fetch(base + "/same")).headers.get("etag"), etag);
  const page = await fetch(base + "/");
  assert.equal(page.headers.get("content-type"), "text/html; charset=utf-8");
  assert.notEqual(page.headers.get("etag"), etag);
  await page.text();
  for (const header of [etag, `W/${etag}`, `"other", ${etag}`, "*"]) {
    const cached = await fetch(base + "/part", { headers: { "If-None-Match": header } });
    assert.equal(cached.status, 304, header);
    assert.equal(cached.headers.get("etag"), etag);
    assert.equal(cached.headers.get("x-content-type-options"), "nosniff");
    assert.equal(cached.headers.get("cache-control"), "no-cache");
    assert.equal((await cached.arrayBuffer()).byteLength, 0);
  }
  const stale = await fetch(base + "/part", { headers: { "If-None-Match": '"other"' } });
  assert.equal(stale.status, 200);
  assert.equal((await stale.arrayBuffer()).byteLength, 2);
  assert.equal((await fetch(base + "/missing", { headers: { "If-None-Match": "*" } })).status, 404);
});

test("the host compresses larger text assets for a client that accepts gzip", async t => {
  const game = {
    slots: 1,
    tickMs: 1000,
    initial: () => 0,
    accepts: (_value: unknown): _value is number => false,
    step: (state: number) => state,
  };
  const text = Buffer.from("const seed = 1;\n".repeat(200));
  const host = createHost(game, {
    "/client.js": ["text/javascript", text],
    "/list.json": ["application/json", text],
    "/rules.wasm": ["application/wasm", text],
    "/wren.svg": ["image/svg+xml", text],
    "/star.svg": ["image/svg+xml", text],
    "/wren.png": ["image/png", text],
    "/star.ttf": ["font/ttf", text],
    "/limit.js": ["text/javascript", text.subarray(0, 1024)],
    "/over.js": ["text/javascript", text.subarray(0, 1025)],
  });
  const { port, close } = await listenHost(host, 0, "127.0.0.1");
  t.after(close);
  // Fetch decodes the body and adds its own Accept-Encoding, so read the raw response.
  async function get(path: string, headers: Record<string, string> = {}, method = "GET") {
    const sent = request({ host: "127.0.0.1", port, path, method, headers }).end();
    const [response] = (await once(sent, "response")) as [IncomingMessage];
    const chunks: Buffer[] = [];
    for await (const chunk of response) chunks.push(chunk);
    return { status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) };
  }

  const plain = await get("/client.js");
  const etag = String(plain.headers.etag);
  assert.match(etag, /^"[\w-]{43}"$/);
  assert.equal(plain.headers["content-encoding"], undefined);
  assert.equal(plain.headers.vary, "Accept-Encoding");
  assert.deepEqual(plain.body, text);

  for (const accept of ["gzip", "GZIP", "br, gzip;q=0.5", "deflate , gzip ; q=1.0", "*", "br;q=0, *;q=0.1"]) {
    const packed = await get("/client.js", { "Accept-Encoding": accept });
    assert.equal(packed.status, 200, accept);
    assert.equal(packed.headers["content-encoding"], "gzip", accept);
    assert.equal(packed.headers.etag, "W/" + etag);
    assert.equal(packed.headers.vary, "Accept-Encoding");
    assert.equal(packed.headers["content-type"], "text/javascript; charset=utf-8");
    assert.equal(packed.headers["x-content-type-options"], "nosniff");
    assert.equal(packed.headers["cache-control"], "no-cache");
    assert(packed.body.length < text.length / 10);
    assert.deepEqual(gunzipSync(packed.body), text);
  }
  for (const accept of [
    "",
    "identity",
    "br, deflate",
    "gzip;q=0",
    "gzip; q=0.000",
    "*;q=0",
    "gzip;q=0, *",
    "gzip;q=x",
    "identity;q=1, gzip;q=0.1",
    "gzipped",
  ]) {
    const response = await get("/client.js", { "Accept-Encoding": accept });
    assert.equal(response.headers["content-encoding"], undefined, accept);
    assert.equal(response.headers.etag, etag, accept);
    assert.equal(response.headers.vary, "Accept-Encoding");
    assert.deepEqual(response.body, text);
  }

  const gzip = { "Accept-Encoding": "gzip" };
  for (const path of ["/list.json", "/rules.wasm", "/wren.svg", "/over.js"]) {
    const response = await get(path, gzip);
    assert.equal(response.headers["content-encoding"], "gzip", path);
  }
  for (const path of ["/wren.png", "/star.ttf", "/limit.js"]) {
    const response = await get(path, gzip);
    assert.equal(response.headers["content-encoding"], undefined, path);
    assert.equal(response.headers.vary, undefined, path);
    assert.match(String(response.headers.etag), /^"/, path);
  }

  // Both forms of the tag name the same content, so a client can change its accepted codings.
  for (const tag of [etag, "W/" + etag]) {
    for (const [headers, expected] of [
      [gzip, "W/" + etag],
      [{}, etag],
    ] as const) {
      const cached = await get("/client.js", { ...headers, "If-None-Match": tag });
      assert.equal(cached.status, 304);
      assert.equal(cached.headers.etag, expected);
      assert.equal(cached.headers.vary, "Accept-Encoding");
      assert.equal(cached.headers["content-encoding"], undefined);
      assert.equal(cached.body.length, 0);
    }
  }
  assert.equal((await get("/client.js", { ...gzip, "If-None-Match": 'W/"other"' })).status, 200);

  // Requests that arrive during the first compression share it.
  const together = await Promise.all(Array.from({ length: 8 }, () => get("/star.svg", gzip)));
  for (const response of together) assert.deepEqual(gunzipSync(response.body), text);

  const head = await get("/client.js", gzip, "HEAD");
  assert.equal(head.status, 200);
  assert.equal(head.headers["content-encoding"], "gzip");
  assert.equal(head.headers.etag, "W/" + etag);
  assert.equal(head.body.length, 0);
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
    "/assets/wren.png",
    "/assets/assets/wren.png",
    "/assets/../assets.json",
    "/assets/%2e%2e/assets.json",
    "/assets.json",
    "/assets/",
  ]) {
    assert.equal((await fetch(base + path)).status, 404, path);
  }
});

test("a shared link with a query string serves the same page", async t => {
  const game = {
    slots: 1,
    tickMs: 1000,
    initial: () => 0,
    accepts: (_value: unknown): _value is number => false,
    step: (state: number) => state,
  };
  const seen: (string | undefined)[] = [];
  const host = createRoomHost(
    game,
    {
      "/": ["text/html", Buffer.from("page")],
      "/client.js": ["text/javascript", Buffer.from("script")],
      "/client.js?v=2": ["text/javascript", Buffer.from("second script")],
      "/private.js": ["text/javascript", Buffer.from("private script")],
    },
    {
      allowRequest: request => {
        seen.push(request.url);
        return !request.url?.includes("denied") && request.url !== "/private.js";
      },
    },
  );
  const { port, close } = await listenHost(host, 0, "127.0.0.1");
  t.after(close);
  const get = (path: string) => fetch(`http://127.0.0.1:${port}${path}`);
  for (const [path, body] of [
    ["/", "page"],
    ["/?", "page"],
    ["/?fbclid=abc", "page"],
    ["/?utm_source=x&next=/a?b", "page"],
    ["/client.js?v=1", "script"],
    ["/client.js?v=2", "second script"],
  ] as const) {
    const response = await get(path);
    assert.equal(response.status, 200, path);
    assert.equal(await response.text(), body, path);
  }
  for (const path of ["/missing?fbclid=abc", "/client.js/?v=1", "/%3Ffbclid=abc"])
    assert.equal((await get(path)).status, 404, path);
  // A query does not avoid a policy that denies the path.
  for (const path of ["/private.js", "/private.js?x"]) assert.equal((await get(path)).status, 403, path);
  assert.deepEqual(seen.slice(-2), ["/private.js?x", "/private.js"]);
  // The policy receives the original URL, before the lookup.
  assert.equal((await get("/?denied")).status, 403);
  assert.equal(seen.at(-1), "/?denied");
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
  const server: { list: unknown; status: number; text?: string } = { list, status };
  const requests: string[] = [];
  const offline = new Set<string>();
  const bitmaps: Bitmap[] = [];
  const added: unknown[] = [];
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
    fetch: async (url: string, init?: RequestInit) => {
      requests.push(url);
      init?.signal?.throwIfAborted();
      await gate.wait;
      if (offline.has(url)) throw new TypeError("Failed to fetch");
      if (url === "/simwren-assets.json")
        return new Response(server.text ?? JSON.stringify(server.list), { status: server.status });
      if (missing.has(url) || !bodies[url]) return new Response("", { status: 404 });
      return new Response(bodies[url]);
    },
    createImageBitmap: async (blob: Blob) => {
      const [kind, width, height] = (await blob.text()).split(" ");
      if (kind !== "image") throw new Error("decode");
      const bitmap = new Bitmap(Number(width), Number(height));
      bitmaps.push(bitmap);
      return bitmap;
    },
    FontFace: class {
      family: string;
      data: ArrayBuffer;
      constructor(family: string, data: ArrayBuffer) {
        this.family = family;
        this.data = data;
      }
      async load() {
        const text = new TextDecoder().decode(this.data);
        // Like Firefox, reject an unquoted family word that is not a CSS identifier.
        const plain = !this.family.startsWith('"');
        if (text === "syntax" || (plain && /(^|\s)\d/.test(this.family)))
          throw new DOMException("Invalid family", "SyntaxError");
        if (text !== "font") throw new Error("font");
        return this;
      }
    },
    OfflineAudioContext: class {
      async decodeAudioData(data: ArrayBuffer) {
        if (new TextDecoder().decode(data) !== "audio")
          throw new DOMException("Unable to decode", "EncodingError");
        const buffer = { context: this, text: new TextDecoder().decode(data) };
        decoded.push(buffer);
        return buffer;
      }
    },
    document: {
      fonts: {
        add: (face: unknown) => {
          added.push(face);
          fonts.add(face);
        },
        delete: (face: unknown) => fonts.delete(face),
      },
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
  return { server, requests, bodies, missing, offline, fonts, added, bitmaps, decoded, gate };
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

function hold(stub: ReturnType<typeof browser>) {
  let open = () => {};
  stub.gate.wait = new Promise(resolve => {
    open = resolve;
  });
  return () => {
    stub.gate.wait = undefined;
    open();
  };
}

test("a release during a pending load always rejects with released and frees the late result", async t => {
  const stub = browser(t, manifest);
  const assets = await openAssets();

  // The late font leaves document.fonts, and late bitmaps close.
  let open = hold(stub);
  const font = assets.font("star");
  const sheet = assets.sheet("lamps");
  const image = assets.image("wren");
  const audio = assets.audio("chime");
  assets.release();
  open();
  for (const pending of [font, sheet, image, audio]) await failure(pending, "released", /released before/);
  assert.equal(stub.added.length, 1);
  assert.equal(stub.fonts.size, 0);
  assert.equal(stub.bitmaps.length, 2);
  assert(stub.bitmaps.every(bitmap => bitmap.closed));

  // A failure that arrives after the release still reports the release, with the failure as its cause.
  open = hold(stub);
  stub.missing.add("/assets/wren");
  stub.offline.add("/assets/star");
  stub.bodies["/assets/chime"] = "noise";
  const failed = [assets.image("wren"), assets.font("star"), assets.audio("chime")];
  assets.release();
  open();
  for (const [index, pending] of failed.entries()) {
    const error = await failure(pending, "released", /released before/);
    assert(error.cause instanceof BrowserAssetError, String(index));
    assert.equal((error.cause as BrowserAssetError).code, index === 2 ? "format" : "load");
  }
  stub.missing.clear();
  stub.offline.clear();
  stub.bodies["/assets/chime"] = "audio";

  // A new load after the release starts fresh and survives the old load's rejection.
  open = hold(stub);
  const old = assets.image("wren");
  assets.release("wren");
  const fresh = assets.image("wren");
  assert.notEqual(old, fresh);
  open();
  await failure(old, "released", /released before/);
  const bitmap = await fresh;
  assert(!(bitmap as unknown as Bitmap).closed);
  assert.equal(await assets.image("wren"), bitmap);
});

test("the loader wraps network, body and decode failures with a code and cause", async t => {
  const stub = browser(t, manifest);
  stub.offline.add("/simwren-assets.json");
  const list = await failure(openAssets(), "manifest", /Cannot read the asset list/);
  assert(list.cause instanceof TypeError);
  stub.offline.clear();
  stub.server.text = "{";
  await failure(openAssets(), "manifest", /Cannot read the asset list/);
  stub.server.text = undefined;

  // An aborted signal stops the list request and rejects with the abort reason.
  const controller = new AbortController();
  controller.abort(new Error("stopped"));
  await assert.rejects(openAssets({ signal: controller.signal }), /stopped/);

  const assets = await openAssets();
  stub.offline.add("/assets/wren");
  const fetchFailure = await failure(assets.image("wren"), "load", /Cannot fetch asset "wren"/);
  assert(fetchFailure.cause instanceof TypeError);
  stub.offline.clear();

  // A body that fails while it streams is a load failure.
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      new ReadableStream({
        pull(controller) {
          controller.error(new TypeError("network lost"));
        },
      }),
    );
  for (const pending of [assets.image("wren"), assets.font("star"), assets.audio("chime")]) {
    const error = await failure(pending, "load", /Cannot read asset/);
    assert.match(String((error.cause as Error).message), /network lost/);
  }
  globalThis.fetch = realFetch;

  stub.bodies["/assets/chime"] = "noise";
  const audio = await failure(assets.audio("chime"), "format", /Cannot decode asset "chime" as audio/);
  assert.equal((audio.cause as DOMException).name, "EncodingError");
  // A family that CSS rejects without quotes loads quoted and escaped.
  const digits = { name: "digits", type: "font", url: "/assets/star", family: "8bit Icons" };
  stub.server.list = { ...manifest, assets: [...manifest.assets, digits] };
  const quoted = await (await openAssets()).font("digits");
  assert.equal((quoted as unknown as { family: string }).family, '"8bit Icons"');
  assert(stub.fonts.has(quoted));
  stub.server.list = manifest;
  stub.bodies["/assets/star"] = "syntax";
  await failure(assets.font("star"), "format", /rejects font family "Last Light Icons" of asset "star"/);

  // A sheet that does not divide into frames closes its bitmap.
  const bad = { name: "bad", type: "sheet", url: "/assets/bad", frameWidth: 10, frameHeight: 16 };
  stub.server.list = { ...manifest, assets: [...manifest.assets, bad] };
  stub.bodies["/assets/bad"] = "image 64 16";
  const sheets = await openAssets();
  await failure(sheets.sheet("bad"), "format", /does not divide/);
  assert.equal(stub.bitmaps.at(-1)?.closed, true);
});
