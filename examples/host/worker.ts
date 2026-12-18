import { settings } from "../../deploy/config.ts";
import { probe } from "../../deploy/probe.ts";
import { createAlphaHost } from "../../deploy/serve.ts";
import { listenHost } from "../../src/server/listen.ts";

if (!process.send) throw new Error("Start this worker through the host demo.");
process.once("disconnect", () => process.exit(1));
const config = settings("seed-dash", "1");
await probe(
  createAlphaHost(config, () => {}),
  config,
);
const host = createAlphaHost(config, event => {
  if (event.type === "joined") {
    clearTimeout(idle);
    host.rooms.setDraining(true);
  }
  if (event.type === "closed") finish();
});
host.server.maxConnections = 8;
const { port, close } = await listenHost(host, 0, "127.0.0.1");
let closing = false;
function finish() {
  if (closing) return;
  closing = true;
  clearTimeout(idle);
  void close().then(() => process.exit(0));
}
const idle = setTimeout(finish, Number(process.argv[2]));
process.send(port);
