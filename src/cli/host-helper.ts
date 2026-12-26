#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { digest, maxTransfer, unpack } from "./bundle.ts";

const failure = (code: string, reason: string, nextStep: string) => ({
  ok: false as const,
  code,
  reason,
  nextStep,
});
const interrupted = () =>
  failure("transfer", "Incomplete or damaged transfer.", "Check SSH connectivity and retry staging.");
const invalid = () =>
  failure("bundle", "Invalid runtime bundle.", "Rebuild with matching client and host SDK versions.");

// Run trusted project initialization only inside the disposable image, with no live volume or route.
const check = `
const {default:project}=await import("./dist/live/simwren.js");
const {hostPersistence}=await import("./dist/src/server/rooms.js");
const host=await project.createRoomHost({}, {});
const persistent=hostPersistence.get(host.server);
if(persistent===undefined)process.exit(1);
process.stdout.write(persistent?"persistent":"stateless",()=>process.exit());
`;
function docker(args: string[], cwd: string) {
  return spawnSync("docker", args, {
    cwd,
    encoding: "utf8",
    timeout: 300000,
    maxBuffer: 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}
async function receive(hash: string) {
  const chunks: Buffer[] = [];
  let length = 0;
  try {
    for await (const chunk of process.stdin) {
      length += chunk.length;
      if (length > maxTransfer) return invalid();
      chunks.push(chunk);
    }
  } catch {
    return interrupted();
  }
  const body = Buffer.concat(chunks);
  if (digest(body) !== hash) return interrupted();
  const cwd = mkdtempSync(join(tmpdir(), "simwren-stage-"));
  try {
    try {
      unpack(join(cwd, "app"), body);
    } catch {
      return invalid();
    }
    copyFileSync(new URL("../../../docker/Dockerfile", import.meta.url), join(cwd, "Dockerfile"));
    const built = docker(["build", "--network=none", "--target", "project", "--quiet", "."], cwd);
    const image = built.stdout?.trim();
    if (built.status !== 0 || !/^sha256:[0-9a-f]{64}$/.test(image))
      return failure(
        "build",
        "Candidate image build failed.",
        "Check host Docker access, disk space and base image availability.",
      );
    const tested = docker(
      [
        "run",
        "--rm",
        "--network=none",
        "--read-only",
        "--tmpfs",
        "/app/data:uid=1000,gid=1000,mode=0700",
        "--cap-drop=ALL",
        "--security-opt=no-new-privileges",
        "--memory=256m",
        "--pids-limit=96",
        image,
        "node",
        "--input-type=module",
        "-e",
        check,
      ],
      cwd,
    );
    if (tested.stdout === "persistent")
      return failure(
        "saves",
        "Publishing persistent games is unsupported.",
        "Use local deploy with a dedicated data volume.",
      );
    if (tested.status !== 0 || tested.stdout !== "stateless")
      return failure(
        "startup",
        "Cannot verify stateless game startup.",
        "Check project initialization and private room support.",
      );
    return { ok: true as const, protocol: 1, image, hash };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

const [action, version, hash] = process.argv.slice(2);
if (action === "version" && process.argv.length === 3) console.log("simwren-host 1");
else if (action === "--help" || action === "-h")
  console.log("simwren-host version | stage 1 SHA256 < bundle");
else {
  const result =
    action !== "stage" ||
    version !== "1" ||
    !hash ||
    !/^[0-9a-f]{64}$/.test(hash) ||
    process.argv.length !== 5
      ? failure("protocol", "Unsupported stage request.", "Use simwren-host stage 1 SHA256.")
      : await receive(hash).catch(() =>
          failure("host", "Host staging failed.", "Check temporary storage and helper installation."),
        );
  console.log(JSON.stringify(result));
  if (!result.ok) process.exitCode = result.code === "protocol" ? 2 : 1;
}
