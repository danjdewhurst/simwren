import { createRoomHost } from "../src/server/host.ts";
import { createLocalSaveStore, type SaveStore } from "../src/server/saves.ts";
import { tally, tallySaves } from "./save-game.ts";

// A separate host process for the save tests: node test/save-host.ts DIRECTORY
const directory = process.argv[2];
if (!directory) throw new Error("Pass a save directory.");
const local = createLocalSaveStore(directory);
const store: SaveStore = {
  read: key => local.read(key),
  async write(key, text) {
    await local.write(key, text);
    // Report only test progress. Never print a profile key.
    process.stdout.write(JSON.stringify({ saved: JSON.parse(text).progress }) + "\n");
  },
};
const { server, sockets, rooms } = createRoomHost(tally, {}, { saves: tallySaves(store) });
server.listen(0, "127.0.0.1", () => {
  const address = server.address();
  const port = address && typeof address === "object" ? address.port : 0;
  process.stdout.write(JSON.stringify({ ready: true, port }) + "\n");
});
process.once("SIGTERM", () => {
  rooms.stop();
  for (const socket of sockets.clients) socket.terminate();
  sockets.close();
  server.close();
  // Pending save writes keep the event loop alive until they finish.
});
