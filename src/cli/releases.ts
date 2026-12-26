import { spawnSync } from "node:child_process";
import { randomUUID, randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { get } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { digest } from "./bundle.ts";
import { containerId, deploy, localEngine, manage, verificationHost } from "../../deploy/docker.ts";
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
export async function exclusive(
  run: () => Promise<CommandResult>,
  directory = state,
): Promise<CommandResult> {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const fd = openSync(directory, "r");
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
  syncDirectory(directory);
}

function syncDirectory(directory: string) {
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
  const [action, version, project, host, hash = "", grant = ""] = args;
  const creating = action === "release" || action === "publish";
  const routing = action === "route" || action === "unroute";
  if (
    version !== "1" ||
    !project ||
    !projectIdPattern.test(project) ||
    !hostname(host) ||
    (creating || routing
      ? args.length !== (action === "route" ? 6 : 5) ||
        !hashPattern.test(hash) ||
        (action === "route" && !hashPattern.test(grant))
      : args.length !== 4 || !action || !isAction(action))
  )
    return problem("protocol", "Invalid release request.", "Run simwren-host --help.");
  const url = "https://" + host;
  const folder = join(state, "routes");
  const file = join(folder, host);
  // Emergency revocation must work during a build or a Docker outage.
  if (action === "unroute")
    return exclusive(async () => {
      const previous = readRoute(host);
      if (!previous || previous.hash !== hash)
        return problem(
          "missing",
          "No matching route.",
          "A pending route may still activate. Check again after it finishes.",
        );
      if (previous.project !== project)
        return problem("owner", "Route belongs to another project.", "Check the registered project.");
      rmSync(file);
      syncDirectory(folder);
      return { ok: true, url, release: hash, routed: false };
    }, folder);
  return exclusive(async () => {
    const previous = readRoute(host);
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
    const current = records.find(
      r => r.host === host && (!routing || (r.hash === hash && r.project === project)),
    );
    if (current && current.project !== project)
      return problem("owner", "Hostname belongs to another project.", "Choose another hostname.");
    async function install(entry: RecordEntry, digest: string, generation: string) {
      return exclusive(async () => {
        if (readRoute(entry.host)?.generation !== previous?.generation)
          return problem(
            "busy",
            "The route changed during verification.",
            "Confirm the current route before retrying.",
          );
        const temp = join(folder, "next");
        writeFileSync(temp, JSON.stringify({ ...entry, grant: digest, generation }), {
          mode: 0o600,
          flush: true,
        });
        renameSync(temp, file);
        syncDirectory(folder);
        return { ok: true, url, release: hash, routed: true };
      }, folder);
    }
    if (routing) {
      if (previous && previous.project !== project)
        return problem("owner", "Route belongs to another project.", "Check the registered project.");
      if (!current || !(await ready(current)))
        return problem(
          "route",
          "Release unavailable or mismatched.",
          "Check ownership, digest, matching image version and game startup.",
        );
      return install(current, grant, randomUUID());
    }
    if (!current && previous)
      return problem(
        "stale",
        "A route has no matching container.",
        "Check the registered route and use unroute before retrying.",
      );
    if (!creating) {
      if (!current || !isAction(action))
        return problem("missing", "No matching release.", "Check the project and hostname.");
      if (action === "drain") admission(join(state, current.host), "drain");
      const result = await manage(current.container, action);
      if (!result.ok) return result;
      if (action === "open") admission(join(state, current.host), "open");
      const routed =
        previous?.container === current.container &&
        previous.hash === current.hash &&
        previous.project === project &&
        previous.port === current.port &&
        readRoute(host)?.generation === previous.generation;
      return { ...result, url, release: current.hash, port: current.port, routed };
    }
    if (previous || records.some(r => r.project === project))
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
    if (result.ok && action === "release")
      return { ok: true, url, release: hash, port, container: result.container, image: built.image };
    let failed: CommandResult = result;
    if (result.ok) {
      const entry = { host, project, port, container: result.container, hash };
      const secret = randomBytes(32).toString("hex");
      const generation = randomUUID();
      try {
        const target = await verificationHost(entry.container, AbortSignal.timeout(15000));
        if (target.port !== port || !(await ready(entry))) throw new Error();
        failed = await install(entry, digest(Buffer.from(secret)), generation);
        if (failed.ok) {
          const { verifyRelease } = await import("../../deploy/verify.ts");
          failed = await verifyRelease(target, url, project + "." + hash, secret, AbortSignal.timeout(90000));
          if (failed.ok) {
            if (readRoute(host)?.generation === generation)
              return { ok: true, ready: true, release: hash, url: url + "/enter#" + secret };
            failed = problem(
              "route",
              "The route changed during verification.",
              "Check the target and retry.",
            );
          }
        }
      } catch {
        failed = problem("route", "Cannot activate this release.", "Check the gateway and image health.");
      }
      try {
        if (readRoute(host)?.generation === generation) {
          rmSync(file);
          syncDirectory(folder);
        }
        await docker(["rm", "--force", entry.container]);
      } catch {
        return problem(
          "cleanup",
          "Failed publication needs cleanup.",
          "Check the route and candidate container before retrying.",
        );
      }
    }
    try {
      const remaining = await docker(["ps", "-aq", "--filter", "label=org.simwren.hostname=" + host]);
      if (remaining) throw new Error();
      await docker(["network", "rm", network]);
      rmSync(directory, { recursive: true, force: true });
    } catch {
      if (!failed.ok) {
        failed.cleanup = false;
        failed.nextStep += " Check the candidate and network " + network + " before retrying.";
      }
    }
    return failed;
  });
}

export type Route = RecordEntry & { grant: string; generation: string };
export function readRoute(host: string): Route | undefined {
  if (!hostname(host)) return;
  try {
    const route = JSON.parse(readFileSync(join(state, "routes", host), "utf8"));
    if (
      route.host === host &&
      projectIdPattern.test(route.project) &&
      hashPattern.test(route.hash) &&
      hashPattern.test(route.grant) &&
      projectIdPattern.test(route.generation) &&
      slots.includes(route.port) &&
      containerId.test(route.container)
    )
      return route;
  } catch {
    // Missing or unreadable routes never admit traffic.
  }
}

function ready(entry: RecordEntry) {
  const release = entry.project + "." + entry.hash;
  return new Promise<boolean>(resolve => {
    get(
      {
        host: "127.0.0.1",
        port: entry.port,
        path: "/",
        headers: { host: entry.host, "x-simwren-release": release },
        signal: AbortSignal.timeout(5000),
      },
      res => {
        res.resume();
        resolve(res.statusCode === 200 && res.headers["x-simwren-release"] === release);
      },
    ).on("error", () => resolve(false));
  });
}
