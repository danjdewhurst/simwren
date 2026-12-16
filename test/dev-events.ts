import { WebSocket } from "ws";

/**
 * Collect developer events from a WebSocket. Each `until` call consumes events up to its match,
 * so the next call waits for a later event.
 */
export function devEvents(url: string, headers: Record<string, string> = {}) {
  const socket = new WebSocket(url, { headers });
  const events: { type: string; [field: string]: unknown }[] = [];
  const waiting = new Set<() => void>();
  socket.on("message", data => {
    events.push(JSON.parse(data.toString()));
    for (const wake of waiting) wake();
  });
  socket.on("close", () => {
    for (const wake of waiting) wake();
  });
  let cursor = 0;
  async function until<T>(type: string, match: (data: T) => boolean = () => true): Promise<T> {
    for (;;) {
      while (cursor < events.length) {
        const event = events[cursor++];
        if (event?.type === type && match(event as T)) return event as T;
      }
      if (socket.readyState === WebSocket.CLOSED) throw new Error(`Events closed before ${type}.`);
      await new Promise<void>(resolve => {
        const wake = () => {
          waiting.delete(wake);
          resolve();
        };
        waiting.add(wake);
      });
    }
  }
  return { socket, until, events };
}
