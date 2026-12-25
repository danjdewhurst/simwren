import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { peer } from "./room-peer.ts";

interface Lights {
  lights: number;
  turn: number;
  step: number;
  match: string;
  winner: number | null;
}

/** Play one Last Light match to its end. The first player wins. */
async function win(url: string, profile?: string) {
  const a = peer<Lights>(url, { type: "create", ...(profile ? { profile } : {}) });
  await a.until(f => f.phase === "waiting", 30_000);
  const { invite } = a.seat;
  assert(invite);
  const b = peer<Lights>(url, { type: "join", invite });
  await Promise.all([a, b].map(p => p.until(f => f.phase === "playing", 30_000)));
  const { match } = a.frame.state;
  while (a.frame.state.winner === null) {
    const { turn, step } = a.frame.state;
    (turn === 0 ? a : b).send({ match, step, take: 1 });
    await Promise.all([a, b].map(p => p.until(f => f.state.step === step + 1, 30_000)));
  }
  assert.equal(a.frame.state.winner, 0);
  return { a, b, match, profile: a.seat.profile };
}

/**
 * Keep the wins of a player across two containers with one volume. The caller supplies a Last Light project, the
 * deploy command, its Docker access and a new volume name, and removes the containers before the volume.
 */
export async function checkSaves(
  project: string,
  deploy: (...options: string[]) => Promise<{ image: string; container: string; url: string; data?: string }>,
  docker: (...args: string[]) => Promise<string>,
  volume: string,
) {
  const entry = join(project, "simwren.ts");
  const source = await readFile(entry, "utf8");
  const saved = source
    .replace("createHost, createRoomHost", "createHost, createRoomHost, createSqliteSaveStore")
    .replace(
      "      ...options,\n",
      `      ...options,
      saves: {
        store: createSqliteSaveStore("./data/players.sqlite"),
        gameId: "last-light",
        progress: (state: State, slot: number) => ({ won: state.winner === slot }),
        accepts: (value: unknown): value is { won: boolean } =>
          !!value && typeof value === "object" && "won" in value && typeof value.won === "boolean",
        // The match ID shows the restored progress to the test.
        restore: (state: State, _: number, { won }: { won: boolean }) => ({ ...state, match: "won-" + won }),
      },
`,
    );
  assert.notEqual(saved, source);
  await writeFile(entry, saved);
  function failure(code: string, text: RegExp) {
    return (error: unknown) => {
      assert(error instanceof Error && "stdout" in error);
      const result = JSON.parse(String(error.stdout));
      assert.equal(result.code, code);
      assert.match(result.reason + result.nextStep, text);
      return true;
    };
  }
  let running: string | undefined;
  try {
    // Without a volume the read-only container must fail at once, not at a later visit.
    await assert.rejects(deploy(), failure("health", /--data NAME/));
    const first = await deploy("--data", volume);
    running = first.container;
    assert.equal(first.data, volume);
    const inside = (container: string, ...args: string[]) => docker("exec", container, ...args);
    assert.equal(await inside(first.container, "stat", "-c", "%U:%G %a", "/app/data"), "node:node 700");
    await assert.rejects(inside(first.container, "touch", "/app/other"));
    const count =
      'const {DatabaseSync}=require("node:sqlite");console.log(new DatabaseSync("/app/data/players.sqlite").prepare("SELECT count(*) AS n FROM simwren_saves").get().n)';
    assert.equal(await inside(first.container, "node", "-e", count), "0");
    const played = await win(first.url);
    assert(played.profile);
    // A second host must not write the same saves. The first one goes on.
    await assert.rejects(
      deploy("--image", first.image, "--data", volume),
      failure("data", new RegExp(first.container.slice(0, 12))),
    );
    assert.equal(played.a.socket.readyState, played.a.socket.OPEN);
    await docker("stop", "--time", "15", first.container);
    running = undefined;
    const second = await deploy("--image", first.image, "--data", volume);
    running = second.container;
    assert.equal((await win(second.url, played.profile)).match, "won-true");
  } finally {
    await writeFile(entry, source);
    if (running) await docker("stop", "--time", "15", running).catch(() => {});
  }
}
