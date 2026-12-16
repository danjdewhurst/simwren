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
    "Check the host status and deploy an image with verify support.",
  ],
  invite: [
    "Cannot display the invitation.",
    "Choose an unused --invite-file in a writable private directory.",
  ],
  expired: [
    "The invitation or a seat expired.",
    "Join both players within five minutes and reconnect promptly.",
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
  "/play": "Check WebSocket upgrades and the browser Origin header.",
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
    if (path === "/healthz" && (await response.json()).ok !== true) throw new Error();
  } finally {
    if (!response.bodyUsed) await response.body?.cancel();
  }
}

async function checkSocket(origin: string, signal: AbortSignal) {
  // Exercise the proxy's upgrade route without creating a player or consuming an invite.
  const socket = new WebSocket(origin.replace(/^http/, "ws") + "/play", { origin, maxPayload: 2048 });
  const abort = () => socket.terminate();
  try {
    await new Promise<void>((resolve, reject) => {
      socket.on("error", reject);
      socket.once("close", () => reject(new Error("Upgrade refused.")));
      socket.once("open", () => socket.ping());
      socket.once("pong", () => resolve());
      signal.addEventListener("abort", abort, { once: true });
      signal.throwIfAborted();
    });
  } finally {
    signal.removeEventListener("abort", abort);
    socket.terminate();
  }
}

/** Run a temporary match through the normal player endpoint. Only the operator sees the invite. */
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
  let started = false;
  async function run() {
    host = await connect(AbortSignal.any([signal, AbortSignal.timeout(15_000)]));
    checks.host = true;
    stage = "control";
    // Let start finish on cancellation so cleanup can address the same run.
    signal.throwIfAborted();
    const result = await host.request("verify-start");
    if (!object(result)) throw new Error();
    const { code, origin, invite } = result;
    if (code === "busy" || code === "unsupported" || code === "draining" || code === "full")
      return fail(code);
    started = true;
    if (typeof invite !== "string" || !/^[A-HJ-NP-Z2-9]{12}$/.test(invite)) throw new Error();
    if (origin !== undefined && typeof origin !== "string") throw new Error();
    const address = settings(undefined, undefined, origin).origin ?? "http://127.0.0.1:" + host.port;
    route = origin ? "https" : "local";
    stage = "network";
    const network = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
    for (const asset of assets) {
      path = asset[0];
      await checkAsset(address, asset, network);
    }
    path = "/play";
    await checkSocket(address, network);
    checks.network = true;
    stage = "invite";
    await show(address + "/", invite);
    stage = "control";
    const deadline = AbortSignal.timeout(timeoutMs);
    const stop = AbortSignal.any([signal, deadline]);
    let previous = "";
    try {
      while (true) {
        const data = await host.request("verify-read", stop);
        stop.throwIfAborted();
        if (!object(data) || !Array.isArray(data.players) || data.players.length !== 2) throw new Error();
        checks.players = data.players.map(player);
        if (data.closeCode !== undefined)
          return fail(data.closeCode === 4003 ? "expired" : data.closeCode === 1011 ? "game" : "ended");
        const next = instruction(checks.players);
        if (!next) return { ok: true as const, route, checks };
        const message = checks.players.map(describe).join(" · ") + "\n" + next;
        if (previous !== message) update(message);
        previous = message;
        await delay(1000, undefined, { signal: stop });
      }
    } catch (error) {
      if (deadline.aborted && !signal.aborted) return fail("timeout");
      throw error;
    }
  }
  const result = await run().catch(() => fail(signal.aborted ? "cancelled" : stage));
  if (host && started) {
    const reply = await host.request("verify-stop").catch(() => undefined);
    if (!object(reply) || reply.stopped !== true) return fail("cleanup");
  }
  return result;
}
