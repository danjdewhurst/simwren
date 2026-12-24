import { readFileSync } from "node:fs";
import { createHost } from "../../src/server/host.ts";
import { listenHost } from "../../src/server/listen.ts";
import { requireLocalHost, retainMatch } from "../../src/server.ts";
import { game as createGame, files, linked } from "./exported.ts";

const port = process.env.PORT ?? "3185";
if (!/^\d+$/.test(port) || Number(port) > 65535)
  throw new RangeError("Set PORT to an integer from 0 to 65535.");
const profile = process.env.SIMWREN_PROFILE === "1";
const game = createGame(profile);
if (profile)
  files["/"] = [
    "text/html",
    Buffer.from(
      readFileSync("player.html", "utf8").replace("<title>", '<meta name="simwren-profile"><title>'),
    ),
  ];
const host = createHost(game, files);
if (game.initial().journal || linked || game.initial().world.environment) retainMatch(host.server);
requireLocalHost(host.server);
try {
  const bound = await listenHost(host, Number(port), "127.0.0.1");
  console.log("Game ready on port", bound.port);
  console.error(`Open http://127.0.0.1:${bound.port}/ on this computer.`);
} catch (cause) {
  throw new Error("Cannot bind port " + port + ". Set PORT to an available local port.", { cause });
}
