import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test, { type TestContext } from "node:test";
import { type CommandGroup, checkCommands } from "./guide-cli.ts";
import { npm } from "./guide-npm.ts";
import { inventory } from "./guides.ts";

export function guideFixture(t: TestContext, packed: boolean) {
  const directory = mkdtempSync(join(tmpdir(), "simwren-guides-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  if (!packed) return directory;
  const manifest = JSON.parse(npm(process.cwd(), "pack", "--pack-destination", directory, "--json"))[0];
  writeFileSync(join(directory, "package.json"), JSON.stringify({ private: true, type: "module" }));
  npm(
    directory,
    "install",
    join(directory, manifest.filename),
    ...[
      "three",
      "@types/three",
      ...Object.keys(JSON.parse(readFileSync("package.json", "utf8")).dependencies),
    ].map(name => resolve("node_modules", name)),
  );
  return directory;
}

export function testCommands(group: Exclude<CommandGroup, "sdk">) {
  test(`guide commands for ${group}`, async t => {
    const packed = group === "starter" || group === "projects" || group === "create";
    await checkCommands(guideFixture(t, packed), inventory(), group);
  });
}
