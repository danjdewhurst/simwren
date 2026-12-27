import type { VerifyAction } from "./control.ts";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { printDetail } from "../src/cli/commands.ts";
import { AssetListError } from "../src/server/assets.ts";
import type { ClientModules } from "../src/server/client-files.ts";
import { type ProjectModules, StageError, stageProject } from "./stage.ts";
import { type Action, type Settings, startFailures } from "./config.ts";

const execute = promisify(execFile);
export const imageId = /^sha256:[a-f0-9]{64}$/;
export const containerId = /^[a-f0-9]{64}$/;
/** The rules of Docker for a volume name. They exclude every host path. */
export const volumeName = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{1,254}$/;

/** The checked modules of a game: those that the server runs and those that the browser can load. */
export interface GameModules {
  server: ProjectModules;
  client: ClientModules;
}

export interface Deployment extends Settings {
  port: number;
  image?: string;
  /** The Docker volume for player saves, mounted at /app/data. */
  data?: string;
  release?: { projectId: string; hostname: string; hash: string; network: string; admission: string };
}

export function createArgs(options: Deployment, image: string, name: string, cidFile: string) {
  return [
    "create",
    "--pull=never",
    "--name",
    name,
    "--cidfile",
    cidFile,
    "--label",
    "org.simwren.private-host=1",
    "--label",
    "org.simwren.candidate=" + name,
    "--init",
    "--read-only",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges=true",
    "--memory=256m",
    "--memory-swap=256m",
    "--cpus=1",
    "--pids-limit=96",
    "--log-driver=local",
    "--log-opt=max-size=4m",
    "--log-opt=max-file=3",
    ...(options.release
      ? [
          "--restart=unless-stopped",
          "--network",
          options.release.network,
          "--label",
          "org.simwren.owner=" + options.release.projectId,
          "--label",
          "org.simwren.hostname=" + options.release.hostname,
          "--label",
          "org.simwren.release=" + options.release.hash,
          "--mount",
          "type=bind,readonly,src=" + options.release.admission + ",dst=/run/simwren",
          "--env",
          "SIMWREN_MANAGED=1",
          ...(options.data ? ["--env", "SIMWREN_LOCAL_SAVES=1"] : []),
          "--env",
          "SIMWREN_RELEASE=" + options.release.projectId + "." + options.release.hash,
        ]
      : []),
    "--publish",
    "127.0.0.1:" + (options.port || "") + ":8080",
    "--env",
    "SIMWREN_GAME=" + options.game,
    "--env",
    "SIMWREN_MAX_ROOMS=" + options.maxRooms,
    ...(options.origin ? ["--env", "SIMWREN_ORIGIN=" + options.origin] : []),
    ...(options.data ? ["--mount", "type=volume,src=" + options.data + ",dst=/app/data"] : []),
    image,
  ];
}

export async function localEngine(signal: AbortSignal, killSignal: NodeJS.Signals = "SIGTERM") {
  // Resolve once and pin every operation, including failure cleanup, to that socket.
  const endpoint =
    !process.env.DOCKER_CONTEXT && process.env.DOCKER_HOST
      ? process.env.DOCKER_HOST
      : (
          await execute("docker", ["context", "inspect", "--format", "{{.Endpoints.docker.Host}}"], {
            timeout: 15000,
            killSignal,
            signal,
          })
        ).stdout.trim();
  if (!endpoint.startsWith("unix:///") || process.env.BUILDX_BUILDER) throw new Error();
  // The example context depends on Dockerfile-specific ignore rules.
  const env: NodeJS.ProcessEnv = { ...process.env, DOCKER_HOST: endpoint, DOCKER_BUILDKIT: "1" };
  delete env.DOCKER_CONTEXT;
  return async (
    args: string[],
    timeout = 15_000,
    signal?: AbortSignal,
    logStream: "stderr" | "stdout" = "stderr",
  ) => {
    const { stdout, stderr } = await execute("docker", args, {
      encoding: "utf8",
      timeout,
      killSignal,
      maxBuffer: 4 * 1024 * 1024,
      env,
      signal,
    });
    // Docker writes the errors of a container to its own stderr.
    return (args[0] === "logs" && logStream === "stderr" ? stderr : stdout).trim();
  };
}
type Docker = Awaited<ReturnType<typeof localEngine>>;

async function build(docker: Docker, temp: string, signal: AbortSignal, modules?: GameModules) {
  const context = modules ? await stageProject(temp, modules.server, modules.client) : ".";
  if (!modules) {
    await execute(process.execPath, ["build.mjs"], {
      timeout: 90_000,
      signal,
    });
  }
  const idFile = join(temp, "image");
  await docker(
    [
      "build",
      "--network=none",
      ...(modules ? ["--target", "project"] : ["-f", "docker/Dockerfile", "--target", "examples"]),
      "--iidfile",
      idFile,
      context,
    ],
    300_000,
    signal,
  );
  return (await readFile(idFile, "utf8")).trim();
}

async function verify(docker: Docker, container: string, signal: AbortSignal) {
  const deadline = performance.now() + 40_000;
  while (performance.now() < deadline) {
    const state = await docker(
      ["inspect", "--format", "{{.State.Status}} {{.State.Health.Status}}", container],
      5000,
      signal,
    );
    if (state === "running healthy") {
      const address = await docker(["port", container, "8080/tcp"], 5000, signal);
      const port = Number(/^127\.0\.0\.1:(\d+)$/.exec(address)?.[1]);
      if (!Number.isSafeInteger(port) || port < 1 || port > 65535) break;
      const response = await fetch("http://127.0.0.1:" + port + "/healthz", {
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(3000)]),
      });
      if (response.ok && (await response.json()).ok === true) return port;
      break;
    }
    if (state !== "running starting") break;
    await delay(500, undefined, { signal });
  }
  throw new Error("Health check failed.");
}

// Creation can finish after the CLI loses its response. Retry only failed lookups.
// Never remove a container on the strength of a name alone.
async function findCandidate(docker: Docker, name: string, image: string) {
  const args = [
    "container",
    "inspect",
    "--format",
    '{{.Id}} {{.Image}} {{index .Config.Labels "org.simwren.candidate"}}',
    name,
  ];
  for (const wait of [0, 250, 750]) {
    if (wait) await delay(wait);
    const record = await docker(args, 2000).catch(() => undefined);
    if (record === undefined) continue;
    const [id, foundImage, label] = record.split(" ");
    if (id && containerId.test(id) && foundImage === image && label === name) return id;
    break;
  }
  throw new Error("Cannot verify candidate ownership.");
}

/** Print the end of a log to stderr. It can hold private text of the game, so never put it in the result. */
function printEnd(text = "") {
  const end = text.trim().split("\n").slice(-40).join("\n").slice(-8000);
  if (end) printDetail(end);
}

/**
 * Start a new candidate. No code path stops or replaces an existing deployment.
 * A project build needs the checked `modules` of the game. A saved image and the examples do not.
 */
export async function deploy(options: Deployment, signal: AbortSignal, modules?: GameModules) {
  const name = "simwren-" + randomUUID();
  const temp = await mkdtemp(join(tmpdir(), "simwren-deploy-"));
  const cidFile = join(temp, "container");
  let stage = "docker";
  let nextStep =
    "Use a local Docker engine with a Unix socket. Check docker context inspect and docker info.";
  let reason: string | undefined;
  let docker: Docker | undefined;
  let candidateImage: string | undefined;
  try {
    docker = await localEngine(signal);
    await docker(["info", "--format", "{{.ServerVersion}}"], 15_000, signal);

    stage = "build";
    nextStep = "Run npm ci and npm run build in a trusted checkout. Check the Dockerfile and base image.";
    const project = options.game === "project";
    if (project) nextStep = "Check the SDK installation, Docker access and generated game files.";
    const image = options.image ?? (await build(docker, temp, signal, modules));
    stage = "image";
    nextStep = "Choose a verified local Simwren image ID or omit --image to build from source.";
    if (!imageId.test(image)) throw new Error();
    const label = await docker([
      "image",
      "inspect",
      "--format",
      '{{index .Config.Labels "org.simwren.private-host"}}',
      image,
    ]);
    if (label !== (project ? "project-v1" : "examples-v1")) throw new Error();

    const engine = docker;
    async function checkVolume(own?: string) {
      if (!options.data) return;
      stage = "data";
      nextStep = "Check the local Docker engine.";
      const running = await engine(["ps", "--quiet", "--filter", "volume=" + options.data]);
      const users = running.split(/\s+/).filter(id => id && !own?.startsWith(id));
      if (!users.length) return;
      reason = `A running container uses the volume ${options.data}. Two hosts must not write the same saves.`;
      nextStep = `Drain and stop ${users.join(", ")}, then retry.`;
      throw new Error();
    }
    await checkVolume();

    stage = "start";
    nextStep = "Check Docker resource limits and choose an unused port or --port 0.";
    signal.throwIfAborted();
    // Keep the pinned engine but omit the operator's default proxy credentials.
    // Let creation finish even on cancellation so we can remove our own candidate.
    candidateImage = image;
    const container = await docker(["--config", temp, ...createArgs(options, image, name, cidFile)]);
    if (!containerId.test(container)) throw new Error();
    await docker(["start", container], 30_000, signal);
    // Two deploy commands can pass the first check together. The one that starts last then finds the other here.
    await checkVolume(container);
    stage = "health";
    nextStep =
      "Check the game assets, access policy and image health check. Keep the previous instance live.";
    if (project)
      nextStep =
        "Check game initialization, player views, host options, SDK assets and the port mapping. " +
        (options.data
          ? "If the game has player saves, keep their store in ./data. After a crash, check that folder for an old .lock file."
          : "If the game has player saves, keep their store in ./data and add --data NAME for a Docker volume.");
    const port = await verify(docker, container, signal);
    if (options.port && port !== options.port) throw new Error();
    return {
      ok: true as const,
      ready: true,
      game: options.game,
      port,
      maxRooms: options.maxRooms,
      ...(options.origin ? { origin: options.origin } : {}),
      ...(options.data ? { data: options.data } : {}),
      image,
      container,
      name,
    };
  } catch (error) {
    if (!signal.aborted) {
      const { stdout, stderr } = error as { stdout?: string; stderr?: string };
      printEnd(stdout);
      printEnd(stderr);
    }
    if (docker && candidateImage) {
      let id = (await readFile(cidFile, "utf8").catch(() => "")).trim();
      try {
        if (!containerId.test(id)) id = await findCandidate(docker, name, candidateImage);
        if (stage === "health" && !signal.aborted) {
          // The log goes away with the container.
          const log = await docker(["logs", "--tail", "100", id], 5000).catch(() => "");
          const lines = log.split("\n");
          reason = Object.values(startFailures).find(text => lines.includes(text));
          printEnd(log);
        }
        await docker(["rm", "--force", id]);
      } catch {
        nextStep +=
          " Check for a failed candidate with docker inspect " + (containerId.test(id) ? id : name) + ".";
      }
    }
    if (error instanceof AssetListError && !signal.aborted) {
      const { code, reason, nextStep: assetStep, path } = error;
      return { ok: false as const, code, reason, nextStep: assetStep, ...(path ? { path } : {}) };
    }
    if (error instanceof StageError && !signal.aborted)
      return { ok: false as const, code: "build", reason: error.message, nextStep: error.nextStep };
    return {
      ok: false as const,
      code: stage,
      reason: signal.aborted ? "Deployment cancelled." : (reason ?? "Deployment failed at " + stage + "."),
      nextStep,
    };
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

async function managedEngine(container: string, signal: AbortSignal) {
  if (!containerId.test(container)) throw new Error("Invalid container ID.");
  const docker = await localEngine(signal);
  const label = await docker(
    ["container", "inspect", "--format", '{{index .Config.Labels "org.simwren.private-host"}}', container],
    5000,
    signal,
  );
  if (label !== "1") throw new Error();
  return docker;
}

/** Pin the engine, container and run for the entire check, including cancellation. */
export async function verificationHost(container: string, signal: AbortSignal) {
  const docker = await managedEngine(container, signal);
  const port = await verify(docker, container, signal);
  const id = randomUUID().replaceAll("-", "");
  return {
    port,
    async request(action: VerifyAction, signal?: AbortSignal): Promise<unknown> {
      const reply = await docker(
        ["exec", container, "node", "dist/deploy/control.js", action, id],
        5000,
        signal,
      );
      return JSON.parse(reply);
    },
  };
}

/** Read aggregate counts or change admission only for a specific managed container. */
export async function manage(container: string, action: Action) {
  if (!containerId.test(container)) {
    return {
      ok: false as const,
      code: "usage",
      reason: "Invalid container ID.",
      nextStep: "Use the full 64-character container ID from deploy.",
    };
  }
  try {
    const signal = AbortSignal.timeout(20_000);
    const docker = await managedEngine(container, signal);
    const result = JSON.parse(
      await docker(["exec", container, "node", "dist/deploy/control.js", action], 10_000, signal),
    );
    const { draining, waiting, playing, paused } = result;
    const counts = [waiting, playing, paused];
    if (typeof draining !== "boolean" || !counts.every(n => Number.isSafeInteger(n) && n >= 0 && n <= 64)) {
      throw new Error();
    }
    const total = waiting + playing + paused;
    if (total > 64 || (action !== "status" && draining !== (action === "drain"))) throw new Error();
    return { ok: true as const, container, draining, waiting, playing, paused, total };
  } catch {
    return {
      ok: false as const,
      code: "host",
      reason: "Cannot verify host admission.",
      nextStep: "Check the local Docker engine and container ID. Confirm status before a traffic change.",
    };
  }
}
