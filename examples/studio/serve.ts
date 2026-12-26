import { sharedHost, roster } from "./shared-host.ts";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseProject, projectLevel } from "../../src/project3d.ts";
import { createHost } from "../../src/server/host.ts";
import { requireLocalHost, retainMatch } from "../../src/server.ts";
import { runHost } from "../host.ts";
import { addons, threeFiles } from "./assets.ts";
import { hostedPlayerGame } from "./player-game.ts";
import { readExport } from "./read.ts";
import { runtime } from "./runtime.ts";
import { sample } from "./sample.ts";

export function createStudioHost(input: unknown = sample, members?: unknown) {
  const project = parseProject(input);
  const level = projectLevel(project);
  const three = import.meta.resolve("three");
  const files: Parameters<typeof createHost>[1] = {
    "/runtime.tar": ["application/octet-stream", new Uint8Array(runtime())],
    "/": ["text/html", "examples/studio/index.html"],
    "/project.json": ["application/json", Buffer.from(JSON.stringify(project))],
    "/level.json": ["application/json", Buffer.from(JSON.stringify(level))],
    "/three-license": ["text/plain", fileURLToPath(new URL("../LICENSE", three))],
  };
  for (const name of [
    "profile",
    "model-usage",
    "timeline",
    "client",
    "editor-ui",
    "editor-session",
    "object-inspector",
    "play-session",
    "shared",
    "asset-review",
    "pottery",
    "panels",
    "player-ui",
    "player-game",
    "panel-editor",
    "quest-editor",
    "editor",
    "rules",
    "routes",
    "route-worker",
    "archive",
    "controls",
    "drafts",
    "gltf",
    "pose",
    "game",
    "viewport",
    "display",
    "appearance",
    "appearance-panel",
    "sample",
    "simulation",
    "navigation",
    "behaviour-panel",
    "behaviour",
    "transform",
    "terrain",
    "workspace",
    "prefabs",
    "prefab-panel",
  ])
    files[`/${name}.js`] = ["text/javascript", `dist/examples/studio/${name}.js`];
  for (const name of [
    "environment",
    "plugins",
    "layout",
    "level",
    "level3d",
    "level3d-core",
    "rules3d",
    "project3d",
    "gltf",
    "world3d",
    "trig",
    "random",
    "predict",
    "client/connection",
    "client/ui/controls",
    "client/ui/movement",
  ])
    files[`/src/${name}.js`] = ["text/javascript", `dist/src/${name}.js`];
  for (const name of threeFiles) files[`/${name}`] = ["text/javascript", fileURLToPath(new URL(name, three))];
  for (const name of [...addons, "exporters/GLTFExporter"])
    files[`/addons/${name}.js`] = [
      "text/javascript",
      fileURLToPath(import.meta.resolve(`three/addons/${name}.js`)),
    ];
  const game = hostedPlayerGame(project, process.env.SIMWREN_PROFILE === "1");
  if (process.env.SIMWREN_PROFILE === "1")
    files["/"] = [
      "text/html",
      Buffer.from(
        readFileSync("examples/studio/index.html", "utf8").replace(
          "<title>",
          '<meta name="simwren-profile"><title>',
        ),
      ),
    ];
  const authors = members === undefined ? undefined : roster(members);
  const host = createHost(game, files);
  if (level.quest || level.environment || game.initial().world.checkpoint) retainMatch(host.server);
  if (authors) return { ...host, server: sharedHost(host.server, project, authors) };
  requireLocalHost(host.server);
  return host;
}

export function parseMembers(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("Invalid JSON in SIMWREN_STUDIO_MEMBERS file.");
  }
}

runHost(
  import.meta,
  () => {
    const path = process.argv[2];
    const config = process.env.SIMWREN_STUDIO_MEMBERS;
    return createStudioHost(
      path === undefined ? sample : readExport(path),
      config ? parseMembers(readFileSync(config, "utf8")) : undefined,
    );
  },
  "Studio",
  3184,
);
