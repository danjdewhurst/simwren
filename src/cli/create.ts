import {
  type BigIntStats,
  closeSync,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { Command } from "./cli.ts";

/**
 * Choose the starter's SDK dependency. A checkout, local directory or tarball install keeps a file: link to
 * this SDK. An SDK that npm or npx installed from a registry gives the compatible npm range instead.
 */
export function sdkDependency(sdk: string, version: string) {
  const parts = sdk.split(sep);
  const first = parts.indexOf("node_modules");
  const local = `file:${sdk}`;
  if (first < 1 || typeof version !== "string" || version === "") return local;
  // npm records each installed package's source in the hidden lockfile of the top-level node_modules.
  let resolved: unknown;
  try {
    const lock = JSON.parse(
      readFileSync(join(parts.slice(0, first + 1).join(sep), ".package-lock.json"), "utf8"),
    );
    resolved = lock?.packages?.[parts.slice(first).join("/")]?.resolved;
  } catch {
    // Another package manager or an older npm wrote this installation. Assume a registry install.
  }
  return typeof resolved === "string" && resolved.startsWith("file:") ? local : `^${version}`;
}

export const createCommand: Command = {
  name: "create",
  argument: "a new project directory",
  help: "create DIRECTORY [--layout responsive] [--json]\n    Write the minimal starter or choose a responsive canvas and touch controls. Then run npm install in the new directory. An SDK from npm adds its version range. A checkout or local archive adds a file: link to that SDK.",
  options: ["layout"],
  run({ argument, options }) {
    const layout = options.get("layout");
    if (layout !== undefined && layout !== "responsive") {
      return {
        ok: false,
        code: "usage",
        reason: "Unknown starter layout.",
        nextStep: "Use --layout responsive or omit --layout for the minimal starter.",
      };
    }
    // The package self-reference resolves to dist/src/game.js in both CLI entry points.
    const sdk = fileURLToPath(new URL("../../", import.meta.resolve("simwren")));
    const template = join(sdk, "templates/starter");
    if (!existsSync(join(sdk, "dist/src/cli/bin.js"))) {
      return {
        ok: false,
        code: "create",
        reason: "The local SDK build is missing.",
        nextStep: "Run npm run build in the SDK checkout and retry.",
      };
    }
    try {
      mkdirSync(argument, { mode: 0o700 });
    } catch {
      return {
        ok: false,
        code: "create",
        reason: `Cannot create directory: ${argument}.`,
        nextStep: "Choose an unused name in an existing writable directory.",
      };
    }

    const files: { file: string; fd: number }[] = [];
    function closeFiles() {
      let success = true;
      for (const { fd } of files) {
        try {
          closeSync(fd);
        } catch {
          success = false;
        }
      }
      files.length = 0;
      return success;
    }
    const partial = {
      ok: false,
      code: "create",
      reason: `Cannot write the starter in ${argument}.`,
      nextStep: "Check the partial directory before retrying.",
    } as const;
    const sameFile = (a: { dev: bigint; ino: bigint }, b: { dev: bigint; ino: bigint }) =>
      a.dev === b.dev && a.ino === b.ino;
    let created: BigIntStats | undefined;
    try {
      created = lstatSync(argument, { bigint: true });
      if (!created.isDirectory()) throw new Error("Directory changed");
      const directory = realpathSync.native(argument);
      if (!sameFile(created, lstatSync(directory, { bigint: true })))
        throw new Error("Resolved directory changed");
      function write(name: string, contents: string) {
        const file = join(directory, name);
        const fd = openSync(file, "wx");
        // Keep descriptors open until rollback is no longer possible, so inodes cannot be reused.
        files.push({ file, fd });
        writeFileSync(fd, contents);
      }

      const manifest = JSON.parse(readFileSync(join(template, "package.json"), "utf8"));
      const { version } = JSON.parse(readFileSync(join(sdk, "package.json"), "utf8"));
      manifest.dependencies = { simwren: sdkDependency(realpathSync.native(sdk), version) };
      write("package.json", JSON.stringify(manifest, null, 2) + "\n");
      write(".gitignore", "node_modules/\ndist/\nmatch.json\n/first.[pP][nN][gG]\n/.screenshots/\n");
      for (const name of ["tsconfig.json", "game.ts", "simwren.ts", "client.ts", "index.html", "README.md"]) {
        const browserFile = name === "client.ts" || name === "index.html";
        const source = layout === "responsive" && browserFile ? join(template, "responsive") : template;
        write(name, readFileSync(join(source, name), "utf8"));
      }
      write("SIMWREN-NOTICE", readFileSync(join(sdk, "LICENSE"), "utf8"));
      if (!closeFiles()) return partial;
      return { ok: true, directory, nextStep: "Run npm install in the new directory, then npm run build." };
    } catch {
      // Do not recursively delete files that another process may have added.
      try {
        if (!created?.isDirectory() || !sameFile(created, lstatSync(argument, { bigint: true })))
          throw new Error("Directory changed");
        for (const { file, fd } of files) {
          if (!sameFile(fstatSync(fd, { bigint: true }), lstatSync(file, { bigint: true })))
            throw new Error("File changed");
        }
        for (const { file } of files) unlinkSync(file);
        rmdirSync(argument);
      } catch {
        return partial;
      }
      return {
        ...partial,
        nextStep: "Check the SDK installation and available disk space.",
      };
    } finally {
      closeFiles();
    }
  },
};
