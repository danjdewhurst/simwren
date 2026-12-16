import { once } from "node:events";
import { createServer, request } from "node:http";
import type { createRoomHost } from "../src/server/host.ts";

// Linux abstract sockets are local to this container's network namespace.
// The control listener has no TCP port and needs no writable filesystem.
const address = "\0simwren-control-v1";
type Rooms = ReturnType<typeof createRoomHost>["rooms"];
export type Action = "status" | "drain" | "open";
export type VerifyAction = "verify-start" | "verify-read" | "verify-stop";

function isVerification(value: unknown): value is VerifyAction {
  return value === "verify-start" || value === "verify-read" || value === "verify-stop";
}

export function isAction(value: unknown): value is Action {
  return value === "status" || value === "drain" || value === "open";
}

function status(rooms: Rooms) {
  const counts = { waiting: 0, playing: 0, paused: 0 };
  for (const room of rooms.list()) counts[room.phase]++;
  return { draining: rooms.draining, ...counts };
}

export async function startControl(
  rooms: Rooms,
  report: (draining: boolean) => void,
  path = address,
  origin?: string,
) {
  // Only the local control socket can issue an invitation. A lost CLI cannot hold a room indefinitely.
  let active: { id: string; room: Extract<ReturnType<Rooms["verify"]>, { ok: true }> } | undefined;
  let lease: NodeJS.Timeout | undefined;
  function release() {
    clearTimeout(lease);
    active?.room.close();
    active = undefined;
  }
  function verify(action: VerifyAction, id: string) {
    if (action === "verify-start") {
      if (active) return { code: "busy" };
      const room = rooms.verify();
      if (!room.ok) return { code: room.code };
      active = { id, room };
      lease = setTimeout(release, 20_000).unref();
      return { invite: room.invite, origin };
    }
    if (!active || active.id !== id) return { code: "missing" };
    if (action === "verify-stop") {
      release();
      return { stopped: true };
    }
    lease?.refresh();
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
  return () => {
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
