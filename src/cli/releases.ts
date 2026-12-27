import { gameEvents, logLimit } from "./diagnostics.ts";
import { spawnSync } from "node:child_process";
import { randomUUID, randomBytes } from "node:crypto";
import {
  existsSync,
  chmodSync,
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  statSync,
  renameSync,
  rmSync,
  rmdirSync,
  writeFileSync,
} from "node:fs";
import { get } from "node:http";
import { homedir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, join } from "node:path";
import { digest } from "./bundle.ts";
import { containerId, imageId, deploy, localEngine, manage, verificationHost } from "../../deploy/docker.ts";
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

type RecordEntry = {
  container: string;
  project: string;
  host: string;
  hash: string;
  port: number;
  volume?: string;
};
const slots = [19101, 19102, 19103, 19104];
const hashPattern = /^[a-f0-9]{64}$/;
export function inventory(text: string): RecordEntry[] {
  if (!text) return [];
  return text.split("\n").map(line => {
    const [container, project, host, hash, binding, volume] = line.split(" ");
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
    return { container, project, host, hash, port, ...(volume ? { volume } : {}) };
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
  stage: (hash: string, image?: string) => Promise<CommandResult>,
  upload?: { secret: string; controller: AbortController },
  confirmation?: string,
): Promise<CommandResult> {
  const [action, version, project, host, hash = "", grant = ""] = args;
  const creating = action === "release" || action === "publish";
  const routing = action === "route" || action === "unroute";
  const protocol = () => problem("protocol", "Invalid release request.", "Run simwren-host --help.");
  if (version !== "1" || !project || !projectIdPattern.test(project) || !hostname(host)) return protocol();
  const rollback = action === "rollback";
  if (action === "logs") {
    if (args.length !== 6 || (hash !== "current" && !hashPattern.test(hash)) || !logLimit.test(grant))
      return protocol();
  } else if (rollback) {
    if (!upload || args.length !== 6 || !hashPattern.test(hash) || !hashPattern.test(grant))
      return protocol();
  } else if (action === "unpublish") {
    if (
      args.length !== 6 ||
      grant !== "confirm" ||
      !hashPattern.test(hash) ||
      !confirmation ||
      !hashPattern.test(confirmation)
    )
      return protocol();
  } else if (action === "update") {
    if (
      !upload ||
      args.length !== 8 ||
      !hashPattern.test(hash) ||
      !hashPattern.test(grant) ||
      !/^(0|[1-9][0-9]{0,2})$/.test(args[6] ?? "") ||
      Number(args[6]) > 300
    )
      return protocol();
  } else if (creating || routing) {
    if (
      args.length !== (action === "route" ? 6 : 5) ||
      !hashPattern.test(hash) ||
      (action === "route" && !hashPattern.test(grant))
    )
      return protocol();
  } else if (args.length !== 4 || !action || (action !== "releases" && !isAction(action))) return protocol();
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
    const docker = await localEngine(new AbortController().signal, "SIGKILL");
    try {
      await recover(docker);
    } catch {
      return problem("recovery", "Pending release cleanup failed.", "Check Docker and retry status.");
    }
    const previous = readRoute(host);
    // Docker retains labels and fixed bindings even for stopped containers.
    const ids = await docker(["ps", "-aq", "--no-trunc", "--filter", "label=org.simwren.release"]);
    const records = ids
      ? inventory(
          await docker([
            "container",
            "inspect",
            "--format",
            '{{.Id}} {{index .Config.Labels "org.simwren.owner"}} {{index .Config.Labels "org.simwren.hostname"}} {{index .Config.Labels "org.simwren.release"}} {{with index (index .HostConfig.PortBindings "8080/tcp") 0}}{{.HostIp}}:{{.HostPort}}{{end}}{{range .Mounts}}{{if eq .Destination "/app/data"}} {{.Name}}{{end}}{{end}}',
            ...ids.split("\n"),
          ]),
        )
      : [];
    // A delayed Docker create can leave an unstarted duplicate. Prefer the live route.
    const routedRecord =
      !routing && previous
        ? records.find(r => r.host === host && r.container === previous.container)
        : undefined;
    const current =
      routedRecord ??
      records.find(r => r.host === host && (!routing || (r.hash === hash && r.project === project)));
    if (current && current.project !== project)
      return problem("owner", "Hostname belongs to another project.", "Choose another hostname.");
    if (action === "logs") {
      if (!current)
        return problem("missing", "No game container.", "Check status and the original publish result.");
      if (
        (hash !== "current" && hash !== current.hash) ||
        (previous &&
          (previous.container !== current.container ||
            previous.hash !== current.hash ||
            previous.project !== project)) ||
        (!previous && records.filter(r => r.host === host).length !== 1)
      )
        return conflict();
      try {
        const stdout = await docker(["logs", "--tail", grant, current.container], 10000, undefined, "stdout");
        return { ok: true, release: current.hash, events: gameEvents(stdout, Number(grant)) };
      } catch {
        return problem(
          "logs",
          "Cannot read container logs.",
          "Check the Docker logging driver and container.",
        );
      }
    }
    if (action === "releases") {
      if (!current) return problem("missing", "No current game.", "Publish the game first.");
      if (
        !previous ||
        previous.container !== current.container ||
        previous.project !== project ||
        previous.hash !== current.hash
      )
        return conflict();
      const entries = await history(docker, current);
      return {
        ok: true,
        release: current.hash,
        releases: entries.map(({ release, available }) => ({ release, available })),
      };
    }
    if (current && (rollback || routing || action === "unpublish" || action === "update")) {
      try {
        if (saveHead(project, host)?.volume !== current.volume) return saveFailure();
      } catch {
        return saveFailure();
      }
    }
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
    if (action === "unpublish") {
      const removed = { ok: true as const, removed: true, url, release: hash };
      if (current && !previous)
        return problem(
          "unrouted",
          "No live route to verify.",
          "Ask the operator to check the revoked route and retained container.",
        );
      if (!current && !previous && !existsSync(file) && !records.some(r => r.project === project))
        return removed;
      if (
        !current ||
        !previous ||
        current.hash !== hash ||
        previous.hash !== hash ||
        previous.project !== project ||
        previous.container !== current.container ||
        previous.port !== current.port ||
        previous.grant !== confirmation ||
        records.some(
          r =>
            r.container !== current.container &&
            (r.host === host || r.project === project || r.port === current.port),
        )
      )
        return conflict();
      const status = await manage(current.container, "status");
      if (!status.ok)
        return problem(
          "unavailable",
          "Cannot confirm room counts.",
          "Check that the container is running and the control socket responds.",
        );
      if (status.total) return active(status);
      const network = await docker(["inspect", "--format", "{{.HostConfig.NetworkMode}}", current.container]);
      if (!networkPattern.test(network)) return conflict();
      const tx: Removal = {
        kind: "remove",
        old: current.volume ? { ...previous, volume: current.volume } : previous,
        network,
        wasDraining: status.draining,
        committed: false,
      };
      save(journal, tx);
      const result = await (async () => {
        admission(directoryFor(current), "drain");
        const counts = await manage(current.container, "drain");
        if (!counts.ok) return counts;
        if (counts.total) return active(counts);
        // Recovery must finish a committed removal, even if SSH disconnects.
        save(journal, { ...tx, committed: true });
        return removed;
      })().catch(() => problem("recovery", "Removal interrupted.", "Check status before retrying."));
      if (await recover(docker).catch(() => false)) return result;
      if (!result.ok)
        return {
          ...result,
          recovery: true,
          nextStep: "Check status and use open if admission did not recover.",
        };
      return {
        ...problem(
          "recovery",
          "Removal committed. Cleanup needs attention.",
          "Check Docker and retry with the same receipt.",
        ),
        committed: true,
        release: hash,
      };
    }
    if ((rollback || action === "update") && upload) {
      if (
        !current ||
        !previous ||
        previous.container !== current.container ||
        previous.hash !== current.hash ||
        previous.port !== current.port ||
        previous.project !== project ||
        (current.hash !== grant && current.hash !== hash)
      )
        return conflict();
      const port = slots.find(p => !records.some(r => r.port === p));
      if (!port) return problem("capacity", "No candidate slot.", "Check release inventory.");
      const status = await manage(current.container, "status");
      if (!status.ok) return status;
      if (status.draining) return problem("draining", "Game is draining.", "Check admission.");
      const wait = rollback ? 0 : Number(args[6]);
      if (current.hash !== hash && status.total && !wait) return active(status);
      let image: string | undefined;
      if (rollback) {
        if (digest(Buffer.from(upload.secret)) !== previous.grant) return conflict();
        if (current.hash !== hash) {
          const selected = (await history(docker, current)).find(entry => entry.release === hash);
          if (!selected?.available)
            return problem("unavailable_image", "No retained image.", "Check releases.");
          image = selected.image;
        }
      }
      const built = rollback && !image ? undefined : await stage(hash, image);
      if (built && (!built.ok || typeof built.image !== "string")) return built;
      const {
        secret,
        controller: { signal },
      } = upload;
      if (!hashPattern.test(secret) || digest(Buffer.from(secret)) !== previous.grant) return conflict();
      signal.throwIfAborted();
      if (current.hash === hash) {
        const target = await verificationHost(current.container, signal);
        const { verifyRelease } = await import("../../deploy/verify.ts");
        const verified = await verifyRelease(
          target,
          url,
          project + "." + hash,
          secret,
          AbortSignal.any([signal, AbortSignal.timeout(90000)]),
        );
        if (!verified.ok) return verified;
        if (readRoute(host)?.generation !== previous.generation) return conflict();
        return { ok: true, ready: true, release: hash, url: url + "/enter#" + secret };
      }
      if (!built?.ok || typeof built.image !== "string") return conflict();
      if (Boolean(current.volume) !== Boolean(built.localSaves)) return saveFailure();
      return update(docker, previous, port, hash, built.image, secret, wait, signal, current.volume);
    }
    if (!creating) {
      if (!current || !isAction(action))
        return problem("missing", "No matching release.", "Check the project and hostname.");
      if (action === "drain") admission(directoryFor(current), "drain");
      const result = await manage(current.container, action);
      if (!result.ok) return result;
      if (action === "open") admission(directoryFor(current), "open");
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
    if (!port || records.length >= 3)
      return problem("capacity", "All three game slots are occupied.", "Free a game slot before publishing.");
    const built = await stage(hash);
    if (!built.ok || typeof built.image !== "string") return built;
    let data: string | undefined;
    try {
      const head = saveHead(project, host);
      if (head && !built.localSaves) return saveFailure();
      if (built.localSaves) {
        data = await forkSaves(docker, project, built.image, head?.volume);
      }
    } catch {
      return saveFailure();
    }
    // A previously removed release may have used this port for an update.
    rmSync(slotDir(port), { recursive: true, force: true });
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

    if (data) save(join(directory, "validate"), true);
    const result = await deploy(
      {
        game: "project",
        image: built.image,
        data,
        origin: url,
        port,
        maxRooms: 4,
        release: { hostname: host, projectId: project, hash, network, admission: directory },
      },
      new AbortController().signal,
    );
    if (result.ok && data) {
      rmSync(join(directory, "validate"));
      syncDirectory(directory);
      if (action === "release") remember(project, host, data);
    }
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
            if (readRoute(host)?.generation === generation) {
              if (data) remember(project, host, data);
              return { ok: true, ready: true, release: hash, url: url + "/enter#" + secret };
            }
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
function validRoute(route: Route, host: string) {
  return (
    route.host === host &&
    projectIdPattern.test(route.project) &&
    hashPattern.test(route.hash) &&
    hashPattern.test(route.grant) &&
    projectIdPattern.test(route.generation) &&
    slots.includes(route.port) &&
    containerId.test(route.container)
  );
}
export function readRoute(host: string): Route | undefined {
  if (!hostname(host)) return;
  try {
    const route = JSON.parse(readFileSync(join(state, "routes", host), "utf8"));
    if (validRoute(route, host)) return route;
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

const conflict = () => problem("conflict", "Release or receipt changed.", "Check status.");
const active = (counts: { waiting: number; playing: number; paused: number; total: number }) => ({
  ...problem("active", "Game has active rooms.", "Retry when empty."),
  waiting: counts.waiting,
  playing: counts.playing,
  paused: counts.paused,
  total: counts.total,
});

type Engine = Awaited<ReturnType<typeof localEngine>>;

// The host owns the image IDs. Clients can select only a digest in this project's switch log.
async function history(docker: Engine, current: RecordEntry) {
  const folder = join(state, "history", current.project);
  const entries = new Map<string, string>();
  if (existsSync(folder)) {
    const files = readdirSync(folder)
      .filter(name => projectIdPattern.test(name))
      .map(name => ({ name, time: statSync(join(folder, name)).mtimeMs }))
      .sort((a, b) => b.time - a.time || b.name.localeCompare(a.name));
    for (const { name } of files) {
      let record: Record<string, unknown>;
      try {
        record = JSON.parse(readFileSync(join(folder, name), "utf8"));
      } catch (error) {
        if (error instanceof SyntaxError) continue;
        throw error;
      }
      if (!record || typeof record !== "object") continue;
      if (record.host !== undefined && record.host !== current.host) continue;
      for (const [hash, image] of [
        [record.to, record.image],
        [record.from, record.previousImage],
      ]) {
        if (
          typeof hash !== "string" ||
          !hashPattern.test(hash) ||
          typeof image !== "string" ||
          !imageId.test(image)
        )
          continue;
        if (hash !== current.hash && !entries.has(hash)) entries.set(hash, image);
        if (entries.size === 20) break;
      }
      if (entries.size === 20) break;
    }
  }
  const images = new Set(
    (
      await docker([
        "image",
        "ls",
        "--all",
        "--no-trunc",
        "--quiet",
        "--filter",
        "label=org.simwren.private-host=project-v1",
      ])
    ).split("\n"),
  );
  return Array.from(entries, ([release, image]) => ({ release, image, available: images.has(image) }));
}

// Never migrate the only copy. Keep the previous volume unmodified through the switch
// and retain every generation for operator-controlled backup and deletion.
type SaveHead = { host: string; volume: string };
const heads = join(state, "saves");
const saveFailure = () =>
  problem(
    "saves",
    "Cannot attach compatible player saves.",
    "Check the project, hostname, volume ownership and save compatibility.",
  );
function saveHead(project: string, host: string): SaveHead | undefined {
  const file = join(heads, project);
  if (!existsSync(file)) return;
  const head = JSON.parse(readFileSync(file, "utf8"));
  if (head.host !== host || !validVolume(project, head.volume)) throw new Error();
  return head;
}
function validVolume(project: string, volume: string) {
  const prefix = "simwren-" + project + "-";
  return (
    typeof volume === "string" &&
    volume.startsWith(prefix) &&
    projectIdPattern.test(volume.slice(prefix.length))
  );
}
function remember(project: string, host: string, volume: string) {
  if (!validVolume(project, volume)) throw new Error();
  mkdirSync(heads, { recursive: true, mode: 0o700 });
  syncDirectory(state);
  save(join(heads, project), { host, volume });
}

async function forkSaves(docker: Engine, project: string, image: string, previous?: string) {
  const volume = "simwren-" + project + "-" + randomUUID();
  if (previous) {
    if (
      !validVolume(project, previous) ||
      (await docker(["volume", "inspect", "--format", '{{index .Labels "org.simwren.saves"}}', previous])) !==
        project ||
      (await docker(["ps", "-q", "--filter", "volume=" + previous]))
    )
      throw new Error();
  }
  await docker(["volume", "create", "--label", "org.simwren.saves=" + project, volume]);
  if (previous) {
    const copier = "simwren-copy-" + randomUUID();
    try {
      await docker(
        [
          "run",
          "--name",
          copier,
          "--cpus=1",
          "--rm",
          "--pull=never",
          "--network=none",
          "--read-only",
          "--cap-drop=ALL",
          "--security-opt=no-new-privileges",
          "--memory=256m",
          "--pids-limit=64",
          "--mount",
          "type=volume,readonly,src=" + previous + ",dst=/backup",
          "--mount",
          "type=volume,src=" + volume + ",dst=/app/data",
          image,
          "node",
          "-e",
          `
const fs=require("node:fs");
for(const item of fs.readdirSync("/backup",{withFileTypes:true})){
  if(item.name.startsWith(".lock") && item.isFile())continue;
  if(!item.isDirectory())throw Error();
  const source="/backup/"+item.name, dest="data/"+item.name;
  fs.mkdirSync(dest,{mode:0o700});
  for(const file of fs.readdirSync(source,{withFileTypes:true})){
    if(!file.isFile())throw Error();
    const target=dest+"/"+file.name;
    fs.copyFileSync(source+"/"+file.name,target,fs.constants.COPYFILE_EXCL);
    flush(target);
  }
  flush(dest);
}
flush("data");
function flush(path){
  const fd=fs.openSync(path,"r");
  fs.fsyncSync(fd);
  fs.closeSync(fd);
}`,
        ],
        120000,
      );
    } catch (error) {
      await docker(["rm", "--force", copier]).catch(() => {});
      throw error;
    }
  }
  return volume;
}

type Removal = { kind: "remove"; old: Route; network: string; wasDraining: boolean; committed: boolean };
const networkPattern = /^simwren-[a-f0-9-]{36}$/;
type Pending = {
  old: Route;
  oldNetwork: string;
  network: string;
  port: number;
  hash: string;
  generation: string;
  next?: Route;
  committed?: boolean;
  image: string;
  oldImage: string;
  saves?: { previous: string; candidate?: string };
};
const journal = join(state, "pending.json");
const slotDir = (port: number) => join(state, "slots", String(port));
function directoryFor(entry: RecordEntry) {
  const slot = slotDir(entry.port);
  return existsSync(slot) ? slot : join(state, entry.host);
}
function save(file: string, value: unknown) {
  const temp = file + ".tmp";
  writeFileSync(temp, JSON.stringify(value), { mode: 0o600, flush: true });
  renameSync(temp, file);
  syncDirectory(dirname(file));
}

async function recover(docker: Engine) {
  if (!existsSync(journal)) return true;
  const tx: Pending | Removal = JSON.parse(readFileSync(journal, "utf8"));
  if ("kind" in tx) return recoverRemoval(docker, tx);
  const { old, next, committed } = tx;
  const keep = committed ? next : old;
  if (
    !keep ||
    !hostname(old.host) ||
    !validRoute(old, old.host) ||
    !projectIdPattern.test(tx.generation) ||
    !hashPattern.test(tx.hash) ||
    tx.hash === old.hash ||
    (next &&
      (!validRoute(next, old.host) ||
        next.project !== old.project ||
        next.port !== tx.port ||
        next.hash !== tx.hash ||
        next.generation !== tx.generation ||
        next.grant !== old.grant ||
        next.container === old.container)) ||
    !slots.includes(tx.port) ||
    old.port === tx.port
  )
    throw new Error();
  const folder = join(state, "routes");
  if (!committed && next) {
    const restored = await exclusive(async () => {
      // A concurrent emergency revocation always wins.
      if (readRoute(old.host)?.generation === next.generation) save(join(folder, old.host), old);
      return { ok: true };
    }, folder);
    if (!restored.ok) throw new Error();
  }
  // Persist first so even a stopped game reopens on its next start. A broken
  // control endpoint must not strand the losing container or lock all projects.
  let opened = true;
  if (next && !tx.saves) {
    opened = await reopen(keep);
  }
  const network = committed ? tx.oldNetwork : tx.network;
  if (!networkPattern.test(network)) throw new Error();
  const dropped = committed ? old : next;
  // A killed helper may have created the candidate without recording its ID.
  const findDropped = () =>
    docker([
      "ps",
      "-aq",
      "--no-trunc",
      "--filter",
      "label=org.simwren.owner=" + old.project,
      "--filter",
      "label=org.simwren.hostname=" + old.host,
      "--filter",
      "label=org.simwren.release=" + (committed ? old.hash : tx.hash),
    ]);
  let ids = await findDropped();
  if (!ids && !next) {
    // Docker create may still be finishing after its parent died.
    await delay(1000);
    ids = await findDropped();
  }
  if (ids) {
    if (!containerId.test(ids) || ids === keep.container || (dropped && ids !== dropped.container))
      throw new Error();
    await docker(["rm", "--force", ids]);
  }
  if (tx.saves) {
    if (committed) {
      if (!tx.saves.candidate) throw new Error();
      remember(old.project, old.host, tx.saves.candidate);
    } else {
      if (saveHead(old.project, old.host)?.volume !== tx.saves.previous) throw new Error();
      try {
        if ((await docker(["inspect", "--format", "{{.State.Running}}", old.container])) !== "true")
          await docker(["start", old.container], 30000);
        await verificationHost(old.container, AbortSignal.timeout(45000));
      } catch {
        // The losing writer is gone. Leave a broken winner for its operator
        // without blocking unrelated projects behind this host-wide journal.
        opened = false;
      }
    }
    opened = (await reopen(keep)) && opened;
  }
  if ((await docker(["network", "ls", "--format", "{{.Name}}"])).split("\n").includes(network))
    await docker(["network", "rm", network]);
  rmSync(committed ? directoryFor(old) : slotDir(tx.port), { recursive: true, force: true });
  if (committed) {
    const folder = join(state, "history", old.project);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    syncDirectory(state);
    syncDirectory(dirname(folder));
    save(join(folder, tx.generation), {
      host: old.host,
      from: old.hash,
      to: tx.hash,
      previousImage: tx.oldImage,
      image: tx.image,
    });
  }
  rmSync(journal);
  syncDirectory(state);
  return opened;
}

export function watchRecovery() {
  let running = false,
    reported = false;
  const attempt = async () => {
    if (running || !existsSync(journal)) return;
    running = true;
    try {
      await exclusive(async () => {
        await recover(await localEngine(new AbortController().signal, "SIGKILL"));
        reported = false;
        return { ok: true };
      });
    } catch {
      if (!reported) console.error("Release recovery pending. Check Docker and host state.");
      reported = true;
    } finally {
      running = false;
    }
  };
  void attempt();
  setInterval(attempt, 2000).unref();
}

async function update(
  docker: Engine,
  old: Route,
  port: number,
  hash: string,
  image: string,
  secret: string,
  wait: number,
  signal: AbortSignal,
  previousVolume?: string,
): Promise<CommandResult> {
  const url = "https://" + old.host;

  const [oldNetwork, oldImage] = (
    await docker(["inspect", "--format", "{{.HostConfig.NetworkMode}} {{.Image}}", old.container])
  ).split(" ");
  if (!oldNetwork || !networkPattern.test(oldNetwork) || !oldImage) throw new Error();
  const network = "simwren-" + randomUUID();
  const tx: Pending = { old, oldNetwork, oldImage, network, port, hash, generation: randomUUID(), image };
  const directory = slotDir(port);
  save(journal, tx);
  const result = await switchRelease().catch(() =>
    signal.aborted
      ? problem("cancelled", "Update cancelled.", "Check status.")
      : problem("route", "Switch failed.", "Check the active release."),
  );
  const recovered = await recover(docker).catch(() => false);
  if (recovered) return result;
  const hint = "Check status and admission, then retry with the same receipt.";
  if (!result.ok) return { ...result, recovery: true, nextStep: hint };
  return {
    ...problem("recovery", "Update committed. Admission or cleanup needs attention.", hint),
    committed: true,
    release: hash,
  };

  async function drain() {
    admission(directoryFor(old), "drain");
    const deadline = performance.now() + wait * 1000;
    let counts = await manage(old.container, "drain");
    while (counts.ok && counts.total) {
      signal.throwIfAborted();
      if (performance.now() >= deadline) return active(counts);
      await delay(Math.min(2000, deadline - performance.now()), undefined, { signal });
      counts = await manage(old.container, "status");
    }
    if (!counts.ok || !counts.draining) throw new Error();
  }

  async function switchRelease(): Promise<CommandResult> {
    signal.throwIfAborted();
    mkdirSync(directory, { recursive: true, mode: 0o755 });
    chmodSync(directory, 0o755);
    admission(directory, "drain");
    await docker([
      "network",
      "create",
      "--label",
      "org.simwren.hostname=" + old.host,
      "--driver",
      "bridge",
      "--opt",
      "com.docker.network.bridge.enable_icc=false",
      network,
    ]);
    if (previousVolume) {
      tx.saves = { previous: previousVolume };
      save(journal, tx);
      const blocked = await drain();
      if (blocked) return blocked;
      signal.throwIfAborted();
      await docker(["stop", "--time", "30", old.container], 45000);
      signal.throwIfAborted();
      try {
        tx.saves.candidate = await forkSaves(docker, old.project, image, previousVolume);
      } catch {
        return saveFailure();
      }
      save(journal, tx);
      signal.throwIfAborted();
    }
    if (tx.saves) save(join(directory, "validate"), true);
    const started = await deploy(
      {
        game: "project",
        image,
        data: tx.saves?.candidate,
        origin: url,
        port,
        maxRooms: 4,
        release: { hostname: old.host, projectId: old.project, hash, network, admission: directory },
      },
      signal,
    );
    if (!started.ok) return started;
    if (tx.saves) {
      rmSync(join(directory, "validate"));
      syncDirectory(directory);
    }
    const next: Route = { ...old, port, hash, container: started.container, generation: tx.generation };
    const target = await verificationHost(next.container, signal);
    if (target.port !== port || !(await ready(next))) throw new Error();
    signal.throwIfAborted();
    tx.next = next;
    save(journal, tx);
    if (!tx.saves) {
      const blocked = await drain();
      if (blocked) return blocked;
    }
    const switched = await exclusive(
      async () => {
        signal.throwIfAborted();
        if (readRoute(old.host)?.generation !== old.generation) throw new Error();
        save(join(state, "routes", old.host), next);
        return { ok: true };
      },
      join(state, "routes"),
    );
    if (!switched.ok) return switched;
    const { verifyRelease } = await import("../../deploy/verify.ts");
    const verified = await verifyRelease(
      target,
      url,
      old.project + "." + hash,
      secret,
      AbortSignal.any([signal, AbortSignal.timeout(90000)]),
    );
    if (!verified.ok) return verified;
    signal.throwIfAborted();
    if (readRoute(old.host)?.generation !== next.generation) throw new Error();
    tx.committed = true;
    save(journal, tx);
    return { ok: true, ready: true, release: hash, url: url + "/enter#" + secret };
  }
}

async function reopen(keep: Route) {
  let opened = false;
  const directory = directoryFor(keep);
  if (existsSync(directory)) admission(directory, "open");
  for (const wait of [0, 250, 750]) {
    if (wait) await delay(wait);
    opened = (await manage(keep.container, "open")).ok;
    if (opened) break;
  }
  if (!opened) console.error("Check admission and restart or open the retained game:", keep.host);
  return opened;
}

async function recoverRemoval(docker: Engine, tx: Removal) {
  const { old, network } = tx;
  if (
    tx.kind !== "remove" ||
    typeof tx.committed !== "boolean" ||
    typeof tx.wasDraining !== "boolean" ||
    !hostname(old.host) ||
    !validRoute(old, old.host) ||
    !networkPattern.test(network)
  )
    throw new Error();
  let recovered = true;
  if (!tx.committed) {
    if (!tx.wasDraining) recovered = await reopen(old);
  } else {
    const folder = join(state, "routes");
    const revoked = await exclusive(async () => {
      const file = join(folder, old.host);
      if (existsSync(file)) {
        if (readRoute(old.host)?.generation !== old.generation) throw new Error();
        rmSync(file);
        syncDirectory(folder);
      }
      return { ok: true };
    }, folder);
    if (!revoked.ok) throw new Error();
    const ids = await docker(["ps", "-aq", "--no-trunc", "--filter", "id=" + old.container]);
    if (ids) {
      if (ids !== old.container) throw new Error();
      if (old.volume) await docker(["stop", "--time", "30", old.container], 45000);
      await docker(["rm", "--force", old.container]);
    }
    const networks = await docker([
      "network",
      "ls",
      "--format",
      "{{.Name}}",
      "--filter",
      "label=org.simwren.hostname=" + old.host,
    ]);
    if (networks.split("\n").includes(network)) await docker(["network", "rm", network]);
    const directory = directoryFor(old);
    if (existsSync(directory)) {
      for (const name of ["admission", "next"]) rmSync(join(directory, name), { force: true });
      try {
        rmdirSync(directory);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOTEMPTY") throw e;
      }
    }
  }
  rmSync(journal);
  syncDirectory(state);
  return recovered;
}
