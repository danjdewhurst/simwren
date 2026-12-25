import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Project } from "../src/project.ts";
import { assetFiles } from "../src/server/assets.ts";
import { moduleRoutes, roomClientFiles } from "../src/server/client-files.ts";
import { health, hostOptions, runImage } from "./runtime.ts";

/** The deploy stage copies only the game modules that client.ts imports into this directory. */
function clientModules(root = "dist/browser") {
  const files = readdirSync(root, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile());
  return new Map(
    files.map(entry => {
      const file = join(entry.parentPath, entry.name);
      return [relative(root, file).split(sep).join("/"), readFileSync(file)];
    }),
  );
}

/** Start the staged game from the application root. The start script of an output folder also calls this. */
export async function startProject() {
  // runImage creates a probe host and then the live host. Both share one read of the asset bytes.
  let assets: ReturnType<typeof assetFiles> | undefined;
  const sharedAssets = () => {
    assets ??= assetFiles("dist/live");
    return assets;
  };
  await runImage("project", async (config, report) => {
    const { default: project }: { default: Project } = await import(
      pathToFileURL(resolve("dist/live/simwren.js")).href
    );
    if (!project.createRoomHost) throw new Error("Missing private host.");
    return project.createRoomHost(
      {
        ...moduleRoutes(clientModules()),
        "/": ["text/html", "dist/live/index.html"],
        "/client.js": ["text/javascript", "dist/live/client.js"],
        "/simwren-ui.js": ["text/javascript", fileURLToPath(import.meta.resolve("simwren/ui"))],
        "/simwren-level.js": ["text/javascript", fileURLToPath(import.meta.resolve("simwren/level"))],
        "/simwren-assets.js": ["text/javascript", fileURLToPath(import.meta.resolve("simwren/assets"))],
        "/simwren-audio.js": ["text/javascript", fileURLToPath(import.meta.resolve("simwren/audio"))],
        "/simwren-predict.js": ["text/javascript", fileURLToPath(import.meta.resolve("simwren/predict"))],
        "/simwren-input.js": ["text/javascript", fileURLToPath(import.meta.resolve("simwren/input"))],
        "/simwren-physics.js": ["text/javascript", fileURLToPath(import.meta.resolve("simwren/physics"))],
        ...sharedAssets(),
        ...health,
        ...roomClientFiles(),
      },
      hostOptions(config, report),
    );
  });
}

if (import.meta.main) await startProject();
