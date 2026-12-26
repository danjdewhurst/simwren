import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, symlinkSync } from "node:fs";
import { join, relative } from "node:path";

// For fresh hosted Linux runners only. Install the exact packages of package-lock.json in about a quarter of
// the time of npm ci. Install scripts do not run. Arguments name packages to leave out.
interface Locked {
  resolved: string;
  integrity: string;
  os?: string[];
  cpu?: string[];
  libc?: string[];
  bin?: Record<string, string>;
}

const omitted = process.argv.slice(2);
const { packages }: { packages: Record<string, Locked> } = JSON.parse(
  readFileSync("package-lock.json", "utf8"),
);
const wanted = Object.entries(packages).filter(
  ([path, { os = [process.platform], cpu = [process.arch], libc = ["glibc"] }]) =>
    path &&
    os.includes(process.platform) &&
    cpu.includes(process.arch) &&
    libc.includes("glibc") &&
    !omitted.some(name => path === `node_modules/${name}` || path.startsWith(`node_modules/${name}/`)),
);

async function download(url: string, integrity: string) {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const archive = Buffer.from(await response.arrayBuffer());
      const actual = `sha512-${createHash("sha512").update(archive).digest("base64")}`;
      if (actual !== integrity) throw new Error(`the integrity is ${actual}`);
      return archive;
    } catch (cause) {
      if (attempt === 3) throw new Error(`Cannot install ${url}.`, { cause });
    }
  }
}

if (existsSync("node_modules")) throw new Error("Expected a checkout without node_modules.");
// A failed install leaves no node_modules that a later step could use.
const stage = "node_modules.partial";
const staged = (path: string) => join(stage, relative("node_modules", path));
await Promise.all(
  wanted.map(async ([path, { resolved, integrity }]) => {
    const archive = await download(resolved, integrity);
    mkdirSync(staged(path), { recursive: true });
    const tar = spawn("tar", ["-xz", "--strip-components=1", "--no-same-owner", "-C", staged(path)], {
      stdio: ["pipe", "inherit", "inherit"],
    });
    tar.stdin?.end(archive);
    const [code] = await once(tar, "close");
    if (code !== 0) throw new Error(`Cannot extract ${resolved}.`);
  }),
);
for (const [path, { bin = {} }] of wanted) {
  const commands = join(
    staged(path.slice(0, path.lastIndexOf("node_modules/") + "node_modules".length)),
    ".bin",
  );
  for (const [command, file] of Object.entries(bin)) {
    mkdirSync(commands, { recursive: true });
    chmodSync(join(staged(path), file), 0o755);
    symlinkSync(relative(commands, join(staged(path), file)), join(commands, command));
  }
}
renameSync(stage, "node_modules");
console.log(`Installed ${wanted.length} locked packages.`);
