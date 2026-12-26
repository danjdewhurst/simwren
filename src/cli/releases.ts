import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  chmodSync,
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { containerId, deploy, localEngine, manage } from "../../deploy/docker.ts";
import { hostname, projectIdPattern } from "./target.ts";
import { isAction } from "../../deploy/config.ts";
import type { CommandResult } from "./cli.ts";

const state = join(homedir(), ".local/state/simwren");
const problem = (code: string, reason: string, nextStep: string) => ({
  ok: false as const,
  code,
  reason,
  nextStep,
});

// One Linux service account. The parent keeps the open file description locked until the operation ends.
export async function exclusive(run: () => Promise<CommandResult>): Promise<CommandResult> {
  mkdirSync(state, { recursive: true, mode: 0o700 });
  const fd = openSync(state, "r");
  try {
    const lock = spawnSync("flock", ["-n", "-E", "75", "3"], { stdio: ["ignore", "ignore", "ignore", fd] });
    if (lock.status === 75)
      return problem("busy", "Another host operation is in progress.", "Retry when it finishes.");
    if (lock.status !== 0) throw new Error();
    return await run();
  } finally {
    closeSync(fd);
  }
}

type RecordEntry = { container: string; project: string; host: string; hash: string; port: number };
const slots = [19101, 19102, 19103];
const hashPattern = /^[a-f0-9]{64}$/;
export function inventory(text: string): RecordEntry[] {
  if (!text) return [];
  return text.split("\n").map(line => {
    const [container, project, host, hash, binding] = line.split(" ");
    const port = Number(binding?.split(":")[1]);
    if (
      !container ||
      !containerId.test(container) ||
      !project ||
      !projectIdPattern.test(project) ||
      !hostname(host) ||
      !hash ||
      !hashPattern.test(hash) ||
      !slots.includes(port) ||
      binding !== "127.0.0.1:" + port
    )
      throw new Error();
    return { container, project, host, hash, port };
  });
}

function admission(directory: string, mode: "open" | "drain") {
  const temp = join(directory, "next");
  writeFileSync(temp, mode, { mode: 0o644, flush: true });
  chmodSync(temp, 0o644);
  renameSync(temp, join(directory, "admission"));
  const fd = openSync(directory, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

export async function release(
  args: string[],
  stage: (hash: string) => Promise<CommandResult>,
): Promise<CommandResult> {
  const [action, version, project, host, hash = ""] = args;
  if (
    version !== "1" ||
    !project ||
    !projectIdPattern.test(project) ||
    !hostname(host) ||
    (action === "release"
      ? args.length !== 5 || !hash || !hashPattern.test(hash)
      : args.length !== 4 || !action || !isAction(action))
  )
    return problem("protocol", "Invalid release request.", "Run simwren-host --help.");
  return exclusive(async () => {
    const docker = await localEngine(new AbortController().signal, "SIGKILL");
    // Docker retains labels and fixed bindings even for stopped containers.
    const ids = await docker(["ps", "-aq", "--no-trunc", "--filter", "label=org.simwren.release"]);
    const records = ids
      ? inventory(
          await docker([
            "container",
            "inspect",
            "--format",
            '{{.Id}} {{index .Config.Labels "org.simwren.owner"}} {{index .Config.Labels "org.simwren.hostname"}} {{index .Config.Labels "org.simwren.release"}} {{with index (index .HostConfig.PortBindings "8080/tcp") 0}}{{.HostIp}}:{{.HostPort}}{{end}}',
            ...ids.split("\n"),
          ]),
        )
      : [];
    const current = records.find(r => r.host === host);
    if (current && current.project !== project)
      return problem("owner", "Hostname belongs to another project.", "Choose another hostname.");
    const url = "https://" + host;
    if (action !== "release") {
      if (!current || !isAction(action))
        return problem("missing", "No matching release.", "Check the project and hostname.");
      if (action === "drain") admission(join(state, current.host), "drain");
      const result = await manage(current.container, action);
      if (!result.ok) return result;
      if (action === "open") admission(join(state, current.host), "open");
      return { ...result, url, release: current.hash, port: current.port };
    }
    if (records.some(r => r.project === project))
      return problem("exists", "Project already has a release.", "Check status before updating.");
    const port = slots.find(p => !records.some(r => r.port === p));
    if (!port)
      return problem("capacity", "All three game slots are occupied.", "Free a game slot before publishing.");
    const built = await stage(hash);
    if (!built.ok || typeof built.image !== "string") return built;
    const directory = join(state, host);
    // A killed helper can leave a marker before Docker records the release.
    mkdirSync(directory, { recursive: true, mode: 0o755 });
    chmodSync(directory, 0o755);
    const network = "simwren-" + randomUUID();
    admission(directory, "open");
    await docker([
      "network",
      "create",
      "--label",
      "org.simwren.hostname=" + host,
      "--driver",
      "bridge",
      "--opt",
      "com.docker.network.bridge.enable_icc=false",
      network,
    ]);

    const result = await deploy(
      {
        game: "project",
        image: built.image,
        origin: url,
        port,
        maxRooms: 4,
        release: { hostname: host, projectId: project, hash, network, admission: directory },
      },
      new AbortController().signal,
    );
    if (!result.ok) {
      try {
        const remaining = await docker(["ps", "-aq", "--filter", "label=org.simwren.hostname=" + host]);
        if (remaining) throw new Error();
        await docker(["network", "rm", network]);
        rmSync(directory, { recursive: true, force: true });
      } catch {
        result.nextStep += " Check the candidate and network " + network + " before retrying.";
      }
      return result;
    }
    return { ok: true, url, release: hash, port, container: result.container, image: built.image };
  });
}
