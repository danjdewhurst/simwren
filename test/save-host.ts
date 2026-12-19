import { createRoomHost } from "../src/server/host.ts";
import { createLocalSaveStore, type SaveStore } from "../src/server/saves.ts";
import { tally, tallySaves } from "./save-game.ts";

// A separate host process for the save tests: node test/save-host.ts DIRECTORY [DELAY_MS]
// A delay holds each write, so a test can stop the host with a write still queued.
const directory = process.argv[2];
if (!directory) throw new Error("Pass a save directory.");
const delay = Number(process.argv[3] ?? 0);
const local = createLocalSaveStore(directory);
const store: SaveStore = {
  read: (game, key) => local.read(game, key),
  async write(game, key, text) {
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    await local.write(game, key, text);
    // Report only test progress. Never print a profile key.
    process.stdout.write(JSON.stringify({ saved: JSON.parse(text).progress }) + "\n");
  },
  close: () => local.close(),
};
const { server, sockets, rooms } = createRoomHost(tally, {}, { saves: tallySaves(store) });
server.listen(0, "127.0.0.1", () => {
  const address = server.address();
  const port = address && typeof address === "object" ? address.port : 0;
  process.stdout.write(JSON.stringify({ ready: true, port }) + "\n");
});
process.once("SIGTERM", async () => {
  const saved = rooms.stop();
  for (const socket of sockets.clients) socket.terminate();
  sockets.close();
  server.close();
  // Exit only after the final writes and the lock release.
  await saved;
  process.stdout.write(JSON.stringify({ stopped: true }) + "\n");
  // Let Node flush stdout and exit when all handles close.
});
