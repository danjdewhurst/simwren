import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  readdirSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { browserFiles } from "../assets.ts";
import { runtime } from "../runtime.ts";
import { archive } from "../archive.ts";
import { readExport } from "../read.ts";
import { parseProject } from "../../../src/project3d.ts";

const platform = "examples/studio/platform";
const [source, output, target, ...extra] = process.argv.slice(2);
if (!source || !output || extra.length || !(target === "linux" || target === "android"))
  throw new Error("Use npm run package:studio -- project.json new-directory linux|android");
const project = parseProject(readExport(source));
const game = archive(runtime(), project);
const stage = mkdtempSync(join(tmpdir(), "simwren-platform-"));
try {
  const root = join(stage, "game");
  mkdirSync(root);
  execFileSync("tar", ["-xf", "-", "-C", root], { input: Buffer.from(await game.arrayBuffer()) });
  const file = target === "linux" ? "linux.tar.gz" : "android-unsigned.apk";
  const artifact = join(stage, file);
  if (target === "linux") {
    copyFileSync(join(platform, "launcher.mjs"), join(root, "launcher.mjs"));
    execFileSync("tar", ["-czf", artifact, "-C", stage, "game"]);
  } else {
    const tools = process.env.ANDROID_BUILD_TOOLS;
    const jar = process.env.ANDROID_JAR;
    if (!tools || !jar) throw new Error("Set ANDROID_BUILD_TOOLS and ANDROID_JAR. See docs/platform.md.");
    const assets = join(stage, "assets");
    const copy = (path: string, from = join(root, path)) => {
      const dest = join(assets, path);
      mkdirSync(dirname(dest), { recursive: true });
      copyFileSync(from, dest);
    };
    for (const [route, path] of Object.entries(browserFiles)) {
      if (route !== "/") copy(route.slice(1), join(root, path));
    }
    for (const name of [
      "level.json",
      "LICENSE",
      "node_modules/ws/LICENSE",
      ...["project3d", "level", "level3d", "level3d-core", "rules3d", "world3d"].map(n => "src/" + n + ".js"),
      ...["game", "simulation", "behaviour", "navigation", "player-game", "profile", "panels"].map(
        n => "examples/studio/" + n + ".js",
      ),
    ])
      copy(name);
    copy(platform + "/mobile.js", "dist/" + platform + "/mobile.js");
    const html = readFileSync(join(root, "player.html"), "utf8");
    const scope = { "/player.js": { "/src/client/connection.js": "/" + platform + "/mobile.js" } };
    if (!html.includes('{"imports":')) throw new Error("Missing player import map");
    writeFileSync(
      join(assets, "index.html"),
      html.replace('{"imports":', '{"scopes":' + JSON.stringify(scope) + ',"imports":'),
    );
    const classes = join(stage, "classes");
    const apk = join(stage, "game.apk");
    const run = (command: string, ...args: string[]) => execFileSync(command, args, { stdio: "inherit" });
    run("javac", "--release", "8", "-classpath", jar, "-d", classes, join(platform, "Player.java"));
    const compiled = join(classes, "org/simwren/player");
    run(
      join(tools, "d8"),
      "--lib",
      jar,
      "--min-api",
      "28",
      "--output",
      stage,
      ...readdirSync(compiled).map(name => join(compiled, name)),
    );
    run(
      join(tools, "aapt"),
      "package",
      "-M",
      join(platform, "AndroidManifest.xml"),
      "-I",
      jar,
      "-S",
      join(platform, "res"),
      "-A",
      assets,
      "-F",
      apk,
    );
    execFileSync(join(resolve(tools), "aapt"), ["add", apk, "classes.dex"], { cwd: stage });
    run(join(tools, "zipalign"), "4", apk, artifact);
  }
  mkdirSync(output);
  copyFileSync(artifact, join(output, file));
  console.log("Created", join(output, file));
} finally {
  rmSync(stage, { recursive: true, force: true });
}
