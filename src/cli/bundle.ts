import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";

// Protocol 1 sends the fresh output tree, never the author's working directory.
export const maxTransfer = 112 * 1024 * 1024;
export const digest = (body: Buffer) => createHash("sha256").update(body).digest("hex");
export function bundle(app: string) {
  const files: [string, string][] = [];
  let size = 0;
  for (const entry of readdirSync(app, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    if (!entry.isFile()) throw new Error();
    const path = join(entry.parentPath, entry.name);
    const data = readFileSync(path);
    size += data.length;
    if (size > 80 * 1024 * 1024) throw new Error();
    files.push([relative(app, path).split(sep).join("/"), data.toString("base64")]);
  }
  // A retry must identify the same release regardless of filesystem enumeration order.
  files.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const body = Buffer.from(JSON.stringify(files));
  if (body.length > maxTransfer) throw new Error();
  return { body, hash: digest(body) };
}

export function unpack(app: string, body: Buffer) {
  const files: unknown = JSON.parse(body.toString());
  if (!Array.isArray(files) || files.length > 8192) throw new Error();
  const required = new Set(["package.json", "dist/deploy/project.js"]);
  const studio = new Set([
    "examples/studio/private.js",
    "examples/studio/exported.js",
    "level.json",
    "player.html",
    "dist/deploy/control.js",
    "dist/deploy/config.js",
  ]);
  const project = new Set([
    "dist/live/index.html",
    "dist/live/client.js",
    "dist/live/game.js",
    "dist/live/simwren.js",
  ]);
  mkdirSync(join(app, "data"), { recursive: true, mode: 0o700 });
  mkdirSync(join(app, "dist/browser"), { recursive: true });
  for (const pair of files) {
    if (!Array.isArray(pair) || pair.length !== 2) throw new Error();
    const [path, encoded] = pair;
    if (
      typeof path !== "string" ||
      typeof encoded !== "string" ||
      path.includes("\\") ||
      path.startsWith("data/") ||
      path.split("/").some(part => !part || part === ".." || part === ".")
    )
      throw new Error();
    const data = Buffer.from(encoded, "base64");
    if (data.toString("base64") !== encoded) throw new Error();
    const file = join(app, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, data, { flag: "wx" });
    required.delete(path);
    studio.delete(path);
    project.delete(path);
  }
  if (required.size) throw new Error();
  const meta = JSON.parse(readFileSync(join(app, "package.json"), "utf8"));
  if (meta.simwrenStudio === 1 ? studio.size : project.size) throw new Error();
}
