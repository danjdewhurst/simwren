import { on, once } from "node:events";
import { createServer, type Server } from "node:http";
import { WebSocket } from "ws";
import { attachRoom } from "../../src/server/index.ts";
import { attachSpectators } from "../../src/spectators.ts";
import { createTideCall, type Deal, type View } from "../tide-call/game.ts";

export async function listen(server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP listener");
  return "ws://127.0.0.1:" + address.port;
}

export function client(url: string, authorization?: string) {
  const socket = new WebSocket(url, { headers: { authorization: authorization ?? "" } });
  const messages = on(socket, "message", { close: ["close"] });
  return {
    socket,
    send: (value: unknown) => socket.send(JSON.stringify(value)),
    async read() {
      const item = await messages.next();
      if (item.done) throw new Error("Socket closed before snapshot");
      return JSON.parse(item.value[0].toString());
    },
  };
}

interface EventFrame {
  type: "live" | "replay";
  camera: number;
  tick: number;
  view: { score: number; last: Deal["last"]; winner: number | null };
}

// Synthetic deal and credentials for a local, reproducible multiplayer trial.
export async function play(watch: boolean) {
  const players = createServer();
  const observers = createServer();
  const game = { ...createTideCall("trial"), tickMs: 20, requireFullRoom: true };
  const capture = watch
    ? attachSpectators<Deal>(observers, {
        limit: 1,
        cameras: 2,
        history: 256,
        delayTicks: 1,
        admit: req => (req.headers.authorization === "trial" ? [0, 1] : null),
        project: (state, slot) => ({ score: state.scores[slot], last: state.last, winner: state.winner }),
      })
    : undefined;
  attachRoom(players, game, capture);
  const playUrl = (await listen(players)) + "/play";
  const watchUrl = (await listen(observers)) + "/watch";
  const pair = [client(playUrl), client(playUrl)];
  let spectator: ReturnType<typeof client> | undefined;
  async function turn(round: number) {
    return Promise.all(
      pair.map(async player => {
        while (true) {
          const snapshot = await player.read();
          const view: View = snapshot.state;
          if (!snapshot.connected.every(Boolean)) continue;
          if (view.winner !== null) return view;
          if (view.round === round && view.actions.length) {
            player.send(view.actions[0]);
            return view;
          }
        }
      }),
    );
  }
  try {
    await turn(1);
    await turn(2);
    let highlight:
      | {
          live: EventFrame;
          event: Omit<EventFrame, "type">;
          replay: EventFrame;
          clip: { version: number; frames: Omit<EventFrame, "type">[] };
        }
      | undefined;
    if (watch) {
      spectator = client(watchUrl, "trial");
      await once(spectator.socket, "open");
      spectator.send({ type: "live", camera: 1 });
      let live: EventFrame;
      do {
        live = await spectator.read();
      } while (live.camera !== 1 || !live.view.last);
      // A slow join can see the same round for several idle ticks.
      // Seek the first retained score. Older ticks can expire during a slow join.
      let low = Math.max(0, live.tick - 254),
        high = live.tick;
      async function seek(tick: number): Promise<EventFrame | undefined> {
        if (!spectator) throw new Error("Spectator disconnected");
        spectator.send({ type: "seek", tick });
        for (;;) {
          const response = await spectator.read();
          if (response.type !== "live") return response.type === "replay" ? response : undefined;
        }
      }
      while (low < high) {
        const middle = Math.floor((low + high) / 2);
        if ((await seek(middle))?.view.last) high = middle;
        else low = middle + 1;
      }
      const replay = await seek(low);
      if (replay?.view.last?.round !== 1) throw new Error("First score unavailable.");
      const event = { tick: replay.tick, camera: replay.camera, view: replay.view };
      spectator.send({ type: "highlight", from: event.tick - 1, to: event.tick });
      const clip = await spectator.read();
      if (clip.type !== "highlight" || clip.frames[0]?.view.last !== null)
        throw new Error("Score transition expired.");
      highlight = { live, event, replay, clip };
    }
    for (let round = 3; round <= 5; round++) await turn(round);
    const results = (await turn(6)).map(({ winner, scores, last }) => ({ winner, scores, last }));
    return { results, highlight };
  } finally {
    spectator?.socket.terminate();
    for (const player of pair) player.socket.terminate();
    players.close();
    capture?.close();
    observers.close();
  }
}

if (import.meta.main) console.log(JSON.stringify(await play(true)));
