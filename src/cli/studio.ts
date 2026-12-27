import { copyFileSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { entry } from "../tar.ts";
import { parseProject } from "../project3d.ts";
import { parseLevel } from "../level3d.ts";
import { digest } from "./bundle.ts";
import { sdkVersion } from "./cli.ts";

export function stageStudio(path: string, app: string) {
  const manifest = new URL("./dist/studio-runtime.json", import.meta.resolve("simwren/package.json"));
  const { size, hash } = JSON.parse(readFileSync(manifest, "utf8"));
  const file = lstatSync(path);
  const limit = 4 * 1024 * 1024;
  if (!file.isFile() || file.size > size + 1536 + limit) throw new Error();
  const bytes = readFileSync(path);
  const runtime = bytes.subarray(0, size);
  if (digest(runtime) !== hash) throw new Error();

  // Only level.json can vary. Require Studio's exact header, padding and two end blocks.
  const length = (offset: number) => Number.parseInt(bytes.toString("ascii", offset + 124, offset + 135), 8);
  const n = length(size);
  if (!Number.isInteger(n) || n < 1 || n > limit) throw new Error();
  const data = bytes.subarray(size + 512, size + 512 + n);
  if (!bytes.subarray(size).equals(Buffer.concat([entry("level.json", data), Buffer.alloc(1024)])))
    throw new Error();
  const input = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data));
  if (input && typeof input === "object" && "version" in input) {
    if (["projectVersion", "levels", "exits", "prefabs", "instances", "start"].some(key => key in input))
      throw new Error();
    parseLevel(input);
  } else parseProject(input);

  // Paths come exclusively from the verified SDK prefix. Never run the archive's install or start scripts.
  for (let offset = 0; offset < size; ) {
    const name = runtime.toString("ascii", offset, runtime.indexOf(0, offset));
    const count = length(offset);
    offset += 512;
    if (!["Dockerfile", ".dockerignore", "package.json", "README.md", "start.mjs"].includes(name)) {
      const target = join(app, name);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, runtime.subarray(offset, offset + count));
    }
    offset += Math.ceil(count / 512) * 512;
  }
  writeFileSync(join(app, "level.json"), data);
  writeFileSync(
    join(app, "package.json"),
    JSON.stringify({ private: true, type: "module", version: sdkVersion(), simwrenStudio: 1 }),
  );
  const deploy = join(app, "dist/deploy");
  mkdirSync(deploy, { recursive: true });
  for (const name of ["control.js", "config.js"]) copyFileSync(join(app, "deploy", name), join(deploy, name));
  writeFileSync(join(deploy, "project.js"), 'import "../../examples/studio/private.js";\n');
}
