import { existsSync, realpathSync } from "node:fs";
import type { Server } from "node:http";

export function runHost(
  entry: ImportMeta,
  create: () => { server: Server },
  title: string,
  defaultPort: number,
) {
  // Early Node 24 releases lack import.meta.main.
  const main = process.argv[1];
  if (!(entry.main ?? (main && existsSync(main) && entry.filename === realpathSync(main)))) return;
  const { server } = create();
  server.listen(Number(process.env.PORT ?? defaultPort), "127.0.0.1", () => {
    const address = server.address();
    if (!address || typeof address !== "object") return;
    console.log(title + " ready on port", address.port);
    // Scripts read the port from stdout, so the address for people goes to stderr.
    console.error(`Open http://127.0.0.1:${address.port}/ on this computer.`);
  });
}
