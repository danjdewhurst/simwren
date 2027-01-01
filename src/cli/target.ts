import { diagnostic, logLimit } from "./diagnostics.ts";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { isIPv4 } from "node:net";
import { setupPlan, setupError } from "./setup.ts";
import type { Command, CommandResult } from "./cli.ts";

export const projectIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const projectFile = "simwren.publish.json";
const directory = ".simwren/targets";
const namePattern = /^[a-z][a-z0-9-]{0,39}$/;
const aliasPattern = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
export function hostname(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 253 &&
    /\.[a-z][a-z0-9-]*$/.test(value) &&
    value.split(".").every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
  );
}

function read(file: string) {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as unknown;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function failure(code: string, reason: string, nextStep: string): CommandResult {
  return { ok: false, code, reason, nextStep };
}

const syntax =
  "target add --name NAME --ssh ALIAS --address IPV4 --hostname HOST [--json]\ntarget setup --name NAME --archive SDK.tgz [--approve DIGEST] [--json]\ntarget doctor --name NAME [--json]\ntarget stage --name NAME [--json]\n    Register a target, preview or approve setup, check it or stage a standalone candidate without activation.";
const usage = () =>
  failure(
    "usage",
    "Invalid publishing target options.",
    "Run simwren target --help. Use a lowercase target name, SSH alias, IPv4 address and lowercase DNS hostname.",
  );

const maxReply = 16384;

// Use a fresh, non-interactive connection. Stage interpolates only a validated IPv4 address and a hex digest.
// Drop remote stderr. Node counts it against maxBuffer, so a long build log could hide the structured reply.
function targetSsh(alias: string, command: string, input?: Buffer, timeout = input ? 660000 : 15000) {
  const result = spawnSync("ssh", sshArgs(alias, command), {
    encoding: "utf8",
    timeout,
    maxBuffer: maxReply,
    input,
    stdio: [input ? "pipe" : "ignore", "pipe", "ignore"],
  });
  // Node can keep the last line of a reply that is too long. Never read it. Other errors can have a valid reply:
  // a host that refuses early closes the upload, and Node reports EPIPE.
  const long = (result.error as NodeJS.ErrnoException | undefined)?.code === "ENOBUFS";
  return long ? { ...result, stdout: "" } : result;
}

function sshArgs(alias: string, command: string) {
  return [
    "-T",
    "-oBatchMode=yes",
    "-oStrictHostKeyChecking=yes",
    "-oUpdateHostKeys=no",
    "-oForwardAgent=no",
    "-oRemoteCommand=none",
    "-oClearAllForwardings=yes",
    "-oControlMaster=no",
    "-S",
    "none",
    "-oConnectTimeout=5",
    "--",
    alias,
    command,
  ];
}

// Keep stdin open until the remote switch finishes. EOF signals cancellation.
function updateSsh(alias: string, command: string, body: Buffer, wait: number) {
  return new Promise<{ status: number | null; stdout: string; error?: unknown }>(resolve => {
    const child = spawn("ssh", sshArgs(alias, command), {
      timeout: 660000 + wait * 1000,
      stdio: ["pipe", "pipe", "ignore"],
    });
    let stdout = "";
    let error: unknown;
    child.stdout.setEncoding("utf8").on("data", (text: string) => {
      stdout += text;
      if (Buffer.byteLength(stdout) <= maxReply) return;
      error = new Error("The host reply is too long.");
      child.stdout.destroy();
      child.kill();
    });
    child.on("error", cause => resolve({ status: null, stdout, error: cause }));
    child.on("close", status => resolve({ status: error ? null : status, stdout, error }));
    child.stdin.on("error", () => {});
    child.stdin.write(body);
  });
}

// OpenSSH supplies client address, client port, server address and server port.
const identity = 'set -f; set -- $SSH_CONNECTION; echo "simwren-address $3"';
const prerequisites = `[ "$(uname -s)" = Linux ] || exit 10
docker info --format '{{.ServerVersion}}' >/dev/null || exit 11
caddy version >/dev/null || exit 12`;
const probe = `${prerequisites}
simwren-host version || exit 13`;

export const targetCommand: Command = {
  name: "target",
  actions: ["add", "setup", "doctor", "stage"],
  argument: "add, setup, doctor or stage",
  help: syntax,
  options: ["name", "ssh", "address", "hostname", "archive", "approve"],
  run: ({ argument, options }) =>
    ["add", "setup", "doctor", "stage"].includes(argument) ? runTarget(argument, options) : usage(),
};

export function publishingCommand(
  name: "publish" | "status" | "unpublish" | "releases" | "rollback" | "logs",
): Command {
  return {
    name,
    options: {
      logs: ["target", "release", "limit"],
      rollback: ["target", "to", "confirm"],
      publish: ["target", "update", "wait", "studio"],
      unpublish: ["target", "confirm"],
      status: ["target"],
      releases: ["target"],
    }[name],
    help: {
      logs: "logs [--target NAME] [--release SHA256] [--limit COUNT] [--json]\n    Show safe events from the current game. Read the last 1 to 100 lines (default 30).",
      rollback:
        "rollback --target NAME --to SHA256 --confirm RECEIPT [--json]\n    Switch an empty game to a retained release. Keep the returned receipt private.",
      releases:
        "releases [--target NAME] [--json]\n    List the live release and up to 20 previous releases with local image availability.",
      publish:
        "publish --target NAME [--studio GAME.tar] [--update RECEIPT [--wait SECONDS]] [--json]\n    Publish a private project or matching Studio game archive. Use the saved JSON receipt to update. Wait up to 300 seconds. Keep the returned link secret.",
      unpublish:
        "unpublish --target NAME --confirm RECEIPT [--json]\n    Remove an empty private game using its current JSON publish receipt. Keep the receipt private.",
      status:
        "status [--target NAME] [--json]\n    Show the current release and room counts. Omit --target with one registered target.",
    }[name],
    run({ options }) {
      let target = options.get("target");
      if ((name === "status" || name === "releases" || name === "logs") && !target) {
        try {
          const names = readdirSync(directory).filter(
            file => file.endsWith(".json") && namePattern.test(file.slice(0, -5)),
          );
          if (names.length === 1) target = names[0]?.slice(0, -5);
        } catch {
          /* No registered target. */
        }
      }
      if (!target || !namePattern.test(target))
        return failure("usage", "Choose a registered target.", "Use simwren " + name + " --target NAME.");
      if (name === "logs") {
        const release = options.get("release"),
          limit = options.get("limit") ?? "30";
        if (!logLimit.test(limit) || (release !== undefined && !/^[a-f0-9]{64}$/.test(release)))
          return failure(
            "usage",
            "Invalid log selection.",
            "Use --limit 1 to 100 and a full lowercase release digest.",
          );
        return runTarget(name, new Map([["name", target]]), undefined, {
          release: release ?? "current",
          limit: Number(limit),
        });
      }
      const to = options.get("to");
      if (name === "rollback" && (!to || !/^[a-f0-9]{64}$/.test(to) || !options.get("confirm")))
        return failure(
          "usage",
          "Choose a release and confirm the current receipt.",
          "Use --to SHA256 from simwren releases and --confirm RECEIPT.",
        );
      const file = options.get(name === "unpublish" || name === "rollback" ? "confirm" : "update"),
        wait = options.get("wait") ?? "0";
      if (name === "unpublish" && !file)
        return failure(
          "usage",
          "Removal needs explicit confirmation.",
          "Use --confirm RECEIPT with the current private publish result.",
        );
      if ((!file && options.has("wait")) || !/^(0|[1-9][0-9]{0,2})$/.test(wait) || Number(wait) > 300)
        return failure("usage", "Invalid update wait.", "Use --update RECEIPT with --wait 0 to 300.");
      return runTarget(
        name,
        new Map([["name", target]]),
        file ? { file, wait: Number(wait), to } : undefined,
        undefined,
        options.get("studio"),
      );
    },
  };
}

async function runTarget(
  argument: string,
  options: ReadonlyMap<string, string>,
  update?: { file: string; wait: number; to?: string | undefined },
  logs?: GameTarget["logs"],
  studio?: string,
): Promise<CommandResult> {
  const name = options.get("name") ?? "";
  const add = argument === "add";
  const setup = argument === "setup";
  const archive = options.get("archive");
  const approve = options.get("approve");
  if (
    (add && (!options.has("ssh") || !options.has("address"))) ||
    !namePattern.test(name) ||
    (setup
      ? !archive || options.size !== (approve ? 3 : 2) || (approve && !/^[0-9a-f]{64}$/.test(approve))
      : archive || approve) ||
    (!add &&
      !setup &&
      (!["doctor", "stage", "publish", "status", "unpublish", "rollback", "releases", "logs"].includes(
        argument,
      ) ||
        options.size !== 1))
  )
    return usage();
  const file = directory + "/" + name + ".json";
  try {
    const project = read(projectFile);
    const saved = read(file);
    if (
      project !== undefined &&
      (!project ||
        typeof project !== "object" ||
        !("projectId" in project) ||
        typeof project.projectId !== "string" ||
        !projectIdPattern.test(project.projectId) ||
        !("hostname" in project) ||
        !hostname(project.hostname))
    )
      throw new Error();
    if (
      saved !== undefined &&
      (!saved ||
        typeof saved !== "object" ||
        !("ssh" in saved) ||
        typeof saved.ssh !== "string" ||
        !aliasPattern.test(saved.ssh) ||
        !("address" in saved) ||
        typeof saved.address !== "string" ||
        !isIPv4(saved.address))
    )
      throw new Error();
    const host = options.get("hostname") ?? project?.hostname;
    const alias = options.get("ssh") ?? saved?.ssh;
    const address = options.get("address") ?? saved?.address;
    if (!add && (!saved || !project))
      return failure(
        "unknown-target",
        "Missing project or target.",
        "Run simwren target add with the project hostname and prepared SSH alias.",
      );
    if (
      !hostname(host) ||
      typeof alias !== "string" ||
      !aliasPattern.test(alias) ||
      typeof address !== "string" ||
      !isIPv4(address)
    )
      return usage();
    if (
      (project && project.hostname !== host) ||
      (saved && (saved.ssh !== alias || saved.address !== address))
    )
      return failure(
        "conflict",
        "The hostname or target conflicts with saved configuration.",
        "Keep the project hostname and use a new name for another SSH target.",
      );
    // Diagnostics remain available when game DNS or the proxy is down.
    if (logs && project && typeof project.projectId === "string")
      return live(alias, address, { project: project.projectId, host, logs });
    const result = targetSsh(alias, add ? identity : identity + "\n" + (setup ? prerequisites : probe));
    if ((result.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT")
      return failure(
        "timeout",
        "The target check exceeded 15 seconds.",
        "Check SSH connectivity and responsiveness of the remote Docker engine, Caddy and helper.",
      );
    if (result.error || result.status === 255 || (add && result.status !== 0))
      return failure(
        "ssh",
        "Cannot verify the SSH connection.",
        "Install OpenSSH and check the alias, pinned host key and non-interactive login.",
      );
    const output = result.stdout.trim().split(/\r?\n/);
    const marker = output.findLastIndex(line => line.startsWith("simwren-address "));
    if (marker < 0 || output[marker] !== "simwren-address " + address)
      return failure(
        "address",
        "The SSH server address does not match the target.",
        "Check the SSH alias and use the same IPv4 address for SSH and game DNS.",
      );
    if (add) {
      const config = project ?? { projectId: randomUUID(), hostname: host };
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      if (!project)
        writeFileSync(projectFile, JSON.stringify(config, null, 2) + "\n", { flag: "wx", mode: 0o600 });
      if (!saved)
        writeFileSync(file, JSON.stringify({ ssh: alias, address }) + "\n", { flag: "wx", mode: 0o600 });
      return { ok: true, target: name, projectId: config.projectId, hostname: host };
    }
    if (result.status === 10)
      return failure("platform", "Unsupported publishing host.", "Use a prepared Linux host.");
    if (result.status === 11)
      return failure(
        "docker",
        "Docker is unavailable.",
        "Check the host Docker engine and access for the SSH account.",
      );
    if (result.status === 12)
      return failure("caddy", "Caddy is unavailable.", "Have the operator install Caddy on the host.");
    if (setup && result.status !== 0) return setupError(result.status);
    if (!setup && (result.status !== 0 || output.slice(marker + 1).join("\n") !== "simwren-host 1"))
      return failure(
        "helper",
        "Missing or incompatible publishing helper.",
        "Ask the operator for simwren-host protocol 1 on the SSH account's PATH.",
      );
    const records = await lookup(host, { all: true }).catch(() => []);
    if (!records.length || records.some(record => record.address !== address))
      return failure(
        "dns",
        "The game hostname does not resolve exclusively to the target address.",
        "Check private DNS and the registered IPv4 address from this client.",
      );
    if (setup && archive) {
      let prepared: ReturnType<typeof setupPlan>;
      try {
        prepared = setupPlan(alias, address, host, archive);
      } catch {
        return failure(
          "archive",
          "Cannot read the SDK archive.",
          "Use a trusted npm pack archive up to 64 MiB.",
        );
      }
      const { plan, approval, script, archive: bytes } = prepared;
      if (!approve) {
        const check = targetSsh(alias, prepared.preflight);
        if (check.error || check.status !== 0) return setupError(check.status);
        return { ok: true, applied: false, plan, approval };
      }
      if (approve !== approval)
        return failure("approval", "The setup plan changed.", "Review a new plan without --approve.");
      const installed = targetSsh(alias, script, bytes);
      if (installed.error || installed.status !== 0) return setupError(installed.status);
      const checked = await runTarget("doctor", new Map([["name", name]]));
      return checked.ok ? { ...checked, applied: true } : checked;
    }
    if (["publish", "status", "unpublish", "rollback", "releases"].includes(argument)) {
      if (!project || typeof project.projectId !== "string") throw new Error();
      const target: GameTarget = { project: project.projectId, host };
      if (argument === "releases") return live(alias, address, { ...target, list: true });
      if (update) {
        let receipt: unknown;
        try {
          receipt = read(update.file);
        } catch {
          receipt = undefined;
        }
        const prefix = "https://" + host + "/enter#";
        if (
          !receipt ||
          typeof receipt !== "object" ||
          !("url" in receipt) ||
          typeof receipt.url !== "string" ||
          !receipt.url.startsWith(prefix) ||
          !/^[a-f0-9]{64}$/.test(receipt.url.slice(prefix.length)) ||
          !("release" in receipt) ||
          typeof receipt.release !== "string" ||
          !/^[a-f0-9]{64}$/.test(receipt.release)
        )
          return failure(
            "receipt",
            "Invalid publish receipt.",
            "Use the saved JSON result for this hostname.",
          );
        const secret = receipt.url.slice(prefix.length);
        if (argument === "unpublish") {
          target.remove = { secret, expected: receipt.release };
          return live(alias, address, target);
        }
        target.update = {
          wait: update.wait,
          secret,
          expected: receipt.release,
        };
        if (update.to) return live(alias, address, target, { hash: update.to });
      }
      return argument === "status" ? live(alias, address, target) : stage(alias, address, target, studio);
    }
    if (argument === "stage") return stage(alias, address);
    return { ok: true, target: name, hostname: host, projectId: project?.projectId, protocol: 1 };
  } catch {
    return failure(
      "config",
      "Cannot read or save publishing configuration.",
      "Check simwren.publish.json and .simwren/targets for invalid data, permissions or concurrent edits.",
    );
  }
}

type GameTarget = {
  project: string;
  host: string;
  list?: boolean;
  logs?: { release: string; limit: number };
  remove?: { secret: string; expected: string };
  update?: { wait: number; secret: string; expected: string };
};

async function live(
  alias: string,
  address: string,
  target: GameTarget,
  publish?: { hash: string; body?: Buffer },
): Promise<CommandResult> {
  const { host, project } = target;
  const u = target.update;
  const remove = target.remove;
  const rollback = publish && !publish.body && u;
  const action = target.logs
    ? "logs"
    : target.list
      ? "releases"
      : rollback
        ? "rollback"
        : remove
          ? "unpublish"
          : u
            ? "update"
            : publish
              ? "publish"
              : "status";
  const cmd = `set -f; set -- $SSH_CONNECTION; [ "$3" = "${address}" ] || exit 14; exec simwren-host ${action} 1 ${project} ${host}${publish ? " " + publish.hash : ""}`;
  const response = target.logs
    ? targetSsh(alias, cmd + " " + target.logs.release + " " + target.logs.limit, undefined, 60000)
    : rollback
      ? await updateSsh(alias, cmd + " " + rollback.expected, Buffer.from(rollback.secret), 0)
      : u && publish?.body
        ? await updateSsh(
            alias,
            cmd + " " + u.expected + " " + u.wait + " " + publish.body.length,
            Buffer.concat([Buffer.from(u.secret), publish.body]),
            u.wait,
          )
        : remove
          ? targetSsh(alias, cmd + " " + remove.expected + " confirm", Buffer.from(remove.secret), 120000)
          : targetSsh(alias, cmd, publish?.body, publish ? 660000 : 60000);
  const uncertain = () =>
    failure(
      "transfer",
      "Missing or invalid host receipt.",
      "Check simwren status and SSH connectivity before retrying.",
    );
  if (response.status === 14)
    return failure("address", "Target address changed.", "Check the SSH alias and registered address.");
  if (target.logs && (response.status === 255 || response.error || response.status === 127))
    return failure(
      "ssh",
      "Cannot reach the logging helper.",
      "Check the SSH alias, host key and target availability.",
    );
  if (response.status === 255) return uncertain();
  try {
    const result = JSON.parse(response.stdout.trim().split("\n").at(-1) ?? "");
    if (
      result?.ok === false &&
      (response.status === 1 || (response.status === 2 && result.code === "protocol"))
    ) {
      const reopen = `Ask the host operator to run simwren-host open 1 ${project} ${host}`;
      const hints: Record<string, string> = {
        logs: "Check the Docker logging driver and container. Use status to confirm the release.",
        docker: "Check the Docker engine and Unix socket.",
        unavailable_image:
          "Run simwren releases and choose an available digest. Restore a missing image from backup.",
        image: "Check the staged image and matching SDK.",
        start: "Check the assigned port and container limits.",
        health: "Check game initialization, player views, retained save compatibility and image health.",
        bundle: "Rebuild the project with matching SDK versions.",
        transfer: "Check the bundle transfer and SSH connection.",
        stale: "Ask the operator to check and unroute the orphaned route.",
        exists: "Use --update with the saved publish receipt.",
        conflict: target.logs
          ? "Use status to confirm the current digest and retry with --release SHA256. If it repeats, ask the operator to check the route and retained containers."
          : "Check the active release and supply its current receipt.",
        cancelled: "Check status and retry the update.",
        draining: reopen + ". Then retry with the same receipt.",
        recovery: "Check Docker and retry status to complete recovery.",
        owner:
          remove || rollback || target.list || target.logs
            ? "Run from the project that published this hostname."
            : "Choose an unused hostname for this project.",
        unrouted: "Ask the operator to check the retained container. A revoked grant cannot confirm removal.",
        unavailable:
          "Check the game container and its control socket. Restore service before retrying removal.",
        saves:
          "Check the project, local store and retained volume. To add saves, unpublish first. To drop saves, use a new project and hostname.",
        data: "Check exclusive access to the managed save volume.",
        missing: "Check the project and target. Publish the game first.",
        busy: "Wait for the active operation and retry.",
        capacity: "Free a release slot before publishing.",
        startup: "Check game initialization and resource limits.",
        build: "Check the Docker engine and base image.",
        cleanup: "Have the operator inspect the failed container, route and network before retrying.",
        protocol: "Install matching SDK and helper versions.",
        host: "Check Docker access and the prepared host.",
      };
      const code = result.code;
      const admissionHint = `Check status. ${reopen} if admission did not recover.`;
      if (
        (u || remove) &&
        code === "recovery" &&
        result.committed === true &&
        result.release === (remove?.expected ?? publish?.hash)
      )
        return {
          ...failure(
            "recovery",
            remove
              ? "Removal committed. Cleanup needs attention."
              : "Update committed. Admission or cleanup needs attention.",
            "Check status and retry with the same receipt.",
          ),
          committed: true,
          release: result.release,
        };
      if (code === "active") {
        const { waiting, paused, playing, total } = result;
        if (
          ![waiting, paused, playing, total].every(n => Number.isSafeInteger(n) && n >= 0 && n <= 4) ||
          total !== waiting + paused + playing
        )
          return uncertain();
        return {
          ...failure(
            "active",
            "The game still has rooms.",
            remove || rollback
              ? "Retry after all rooms close."
              : "Wait for rooms to close or use --wait SECONDS.",
          ),
          ...(result.recovery === true ? { recovery: true, nextStep: admissionHint } : {}),
          waiting,
          paused,
          playing,
          total,
        };
      }
      const verificationCodes = ["access", "page", "asset", "socket", "control", "route"];
      if ((u || remove) && result.recovery === true) {
        const known =
          typeof code === "string" && (Object.hasOwn(hints, code) || verificationCodes.includes(code));
        return {
          ...failure(
            known ? code : "recovery",
            remove ? "Removal failed. Check recovery." : "Update failed. Check recovery.",
            admissionHint,
          ),
          recovery: true,
        };
      }
      if (u && (code === "cleanup" || (result.cleanup === false && verificationCodes.includes(code))))
        return {
          ...failure(
            code,
            "Release verification failed at " + code + ".",
            "Check the gate and proxy. The temporary gate session expires within two minutes.",
          ),
          cleanup: false,
        };
      if (result.cleanup === false)
        return {
          ...failure("cleanup", "Host cleanup was incomplete.", hints.cleanup as string),
          cleanup: false,
        };
      if (typeof code === "string" && Object.hasOwn(hints, code))
        return failure(code, "Host operation failed.", hints[code] as string);
      if (verificationCodes.includes(code))
        return failure(
          code,
          "Release verification failed at " + code + ".",
          "Check the gate, TLS, image and proxy configuration before retrying.",
        );
      return uncertain();
    }
    if (
      response.error ||
      response.status !== 0 ||
      result?.ok !== true ||
      typeof result.release !== "string" ||
      !/^[a-f0-9]{64}$/.test(result.release)
    )
      return uncertain();
    if (target.logs) {
      if (
        (target.logs.release !== "current" && result.release !== target.logs.release) ||
        !Array.isArray(result.events) ||
        result.events.length > target.logs.limit
      )
        return uncertain();
      const events = [];
      for (const event of result.events) {
        const safe = diagnostic(event?.type);
        if (!safe) return uncertain();
        events.push(safe);
      }
      return { ok: true, release: result.release, events };
    }
    if (target.list) {
      if (!Array.isArray(result.releases) || result.releases.length > 20) return uncertain();
      const releases = [];
      const seen = new Set([result.release]);
      for (const item of result.releases) {
        if (
          typeof item?.release !== "string" ||
          !/^[a-f0-9]{64}$/.test(item.release) ||
          seen.has(item.release) ||
          typeof item.available !== "boolean"
        )
          return uncertain();
        seen.add(item.release);
        releases.push({ release: item.release, available: item.available });
      }
      return { ok: true, release: result.release, releases };
    }
    if (remove) {
      if (result.release !== remove.expected || result.removed !== true || result.url !== "https://" + host)
        return uncertain();
      return { ok: true, removed: true, release: result.release };
    }
    if (publish) {
      const prefix = "https://" + host + "/enter#";
      if (
        result.release !== publish.hash ||
        result.ready !== true ||
        typeof result.url !== "string" ||
        (u && result.url !== prefix + u.secret) ||
        !result.url.startsWith(prefix) ||
        !/^[a-f0-9]{64}$/.test(result.url.slice(prefix.length))
      )
        return uncertain();
      return { ok: true, url: result.url, release: result.release, ready: true };
    }
    const { release, waiting, playing, paused, total, draining, routed } = result;
    if (
      result.url !== "https://" + host ||
      typeof draining !== "boolean" ||
      typeof routed !== "boolean" ||
      ![waiting, playing, paused, total].every(v => Number.isSafeInteger(v) && v >= 0 && v <= 4) ||
      total !== waiting + playing + paused
    )
      return uncertain();
    return { ok: true, release, routed, draining, waiting, playing, paused, total };
  } catch {
    return uncertain();
  }
}

async function stage(
  alias: string,
  address: string,
  target?: GameTarget,
  studio?: string,
): Promise<CommandResult> {
  let temp: string | undefined;
  const transfer = () =>
    failure(
      "transfer",
      "No verified candidate receipt.",
      "Check the SSH connection and installed helper, then retry staging.",
    );
  try {
    temp = mkdtempSync(join(tmpdir(), "simwren-client-"));
    const directory = join(temp, "output");
    if (studio) {
      const { stageStudio } = await import("./studio.ts");
      try {
        stageStudio(studio, join(directory, "app"));
      } catch {
        return failure(
          "studio",
          "Invalid or incompatible Studio archive.",
          "Use Export game in the matching Studio build and pass the trusted archive with --studio GAME.tar.",
        );
      }
    } else {
      const { deployCommand } = await import("../../deploy/cli.ts");
      const result = await deployCommand("project").run({
        argument: "",
        options: new Map([["output", directory]]),
      });
      if (!result.ok) return result;
    }
    const { bundle } = await import("./bundle.ts");
    const { body, hash } = bundle(join(directory, "app"));
    // The SSH call can take minutes, and Ctrl+C skips the finally block. Keep no copy of the game rules on disk.
    rmSync(temp, { recursive: true, force: true });
    if (target) return live(alias, address, target, { hash, body });
    // Only the validated IPv4 address and locally computed hex digest enter the remote command.
    const response = targetSsh(
      alias,
      `set -f; set -- $SSH_CONNECTION; [ "$3" = "${address}" ] || exit 14; exec simwren-host stage 1 ${hash}`,
      body,
    );
    if (response.status === 14)
      return failure(
        "address",
        "The SSH address changed before staging.",
        "Check the alias and registered IPv4 address.",
      );
    if ((response.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT")
      return failure(
        "timeout",
        "Staging exceeded 11 minutes.",
        "Check the upload and inspect unused images on the target before retrying.",
      );
    if (response.status === 255) return transfer();
    let receipt: Record<string, unknown>;
    try {
      receipt = JSON.parse(response.stdout.trim().split("\n").at(-1) ?? "");
    } catch {
      return transfer();
    }
    if (
      receipt?.ok === false &&
      typeof receipt.reason === "string" &&
      typeof receipt.nextStep === "string" &&
      typeof receipt.code === "string" &&
      ["busy", "bundle", "build", "host", "saves", "startup", "transfer", "protocol"].includes(receipt.code)
    )
      return {
        ...failure(receipt.code, receipt.reason, receipt.nextStep),
        ...(typeof receipt.image === "string" && /^sha256:[a-f0-9]{64}$/.test(receipt.image)
          ? { image: receipt.image }
          : {}),
      };
    if (
      response.error ||
      response.status !== 0 ||
      receipt?.ok !== true ||
      receipt.protocol !== 1 ||
      receipt.hash !== hash ||
      typeof receipt.image !== "string" ||
      !/^sha256:[a-f0-9]{64}$/.test(receipt.image)
    )
      return transfer();
    return { ok: true, protocol: 1, image: receipt.image, hash };
  } catch {
    return failure(
      "bundle",
      "Cannot assemble the runtime bundle.",
      "Check the temporary directory, deployment files and 80 MiB runtime limit.",
    );
  } finally {
    if (temp) rmSync(temp, { recursive: true, force: true });
  }
}
