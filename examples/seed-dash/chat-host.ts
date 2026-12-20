import { readFileSync } from "node:fs";
import { createHost } from "../../src/server/host.ts";
import { runHost } from "../host.ts";
import { game } from "./game.ts";
import { seedDashFiles } from "./serve.ts";

export function chatHost() {
  const page = readFileSync("examples/seed-dash/index.html", "utf8")
    .replace("</main>", readFileSync("examples/seed-dash/chat.html", "utf8") + "</main>")
    .replace('src="/client.js"', 'src="/chat.js"');
  return createHost(
    { ...game, cadence: { every: 1, maxCatchUp: 1 } },
    {
      ...seedDashFiles,
      "/": ["text/html", Buffer.from(page)],
      "/chat.js": ["text/javascript", "dist/examples/seed-dash/chat.js"],
      "/src/client/voice.js": ["text/javascript", "dist/src/client/voice.js"],
    },
    undefined,
    { radius: 3, member: (field, slot) => ({ team: "wrens", position: field.birds[slot] }) },
  );
}
runHost(import.meta, chatHost, "Seed Dash chat", 3188);
