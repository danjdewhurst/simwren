import { once } from "node:events";
import type { createHost } from "./host.ts";

type Host = ReturnType<typeof createHost> & { rooms?: { stop(): void | Promise<void> } };

/** The caller owns the bind address and request policy. */
export async function listenHost({ server, sockets, rooms }: Host, port: number, address: string) {
  async function close() {
    const closed = Promise.all([once(server, "close"), once(sockets, "close")]);
    // Final save writes finish or time out before the process exits.
    const saved = Promise.allSettled([rooms?.stop()]);
    server.close();
    sockets.close();
    for (const peer of sockets.clients) peer.close(1001, "Server stopped");
    const timeout = setTimeout(() => {
      server.closeAllConnections();
      for (const peer of sockets.clients) peer.terminate();
    }, 1000);
    try {
      await closed;
      const [result] = await saved;
      if (result.status === "rejected") throw result.reason;
    } finally {
      clearTimeout(timeout);
    }
  }

  try {
    server.listen(port, address);
    // The WebSocket server forwards both listening and bind errors from HTTP.
    await once(sockets, "listening");
    const bound = server.address();
    if (!bound || typeof bound === "string") throw new Error("No TCP address.");
    return { port: bound.port, close };
  } catch (error) {
    await close();
    throw error;
  }
}
