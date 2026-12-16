import { once } from "node:events";
import { createServer, request } from "node:http";
import type { createRoomHost } from "../src/server/host.ts";

// Linux abstract sockets are local to this container's network namespace.
// The control listener has no TCP port and needs no writable filesystem.
const address = "\0simwren-control-v1";
type Rooms = ReturnType<typeof createRoomHost>["rooms"];
export type Action = "status" | "drain" | "open";

export function isAction(value: unknown): value is Action {
  return value === "status" || value === "drain" || value === "open";
}

function status(rooms: Rooms) {
  const counts = { waiting: 0, playing: 0, paused: 0 };
  for (const room of rooms.list()) counts[room.phase]++;
  return { draining: rooms.draining, ...counts };
}

export async function startControl(rooms: Rooms, report: (draining: boolean) => void, path = address) {
  const server = createServer((req, res) => {
    if (req.method !== "POST" || !req.url?.startsWith("/")) return res.writeHead(403).end();
    const action = req.url.slice(1);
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
  return () => server.close();
}

export async function control(action: Action, socketPath = address) {
  const req = request({
    socketPath,
    path: "/" + action,
    method: "POST",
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
    if (!isAction(action)) throw new Error();
    process.stdout.write(await control(action));
  } catch {
    console.error("Cannot reach the room host. Check the container status.");
    process.exitCode = 1;
  }
}
