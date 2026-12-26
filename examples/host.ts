import { existsSync, realpathSync } from "node:fs";
import type { Server } from "node:http";
import { requireLocalHost } from "../src/server.ts";

/** Print one line and end the process, because an open host can keep it alive. */
function stop(message: string): never {
  console.error(message);
  process.exit(1);
}

/** The file that the user named does not exist. Any other missing file is a fault of the checkout. */
function missingInput(error: unknown) {
  if (!(error instanceof Error && "code" in error && "path" in error)) return false;
  return error.code === "ENOENT" && error.path === process.argv[2];
}

export function runHost(
  entry: ImportMeta,
  create: () => { server: Server },
  title: string,
  defaultPort: number,
) {
  // Early Node 24 releases lack import.meta.main.
  const main = process.argv[1];
  if (!(entry.main ?? (main && existsSync(main) && entry.filename === realpathSync(main)))) return;
  const port = Number(process.env.PORT ?? defaultPort);
  let server: Server;
  try {
    ({ server } = create());
  } catch (error) {
    if (missingInput(error)) stop(`File not found: ${JSON.stringify(process.argv[2])}. Check the path.`);
    throw error;
  }
  // Another website could reach this port through a name that it points at this computer.
  requireLocalHost(server);
  function failed(error: Error) {
    // Another port cannot repair any other error, so keep its details.
    if ("code" in error && (error.code === "EADDRINUSE" || error.code === "EACCES"))
      stop(`Cannot listen on port ${port}. Set PORT to another port, or to 0 for a free port.`);
    throw error;
  }
  // The WebSocket server also listens for this error and would throw it first.
  server.prependOnceListener("error", failed);
  server.listen(port, "127.0.0.1", () => {
    server.off("error", failed);
    const address = server.address();
    if (!address || typeof address !== "object") return;
    console.log(title + " ready on port", address.port);
    // Scripts read the port from stdout, so the address for people goes to stderr.
    console.error(`Open http://127.0.0.1:${address.port}/ on this computer.`);
  });
}
