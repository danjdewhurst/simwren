import { randomBytes } from "node:crypto";
import type { WebSocket } from "ws";
import { once } from "node:events";
import { createServer, request } from "node:http";
import { assetManifest, type createRoomHost } from "../src/server/host.ts";
import { type Action, isAction } from "./config.ts";

// Linux abstract sockets are local to this container's network namespace.
// The control listener has no TCP port and needs no writable filesystem.
const address = "\0simwren-control-v1";
type Rooms = ReturnType<typeof createRoomHost>["rooms"];
export type VerifyAction =
  | "route-assets"
  | "route-start"
  | "route-read"
  | "route-stop"
  | "verify-start"
  | "verify-route"
  | "verify-read"
  | "verify-stop";

function isVerification(value: unknown): value is VerifyAction {
  return (
    value === "route-assets" ||
    value === "route-start" ||
    value === "route-read" ||
    value === "route-stop" ||
    value === "verify-start" ||
    value === "verify-route" ||
    value === "verify-read" ||
    value === "verify-stop"
  );
}

function status(rooms: Rooms) {
  const counts = { waiting: 0, playing: 0, paused: 0 };
  for (const room of rooms.list()) counts[room.phase]++;
  return { draining: rooms.draining, ...counts };
}

export async function startControl(
  { rooms, sockets, server: gameServer }: ReturnType<typeof createRoomHost>,
  report: (draining: boolean) => void,
  path = address,
  origin?: string,
) {
  // Only the local control socket can issue an invitation. A lost CLI cannot hold a room indefinitely.
  let active:
    | { id: string; probe: string; routed: boolean; room: Extract<ReturnType<Rooms["verify"]>, { ok: true }> }
    | undefined;
  let lease: NodeJS.Timeout | undefined;
  // A route check never reserves a player or a room.
  let route: { id: string; probe: string; routed: boolean } | undefined;
  let expiry: NodeJS.Timeout | undefined;
  function clearRoute() {
    clearTimeout(expiry);
    route = undefined;
  }
  // A proxy may still point at an older deployment. Never send the room code over the probe.
  function connected(socket: WebSocket) {
    if (route && !route.routed)
      socket.once("ping", data => {
        if (route && data.toString() === route.probe) route.routed = true;
      });
    if (!active || active.routed || socket.readyState !== socket.OPEN) return;
    socket.once("ping", data => {
      if (active && data.toString() === active.probe) active.routed = true;
    });
  }
  function release() {
    clearTimeout(lease);
    active?.room.close();
    active = undefined;
  }
  function renew() {
    clearTimeout(lease);
    lease = setTimeout(release, 20_000).unref();
  }
  function verify(action: VerifyAction, id: string) {
    if (action === "route-assets")
      return { origin, release: process.env.SIMWREN_RELEASE, assets: assetManifest.get(gameServer)?.() };
    if (action === "route-start") {
      if (route) return { code: "busy" };
      route = { id, probe: randomBytes(16).toString("hex"), routed: false };
      expiry = setTimeout(clearRoute, 20000).unref();
      return { probe: route.probe };
    }
    if (action === "route-read") return { routed: route?.id === id && route.routed };
    if (action === "route-stop") {
      if (route?.id === id) clearRoute();
      return { stopped: true };
    }
    if (action === "verify-start") {
      if (active) return { code: "busy" };
      const room = rooms.verify();
      if (!room.ok) return { code: room.code };
      active = { id, room, probe: randomBytes(16).toString("hex"), routed: false };
      renew();
      return { probe: active.probe, origin };
    }
    if (!active || active.id !== id) return { code: "missing" };
    if (action === "verify-stop") {
      release();
      return { stopped: true };
    }
    renew();
    if (action === "verify-route") {
      if (!active.routed) return { code: "route" };
      const { closeCode } = active.room.progress();
      if (closeCode !== undefined) return { code: closeCode === 4003 ? "expired" : "ended" };
      return { invite: active.room.invite };
    }
    return active.room.progress();
  }
  const server = createServer((req, res) => {
    if (req.method !== "POST" || !req.url?.startsWith("/")) return res.writeHead(403).end();
    const action = req.url.slice(1);
    if (isVerification(action)) {
      const id = req.headers["x-simwren-run"];
      if (typeof id !== "string" || !/^[a-f0-9]{32}$/.test(id)) return res.writeHead(400).end();
      try {
        const result = verify(action, id);
        return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(result));
      } catch {
        return res.writeHead(500).end();
      }
    }
    if (!isAction(action)) return res.writeHead(400).end();
    if (action !== "status" && rooms.draining !== (action === "drain")) {
      rooms.setDraining(action === "drain");
      report(rooms.draining);
    }
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(status(rooms)));
  });
  server.listen(path);
  await once(server, "listening");
  server.unref();
  sockets.on("connection", connected);
  return () => {
    sockets.off("connection", connected);
    clearRoute();
    release();
    server.close();
  };
}

export async function control(action: Action | VerifyAction, socketPath = address, run?: string) {
  const req = request({
    socketPath,
    path: "/" + action,
    method: "POST",
    headers: run ? { "x-simwren-run": run } : {},
    agent: false,
    signal: AbortSignal.timeout(3000),
  });
  const response = once(req, "response");
  req.end();
  const [res] = await response;
  let body = "";
  for await (const data of res) body += data;
  if (res.statusCode !== 200) throw new Error("Control request failed.");
  return body;
}

// Executed by Docker inside the selected container.
if (import.meta.main) {
  try {
    const action = process.argv[2];
    if (!isAction(action) && !isVerification(action)) throw new Error();
    process.stdout.write(await control(action, address, process.argv[3]));
  } catch {
    console.error("Cannot reach the room host. Check the container status.");
    process.exitCode = 1;
  }
}
