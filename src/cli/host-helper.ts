#!/usr/bin/env node
import { gateway } from "./gate.ts";
import { verificationHost, localEngine, imageId, containerId } from "../../deploy/docker.ts";
import { readRoute, exclusive, release, watchRecovery } from "./releases.ts";
import { sdkVersion } from "./cli.ts";
import { copyFileSync, readFileSync, mkdtempSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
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
import {readFileSync,writeSync} from "node:fs";
process.stdout.write=process.stderr.write.bind(process.stderr);
if(JSON.parse(readFileSync("package.json","utf8")).simwrenStudio===1){
  const {game}=await import("./examples/studio/exported.js");
  game().initial();
  writeSync(1,"stateless");
  process.exit();
}
const {default:project}=await import("./dist/live/simwren.js");
const {hostPersistence}=await import("./dist/src/server/rooms.js");
const host=await project.createRoomHost({}, {});
const persistent=hostPersistence.get(host.server);
if(persistent===undefined)process.exit(1);
if(typeof persistent==="function"){
  process.env.SIMWREN_PROBE_ONLY="1";
  const {startProject}=await import("./dist/deploy/project.js");
  await startProject();
  if(process.exitCode)process.exit(1);
}
writeSync(1,typeof persistent==="function"?"local":persistent?"persistent":"stateless");
process.exit();
`;
type Upload = { size: number; secret: string; controller: AbortController };
async function receive(hash: string, app: string, locked: boolean, upload?: Upload) {
  const chunks: Buffer[] = [];
  let length = 0;
  const deadline = locked
    ? setTimeout(() => process.stdin.destroy(new Error("Transfer timed out")), 60_000)
    : undefined;
  try {
    for await (const chunk of process.stdin.iterator({ destroyOnReturn: false })) {
      length += chunk.length;
      if (length > (upload ? upload.size + 64 : maxTransfer)) return invalid();
      chunks.push(chunk);
      if (upload && length === upload.size + 64) break;
    }
  } catch {
    return interrupted();
  } finally {
    clearTimeout(deadline);
  }
  let body = Buffer.concat(chunks);
  if (upload) {
    if (length !== upload.size + 64) return interrupted();
    upload.secret = body.subarray(0, 64).toString();
    body = body.subarray(64);
    watchDisconnect(upload.controller);
  }
  if (digest(body) !== hash) return interrupted();
  chunks.length = 0;
  try {
    unpack(app, body);
    if (JSON.parse(readFileSync(join(app, "package.json"), "utf8")).version !== sdkVersion())
      return failure(
        "protocol",
        "The staged SDK version differs from the helper.",
        "Install the same SDK archive on the client and server.",
      );
  } catch {
    return invalid();
  }
}

async function stage(hash: string, locked = false, upload?: Upload) {
  const cwd = mkdtempSync(join(tmpdir(), "simwren-stage-"));
  try {
    const rejected = await receive(hash, join(cwd, "app"), locked, upload);
    if (rejected) return rejected;
    const build = () => checkCandidate(cwd, hash);
    return await (locked ? build() : exclusive(build));
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

async function checkCandidate(cwd: string, hash: string) {
  const docker = await localEngine(new AbortController().signal, "SIGKILL").catch(() => undefined);
  if (!docker)
    return failure(
      "host",
      "Local Docker engine required.",
      "Use a local Unix socket and unset BUILDX_BUILDER.",
    );
  copyFileSync(new URL("../../../docker/Dockerfile", import.meta.url), join(cwd, "Dockerfile"));
  const image = await docker(
    ["build", "--network=none", "--target", "project", "--quiet", cwd],
    300000,
  ).catch(() => "");
  if (!imageId.test(image))
    return failure(
      "build",
      "Candidate image build failed.",
      "Check the local Docker daemon, available disk and base image access.",
    );
  return testImage(docker, cwd, hash, image);
}
async function testImage(
  docker: Awaited<ReturnType<typeof localEngine>>,
  cwd: string,
  hash: string,
  image: string,
) {
  const cidFile = join(cwd, "container");
  let tested: string;
  try {
    tested = await docker(
      [
        "run",
        "--rm",
        "--pull=never",
        "--init",
        "--cidfile",
        cidFile,
        "--label=org.simwren.stage-check=" + hash,
        "--cpus=1",
        "--memory-swap=256m",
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
      30000,
    ).catch(() => "");
  } finally {
    // The Docker client can time out while its container is still running.
    const id = await readFile(cidFile, "utf8").catch(() => "");
    if (containerId.test(id.trim())) await docker(["rm", "--force", id.trim()]).catch(() => {});
  }
  if (tested === "persistent")
    return {
      ...failure(
        "saves",
        "Managed saves require createLocalSaveStore('data').",
        "Use local deploy with a dedicated data volume.",
      ),
      image,
    };
  if (tested === "local") return { ok: true as const, protocol: 1, image, hash, localSaves: true };
  if (tested !== "stateless")
    return {
      ...failure(
        "startup",
        "The candidate did not confirm startup within 30 seconds.",
        "Check game initialization, resource limits and any leftover org.simwren.stage-check containers.",
      ),
      image,
    };
  return { ok: true as const, protocol: 1, image, hash };
}

const args = process.argv.slice(2);
const [action, version, hash] = args;
if (action === "version" && args.length === 1) console.log("simwren-host 1");
else if (action === "--help" || action === "-h" || args[1] === "--help")
  console.log(
    "simwren-host version | stage 1 SHA256 < bundle | publish 1 PROJECT HOST SHA256 < bundle | unpublish 1 PROJECT HOST SHA256 confirm < grant | update 1 PROJECT HOST SHA256 EXPECTED WAIT SIZE (grant + bundle, keep stdin open) | release 1 PROJECT HOST SHA256 < bundle | rollback 1 PROJECT HOST SHA256 EXPECTED (grant, keep stdin open) | logs 1 PROJECT HOST SHA256|current LIMIT | releases|status|drain|open 1 PROJECT HOST | check 1 PROJECT HOST SHA256 < grant | gate 1 | route 1 PROJECT HOST SHA256 GRANT_DIGEST | unroute 1 PROJECT HOST SHA256",
  );
else {
  async function run() {
    if (action === "gate" && version === "1" && args.length === 2) {
      watchRecovery();
      const server = gateway();
      await new Promise<void>((resolve, reject) =>
        server.once("error", reject).listen(19100, "127.0.0.1", resolve),
      );
      return { ok: true as const, port: 19100 };
    }
    if (action === "check") {
      const [, , project, host, hash] = args;
      const { projectIdPattern, hostname } = await import("./target.ts");
      if (
        version !== "1" ||
        args.length !== 5 ||
        !project ||
        !projectIdPattern.test(project) ||
        !hostname(host) ||
        !hash ||
        !/^[a-f0-9]{64}$/.test(hash)
      )
        return failure(
          "protocol",
          "Invalid route check.",
          "Use simwren-host check 1 PROJECT HOST SHA256 < grant.",
        );
      const route = readRoute(host);
      const mismatch = () =>
        failure(
          "route",
          "The selected route is missing or changed.",
          "Check the registered project, host and release.",
        );
      if (!route || route.project !== project || route.hash !== hash) return mismatch();
      const grant = await readGrant();
      if (!/^[0-9a-f]{64}\n?$/.test(grant) || digest(Buffer.from(grant.trim())) !== route.grant)
        return failure("access", "Invalid grant.", "Supply the current grant on stdin.");
      const signal = AbortSignal.timeout(90000);
      const target = await verificationHost(route.container, signal).catch(() => undefined);
      if (!target)
        return failure(
          "host",
          "Cannot confirm the selected container.",
          "Check Docker access, image health and the loopback binding.",
        );
      if (target.port !== route.port) return mismatch();
      const { verifyRelease } = await import("../../deploy/verify.ts");
      const result = await verifyRelease(
        target,
        "https://" + host,
        project + "." + hash,
        grant.trim(),
        signal,
      );
      return readRoute(host)?.generation !== route.generation ? mismatch() : result;
    }
    if (action === "rollback") {
      const controller = new AbortController();
      const secret = await readGrant(controller);
      if (!/^[a-f0-9]{64}$/.test(secret))
        return failure("access", "Invalid grant.", "Supply the current grant on stdin.");
      for (const signal of ["SIGHUP", "SIGINT", "SIGTERM"]) process.on(signal, () => controller.abort());
      return release(
        args,
        async (hash, image) => {
          if (!image) throw new Error();
          const cwd = mkdtempSync(join(tmpdir(), "simwren-rollback-"));
          try {
            return await testImage(await localEngine(controller.signal, "SIGKILL"), cwd, hash, image);
          } finally {
            rmSync(cwd, { recursive: true, force: true });
          }
        },
        { secret, controller },
      );
    }
    if (action === "unpublish") {
      if (args.length !== 6 || args[5] !== "confirm")
        return failure("protocol", "Confirmation required.", "Use simwren unpublish --help.");
      const grant = await readGrant();
      if (!/^[0-9a-f]{64}\n?$/.test(grant))
        return failure("access", "Invalid grant.", "Supply the current grant on stdin.");
      return release(args, hash => stage(hash, true), undefined, digest(Buffer.from(grant.trim())));
    }
    if (action === "update") {
      const size = Number(args[7]);
      if (!Number.isSafeInteger(size) || size < 1 || size > maxTransfer || String(size) !== args[7])
        return failure("protocol", "Invalid size.", "Use simwren publish --help.");
      const upload = { size, secret: "", controller: new AbortController() };
      for (const signal of ["SIGHUP", "SIGINT", "SIGTERM"])
        process.on(signal, () => upload.controller.abort());
      return release(args, hash => stage(hash, true, upload), upload);
    }
    if (action !== "stage") return release(args, hash => stage(hash, true));
    if (version !== "1" || !hash || !/^[0-9a-f]{64}$/.test(hash) || args.length !== 3)
      return failure("protocol", "Unsupported stage request.", "Use simwren-host stage 1 SHA256.");
    return stage(hash);
  }
  const result = await run().catch(() =>
    failure("host", "Host operation failed.", "Check Docker, flock, helper installation and host state."),
  );
  if (action === "update" || action === "rollback") process.stdin.destroy();
  console.log(JSON.stringify(result));
  if (!result.ok) process.exitCode = result.code === "protocol" ? 2 : 1;
}

function watchDisconnect(controller: AbortController) {
  const cancel = () => controller.abort();
  process.stdin.once("end", cancel).once("error", cancel).once("data", cancel).resume();
  if (process.stdin.readableEnded) cancel();
}
async function readGrant(controller?: AbortController) {
  let grant = "";
  const timer = setTimeout(() => process.stdin.destroy(new Error()), 5000);
  try {
    for await (const chunk of process.stdin.iterator({ destroyOnReturn: false })) {
      grant += chunk.toString();
      if (controller && grant.length >= 64) {
        watchDisconnect(controller);
        break;
      }
      if (grant.length > 65) break;
    }
  } catch {
    grant = "";
  } finally {
    clearTimeout(timer);
  }
  return grant;
}
