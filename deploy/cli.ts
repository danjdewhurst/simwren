import { join, resolve } from "node:path";
import { isAction } from "./control.ts";
import { assetFailure, compileProject } from "../src/cli/project.ts";
import { readAssetList } from "../src/server/assets.ts";
import type { Command } from "../src/cli/cli.ts";
import { settings } from "./config.ts";
import { deploy, manage, imageId, volumeName, type Deployment, type GameModules } from "./docker.ts";
import { canOutput, outputProject, projectModules, StageImportError } from "./stage.ts";

export function deployCommand(kind: "examples" | "project"): Command {
  const project = kind === "project";
  return {
    name: "deploy",
    help: project
      ? "deploy [--port N] [--max-rooms N] [--origin HTTPS_ORIGIN] [--image sha256:ID] [--data NAME] [--json]\ndeploy --output DIRECTORY [--json]\n    Deploy this trusted game to a new local Docker container. Defaults to a free port and 16 rooms. --data keeps player saves from ./data in the Docker volume NAME. --output writes a new folder that runs with Node.js and without Docker."
      : "deploy [--game seed-dash|tide-call] [--port N] [--max-rooms N] [--origin HTTPS_ORIGIN] [--image sha256:ID] [--json]\n    Start a new private Docker host on loopback. Defaults to Seed Dash, a free port and 16 rooms.",
    options: [...(project ? ["data", "output"] : ["game"]), "port", "max-rooms", "origin", "image"],
    async run({ options }) {
      let config: Deployment;
      const output = options.get("output");
      try {
        if (
          output !== undefined &&
          ["port", "max-rooms", "origin", "image", "data"].some(name => options.has(name))
        )
          throw new Error(
            "Use --output without other deployment options. Set PORT, SIMWREN_ORIGIN and SIMWREN_MAX_ROOMS when you start the folder.",
          );
        const value = options.get("port") ?? "0";
        if (!/^\d+$/.test(value) || Number(value) > 65535) throw new Error("Choose a port from 0 to 65535.");
        const image = options.get("image");
        if (image !== undefined && !imageId.test(image)) throw new Error("Use a full local sha256 image ID.");
        const data = options.get("data");
        if (data !== undefined && !volumeName.test(data))
          throw new Error(
            "Use a Docker volume name of 2 to 255 letters, digits, dots, hyphens or underscores, not a path.",
          );
        config = {
          ...settings(options.get("game"), options.get("max-rooms"), options.get("origin"), kind),
          port: Number(value),
          image,
          data,
        };
      } catch (error) {
        return {
          ok: false,
          code: "usage",
          reason: "Invalid deployment settings.",
          nextStep: error instanceof Error ? error.message : "Run deploy --help.",
        };
      }
      const directory = output === undefined ? undefined : resolve(output);
      const refused = {
        ok: false,
        code: "output",
        reason: `Cannot write the folder ${directory}.`,
        nextStep:
          "Choose an unused name outside dist, in an existing writable directory. Check the generated game files.",
      } as const;
      // Check before the compile, which can create the path.
      if (directory && !(await canOutput(directory))) return refused;
      let modules: GameModules | undefined;
      if (project && !config.image) {
        const build = await compileProject();
        if (!build.ok) return build;
        const staged = await projectModules(build.emitted);
        if (!staged.ok) return staged;
        modules = { server: staged.modules, client: build.client };
        try {
          readAssetList();
        } catch (error) {
          const failure = assetFailure(error);
          if (failure) return failure;
          throw error;
        }
      }
      const controller = new AbortController();
      const stop = () => controller.abort();
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
      try {
        if (directory && modules) {
          await outputProject(directory, modules.server, modules.client, controller.signal);
          return {
            ok: true,
            directory,
            nextStep: `Run node ${JSON.stringify(join(directory, "app/start.mjs"))}. Read app/README.md in the folder before you invite players.`,
          };
        }
        return await deploy(config, controller.signal, modules);
      } catch (error) {
        if (!directory) throw error;
        if (controller.signal.aborted)
          return { ...refused, reason: "Deployment cancelled.", nextStep: "Retry the command." };
        const failure = assetFailure(error);
        if (failure) return failure;
        if (error instanceof StageImportError)
          return {
            ...refused,
            code: "build",
            reason: error.message,
            nextStep: "Check the SDK installation.",
          };
        return refused;
      } finally {
        process.off("SIGINT", stop);
        process.off("SIGTERM", stop);
      }
    },
  };
}

export const hostCommand: Command = {
  name: "host",
  argument: "CONTAINER",
  help: "host CONTAINER [--action status|drain|open] [--json]\n    Show room counts for a deployed host. Drain pauses new rooms. Open accepts new rooms again.",
  options: ["action"],
  run({ argument, options }) {
    const action = options.get("action") ?? "status";
    if (!isAction(action)) {
      return {
        ok: false,
        code: "usage",
        reason: "Unknown host action.",
        nextStep: "Use --action status, drain or open.",
      };
    }
    return manage(argument, action);
  },
};
