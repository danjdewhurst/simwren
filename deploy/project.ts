import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Project } from "../src/project.ts";
import { assetFiles } from "../src/server/assets.ts";
import { roomClientFiles } from "../src/server/client-files.ts";
import { health, hostOptions, runImage } from "./runtime.ts";

if (import.meta.main) {
  await runImage("project", async (config, report) => {
    const { default: project }: { default: Project } = await import(
      pathToFileURL(resolve("dist/live/simwren.js")).href
    );
    if (!project.createRoomHost) throw new Error("Missing private host.");
    return project.createRoomHost(
      {
        "/": ["text/html", "dist/live/index.html"],
        "/client.js": ["text/javascript", "dist/live/client.js"],
        "/simwren-ui.js": ["text/javascript", fileURLToPath(import.meta.resolve("simwren/ui"))],
        "/simwren-level.js": ["text/javascript", fileURLToPath(import.meta.resolve("simwren/level"))],
        "/simwren-assets.js": ["text/javascript", fileURLToPath(import.meta.resolve("simwren/assets"))],
        ...assetFiles("dist/live"),
        ...health,
        ...roomClientFiles(),
      },
      hostOptions(config, report),
    );
  });
}
