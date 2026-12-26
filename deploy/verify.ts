import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { WebSocket } from "ws";
import type { VerificationPlayer as Player } from "../src/server/rooms.ts";
import type { verificationHost } from "./docker.ts";
import { settings } from "./config.ts";

type Host = Awaited<ReturnType<typeof verificationHost>>;

const failures = {
  busy: [
    "Another verification is active.",
    "Finish that run or wait 20 seconds after the previous CLI stops.",
  ],
  draining: ["The host has paused new rooms.", "Use a host that accepts new rooms."],
  full: ["All rooms are in use.", "Wait for a room to close and retry."],
  unsupported: ["This game cannot verify scores.", "Deploy a two-player game with a verifyScore predicate."],
  host: ["Cannot reach a healthy private host.", "Check the container ID, Docker access and image health."],
  control: [
    "The private control channel failed.",
    "Check host status and verify image support. A lost response may hold the room for 20 seconds.",
  ],
  invite: [
    "Cannot display the invitation.",
    "Choose an unused --invite-file in a writable private directory.",
  ],
  expired: [
    "The invitation or a seat expired.",
    "Check the host invite lifetime, start a fresh run and reconnect promptly.",
  ],
  ended: ["The room closed before all checks passed.", "Keep the room open until the CLI reports success."],
  game: [
    "The game failed during verification.",
    "Check the game rules, player views and verifyScore predicate.",
  ],
  timeout: ["The playtest ran out of time.", "Retry with a longer --timeout."],
  cancelled: ["Verification cancelled.", "Run verify again for a new room."],
  cleanup: [
    "Could not confirm room cleanup.",
    "Check host status after the 20-second control lease expires.",
  ],
} as const;

type Failure = keyof typeof failures | "network";
function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

// Only copy known booleans. A private control reply must never become a diagnostic.
function player(value: unknown): Player {
  if (!object(value)) throw new Error();
  const { joined, moved, scored, resumed, connected } = value;
  if (
    typeof joined !== "boolean" ||
    typeof moved !== "boolean" ||
    typeof scored !== "boolean" ||
    typeof resumed !== "boolean" ||
    typeof connected !== "boolean"
  )
    throw new Error();
  return { joined, moved, scored, resumed, connected };
}

function describe(player: Player, index: number) {
  const passed = Object.entries(player)
    .filter(([, value]) => value)
    .map(([key]) => key);
  return "P" + (index + 1) + " " + (passed.join(", ") || "absent");
}

function instruction(players: Player[]) {
  if (players.some(p => !p.joined)) return "Use Join room with the same code on both devices.";
  if (players.some(p => !p.connected)) return "Restore the connection in the original tab.";
  if (players.some(p => !p.moved || !p.scored))
    return "Make a legal move and score on each device. Use a rematch if available.";
  if (players.some(p => !p.resumed)) return "Reload each tab once, one at a time. Wait for play to resume.";
}

const routes = {
  "/healthz": "Check TLS, proxy access and the JSON health response.",
  "/": "Check the proxy Host header and the game page.",
  "/client.js": "Check the client build, JavaScript content type and asset route.",
  "/play":
    "Check WebSocket upgrades and the Origin header. Route the CLI and both players to the selected container.",
} as const;

const assets = [
  ["/healthz", "application/json"],
  ["/", "text/html"],
  ["/client.js", "text/javascript"],
] as const;

async function checkAsset(origin: string, [path, mime]: (typeof assets)[number], signal: AbortSignal) {
  const response = await fetch(origin + path, { redirect: "error", signal });
  try {
    const type = response.headers.get("content-type")?.split(";")[0];
    if (
      response.status !== 200 ||
      (type !== mime && !(path === "/client.js" && type === "application/javascript"))
    )
      throw new Error();
    if (!response.body) throw new Error();
    const reader = response.body.getReader();
    const limit = path === "/healthz" ? 4096 : 8 * 1024 * 1024;
    let size = 0;
    let content = false;
    const health: Uint8Array[] = [];
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > limit) throw new Error();
        content ||= value.some(byte => byte > 32);
        if (path === "/healthz") health.push(value);
      }
    } finally {
      await reader.cancel();
    }
    if (!content || (path === "/healthz" && JSON.parse(Buffer.concat(health).toString()).ok !== true))
      throw new Error();
  } finally {
    if (!response.bodyUsed) await response.body?.cancel();
  }
}

async function checkSocket(origin: string, probe: string, signal: AbortSignal, cookie?: string) {
  // Exercise the proxy's upgrade route without creating a player or consuming an invite.
  const socket = new WebSocket(origin.replace(/^http/, "ws") + "/play", {
    origin,
    maxPayload: 2048,
    headers: cookie ? { cookie } : {},
  });
  const abort = () => socket.terminate();
  try {
    await new Promise<void>((resolve, reject) => {
      socket.on("error", reject);
      socket.once("close", () => reject(new Error("Upgrade refused.")));
      socket.once("open", () => socket.ping(probe));
      socket.once("pong", data =>
        data.toString() === probe ? resolve() : reject(new Error("Unexpected pong.")),
      );
      signal.addEventListener("abort", abort, { once: true });
      signal.throwIfAborted();
    });
  } finally {
    signal.removeEventListener("abort", abort);
    socket.terminate();
  }
}

export function verificationOrigin(port: number, origin?: string) {
  return settings(undefined, undefined, origin).origin ?? new URL("http://127.0.0.1:" + port).origin;
}

/** Run a temporary match through the normal player endpoint. Only the operator issues the invite. */
export async function verifyPlayers(
  connect: (signal: AbortSignal) => Promise<Host>,
  timeoutMs: number,
  signal: AbortSignal,
  show: (url: string, invite: string) => Promise<void>,
  update: (message: string) => void,
) {
  const checks = { host: false, network: false, players: [] as Player[] };
  let route: "local" | "https" | undefined;
  let stage: Failure = "host";
  let path: keyof typeof routes = "/healthz";
  function fail(code: Failure) {
    if (code === "network")
      return {
        ok: false as const,
        code,
        reason: "Cannot verify " + path + ".",
        path,
        nextStep: routes[path],
        route,
        checks,
      };
    const [reason, hint] = failures[code];
    const action = code === "timeout" && checks.players.length ? instruction(checks.players) : undefined;
    const nextStep = action ? action + " " + hint : hint;
    return { ok: false as const, code, reason, nextStep, route, checks };
  }

  let host: Host | undefined;
  let reservation: "none" | "uncertain" | "active" = "none";
  async function run() {
    host = await connect(AbortSignal.any([signal, AbortSignal.timeout(15_000)]));
    checks.host = true;
    stage = "control";
    // Let start finish on cancellation so cleanup can address the same run.
    signal.throwIfAborted();
    reservation = "uncertain";
    const result = await host.request("verify-start");
    if (!object(result)) throw new Error();
    const { code, origin, probe } = result;
    if (code === "busy" || code === "unsupported" || code === "draining" || code === "full") {
      reservation = "none";
      return fail(code);
    }
    if (typeof probe !== "string" || !/^[a-f0-9]{32}$/.test(probe)) throw new Error();
    reservation = "active";
    if (origin !== undefined && typeof origin !== "string") throw new Error();
    const address = verificationOrigin(host.port, origin);
    route = origin ? "https" : "local";
    stage = "network";
    const network = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
    for (const asset of assets) {
      path = asset[0];
      await checkAsset(address, asset, network);
    }
    path = "/play";
    await checkSocket(address, probe, network);
    stage = "control";
    const proof = await host.request("verify-route", signal);
    if (!object(proof)) throw new Error();
    if (proof.code === "route") return fail("network");
    if (proof.code === "expired" || proof.code === "ended") {
      checks.network = true;
      return fail(proof.code);
    }
    const { invite } = proof;
    if (typeof invite !== "string" || !/^[A-HJ-NP-Z2-9]{12}$/.test(invite)) throw new Error();
    checks.network = true;
    stage = "invite";
    await show(address + "/", invite);
    stage = "control";
    const polling = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
    let previous = "";
    while (true) {
      signal.throwIfAborted();
      // Cancel a pending read at the deadline. Only the final sample may run beyond it.
      const last = polling.aborted;
      try {
        const data = await host.request("verify-read", last ? signal : polling);
        signal.throwIfAborted();
        if (!last && polling.aborted) continue;
        if (!object(data) || !Array.isArray(data.players) || data.players.length !== 2) throw new Error();
        checks.players = data.players.map(player);
        if (data.closeCode !== undefined)
          return fail(data.closeCode === 4003 ? "expired" : data.closeCode === 1011 ? "game" : "ended");
        const next = instruction(checks.players);
        if (!next) return { ok: true as const, route, checks };
        const message = checks.players.map(describe).join(" · ") + "\n" + next;
        if (previous !== message) update(message);
        previous = message;
        if (last) return fail("timeout");
        await delay(1000, undefined, { signal: polling });
      } catch (error) {
        if (last || signal.aborted || !polling.aborted) throw error;
      }
    }
  }
  async function cleanup() {
    if (!host || reservation === "none") return true;
    const reply = await host.request("verify-stop").catch(() => undefined);
    if (reservation === "uncertain") return true;
    return object(reply) && reply.stopped === true;
  }
  const result = await run().catch(() => fail(signal.aborted ? "cancelled" : stage));
  return (await cleanup()) ? result : fail("cleanup");
}

const routeHints = {
  busy: "Another route probe is running. Wait 20 seconds and retry.",
  control: "Check Docker access, the selected container and matching SDK versions.",
  access: "Check the private certificate, grant and gateway session limit.",
  page: "Check the HTTPS origin and page routing.",
  asset: "Check the candidate assets and disable stale proxy caches.",
  socket: "Check /play upgrades, Origin and the active container.",
  cleanup: "Retry after the probe and temporary gate session expire within two minutes.",
};

/** Check the actual public bytes and have the selected process witness the socket ping. */
export async function verifyRelease(
  host: Host,
  origin: string,
  release: string,
  grant: string,
  signal: AbortSignal,
) {
  let stage: keyof typeof routeHints = "control";
  let cookie = "",
    started = false;
  const failure = () => ({
    ok: false as const,
    code: stage,
    reason: signal.aborted ? "Route check timed out." : "Route verification failed.",
    nextStep: routeHints[stage],
  });
  let count = 0;
  try {
    const manifest = await host.request("route-assets", signal);
    if (
      !object(manifest) ||
      manifest.origin !== origin ||
      manifest.release !== release ||
      !Array.isArray(manifest.assets)
    )
      throw new Error();
    stage = "access";
    const login = await fetch(origin + "/enter", {
      method: "POST",
      headers: { origin, "x-simwren-check": "1" },
      body: grant,
      redirect: "error",
      signal,
    });
    await login.body?.cancel();
    cookie = login.headers.get("set-cookie")?.match(/^(__Host-simwren=[a-f0-9]{64});/)?.[1] ?? "";
    if (login.status !== 204 || !cookie) throw new Error();
    const seen = new Set<string>();
    for (const entry of manifest.assets) {
      stage = "asset";
      if (!Array.isArray(entry) || entry.length !== 4) throw new Error();
      const [path, mime, etag, length] = entry;
      if (
        typeof path !== "string" ||
        !path.startsWith("/") ||
        new URL(origin + path).href !== origin + path ||
        !Number.isSafeInteger(Number(length))
      )
        throw new Error();
      stage = path === "/" ? "page" : "asset";
      const res = await fetch(origin + path, { headers: { cookie }, redirect: "error", signal });
      try {
        if (
          res.status !== 200 ||
          res.headers.get("content-type") !== mime ||
          res.headers.get("x-simwren-release") !== release ||
          !res.body
        )
          throw new Error();
        const digest = createHash("sha256");
        let bytes = 0;
        for await (const chunk of res.body) {
          bytes += chunk.byteLength;
          if (bytes > Number(length)) throw new Error();
          digest.update(chunk);
        }
        if (bytes !== Number(length) || '"' + digest.digest("base64url") + '"' !== etag) throw new Error();
        seen.add(path);
      } finally {
        if (!res.bodyUsed) await res.body?.cancel();
      }
    }
    stage = "asset";
    if (!seen.has("/") || !seen.has("/client.js")) throw new Error();
    stage = "control";
    started = true;
    const start = await host.request("route-start", signal);
    if (object(start) && start.code === "busy") {
      started = false;
      stage = "busy";
      throw new Error();
    }
    if (!object(start) || typeof start.probe !== "string" || !/^[a-f0-9]{32}$/.test(start.probe))
      throw new Error();
    stage = "socket";
    await checkSocket(origin, start.probe, AbortSignal.any([signal, AbortSignal.timeout(8000)]), cookie);
    stage = "control";
    const reply = await host.request("route-read", signal);
    stage = "socket";
    if (!object(reply) || reply.routed !== true) throw new Error();
    count = seen.size;
  } catch {
    count = 0;
  }

  let clean = true;
  if (started) {
    const end = await host.request("route-stop").catch(() => undefined);
    clean = object(end) && end.stopped === true;
  }
  if (cookie) {
    try {
      const end = await fetch(origin + "/leave", {
        method: "POST",
        headers: { origin, cookie },
        redirect: "error",
        signal: AbortSignal.timeout(5000),
      });
      await end.body?.cancel();
      if (end.status !== 204) clean = false;
    } catch {
      clean = false;
    }
  }
  if (!clean) {
    if (!count)
      return { ...failure(), cleanup: false, nextStep: routeHints[stage] + " " + routeHints.cleanup };
    stage = "cleanup";
    return failure();
  }
  return count ? { ok: true as const, release: release.split(".")[1], assets: count } : failure();
}
