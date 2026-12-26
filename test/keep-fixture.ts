import assert from "node:assert/strict";
import { once } from "node:events";
import type { TestContext } from "node:test";
import { WebSocket } from "ws";
import type { WatchOptions } from "../src/dev.ts";
import { host, skipCompile } from "./watch-fixture.ts";

export interface Parts {
  slots?: number;
  tickMs?: number;
  /** More fields of the game. */
  extra?: string;
  initial?: string;
  rule?: string;
  view?: string;
  createHost?: string;
}

/** Each slot sees the count and only its own card. Only commands change the count, so a kept match is easy to tell. */
export const project = ({
  slots = 3,
  tickMs = 20,
  extra = "",
  initial = "count: 0, extra: {}",
  rule = "",
  view = "",
  createHost = "(files: Parameters<typeof createHost>[1]) => createHost(game, files)",
}: Parts = {}) => `import type { PrivateGame } from "simwren";
import { createServer } from "node:http";
import { WebSocketServer } from "ws";
import { defineProject } from "simwren/project";
import { createHost } from "simwren/server";
const initial = () => ({ cards: ["ace", "king", "queen", "ten"], ${initial} });
type State = ReturnType<typeof initial>;
const game: PrivateGame<State, number, { card: string; count: number }> = {
  slots: ${slots},
  tickMs: ${tickMs},
  ${extra}
  initial,
  accepts: (value): value is number => typeof value === "number",
  view(state, slot) {
    ${view}
    return { card: state.cards[slot] ?? "", count: state.count };
  },
  step(state, inputs) {
    const count = inputs.reduce<number>((sum, input) => sum + (input ?? 0), state.count);
    ${rule}
    return { ...state, count };
  },
};
const project = defineProject(game, {
  gameId: "keep",
  rulesRevision: "1",
  bots: Array.from({ length: ${slots} }, () => () => null),
  maxTicks: 1,
  done: () => true,
});
const custom = () => {
  const server = createServer((_req, res) => void res.end("custom"));
  return { server, sockets: new WebSocketServer({ server, path: "/play" }) };
};
void [custom, createHost];
export default { ...project, createHost: ${createHost} } as unknown as typeof project;
`;

type Frame = { slot: number; tick: number; connected: boolean[]; state: { card: string; count: number } };
const cards = ["ace", "king", "queen", "ten"];

export async function start(t: TestContext, options: Partial<WatchOptions> = {}) {
  const notes: string[] = [];
  const fixed = await host(
    t,
    {
      keepMatch: true,
      // A busy host must not end the wait. One test below shortens it.
      keepWaitMs: 60_000,
      matchChanged: (text, detail) => notes.push(detail ? `${text}\n${detail}` : text),
      replay: async (current, trace) => ({ ...current.replay(trace) }),
      ...options,
    },
    fixture => {
      skipCompile(fixture);
      fixture.write("simwren.ts", project());
    },
  );
  const { watch, write, until } = fixed;
  let generation = 1;
  /** Save a file and wait for the new room. */
  async function save(name: string, text: string) {
    write(name, text);
    generation++;
    await until(status => status.generation === generation);
  }
  /** Join like a page of one tab from the given build. Every frame must have the card of its own slot. */
  function tab(key?: string, build?: number) {
    const from = build === undefined ? "" : `simwren-build=${build}&`;
    const socket = new WebSocket(
      `ws://127.0.0.1:${watch.port}/play${key ? `?${from}simwren-tab=${key}` : ""}`,
    );
    t.after(() => socket.terminate());
    const closed = once(socket, "close");
    const frames: Frame[] = [];
    socket.on("message", data => frames.push(JSON.parse(data.toString())));
    let next = 0;
    async function frame(match: (frame: Frame) => boolean = () => true) {
      for (;;) {
        while (next < frames.length) {
          const found = frames[next++] as Frame;
          assert.equal(found.state.card, cards[found.slot]);
          if (match(found)) return found;
        }
        await once(socket, "message", { signal: t.signal });
      }
    }
    return { socket, closed, frames, frame };
  }
  const post = async (path: string, body: unknown = {}) =>
    (
      await fetch(`http://127.0.0.1:${watch.port}/simwren-dev/${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      })
    ).json();
  const change = () => watch.status().match;
  async function changed(match: (value: NonNullable<ReturnType<typeof change>>) => boolean) {
    const value = change();
    if (value && match(value)) return value;
    return (await until(status => status.match !== undefined && match(status.match))).match;
  }
  return { ...fixed, notes, save, tab, post, change, changed };
}

/** Two tabs play until the count is 5. */
export async function play({ tab }: Pick<Awaited<ReturnType<typeof start>>, "tab">) {
  const a = tab("a");
  assert.equal((await a.frame()).slot, 0);
  const b = tab("b");
  assert.equal((await b.frame()).slot, 1);
  a.socket.send("2");
  b.socket.send("3");
  await a.frame(({ state }) => state.count === 5);
  await b.frame(({ state }) => state.count === 5);
  return { a, b };
}
