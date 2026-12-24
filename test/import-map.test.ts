import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isAbsolute, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { seedDashFiles } from "../examples/seed-dash/serve.ts";
import { roomClientFiles } from "../src/server/client-files.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const read = (path: string) => readFileSync(root + path, "utf8");
// The script URLs that a host source names, such as "/simwren-predict.js".
const scripts = (path: string) => [...read(path).matchAll(/"(\/[\w-]+\.js)"/g)].map(match => match[1]);

const pages = [
  "templates/starter/index.html",
  "templates/starter/responsive/index.html",
  "templates/arcade/index.html",
];

test("each template import map URL is a package export that dev and deploy serve", () => {
  const { exports } = JSON.parse(read("package.json"));
  const client = Object.keys(roomClientFiles());
  const hosts = {
    "src/dev.ts": [...scripts("src/dev.ts"), ...client],
    "deploy/project.ts": [...scripts("deploy/project.ts"), ...client],
  };
  for (const page of pages) {
    const map = read(page).match(/<script type="importmap">(.*?)<\/script>/)?.[1];
    assert(map, page);
    const imports: Record<string, string> = JSON.parse(map).imports;
    // A module without an entry leaves the page at its first text.
    assert.deepEqual(
      Object.values(imports).sort(),
      scripts("src/dev.ts")
        .filter(url => url?.startsWith("/simwren-"))
        .sort(),
      page,
    );
    for (const [name, url] of Object.entries(imports)) {
      assert(name.startsWith("simwren/"), `${page}: ${name}`);
      assert(exports["./" + name.slice("simwren/".length)], `${page}: ${name} is not a package export`);
      for (const [host, urls] of Object.entries(hosts))
        assert(urls.includes(url), `${host} does not serve ${url} from ${page}`);
    }
  }
});

test("the Docker image includes every browser file of the Seed Dash rooms host", () => {
  const allowed = new Set(
    read("docker/Dockerfile.dockerignore")
      .split("\n")
      .filter(line => line.startsWith("!"))
      .map(line => line.slice(1)),
  );
  const files = { ...seedDashFiles, ...roomClientFiles("/src/client/connection.js") };
  assert(Object.keys(files).includes("/motion.js"));
  for (const [url, [, file]] of Object.entries(files)) {
    // Seed Dash serves files from disk. An inline body has no path to allow.
    assert.equal(typeof file, "string", url);
    if (typeof file !== "string") continue;
    const path = isAbsolute(file) ? relative(root, file) : file;
    assert(allowed.has(path), `${url}: add !${path} to docker/Dockerfile.dockerignore`);
  }
});
