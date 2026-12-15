import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Command } from "./cli.ts";

export const createCommand: Command = {
  name: "create",
  argument: "a new project directory",
  help: "create DIRECTORY [--json]\n    Write a starter in a new directory. Run npm install there to link this SDK.",
  run({ argument }) {
    // The package self-reference resolves to dist/src/game.js in both CLI entry points.
    const sdk = fileURLToPath(new URL("../../", import.meta.resolve("simwren")));
    const template = join(sdk, "templates/starter");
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

    const files: string[] = [];
    try {
      const directory = realpathSync(argument);
      function write(name: string, contents: string) {
        const file = join(directory, name);
        const fd = openSync(file, "wx");
        files.push(file);
        try {
          writeFileSync(fd, contents);
        } finally {
          closeSync(fd);
        }
      }

      const manifest = JSON.parse(readFileSync(join(template, "package.json"), "utf8"));
      manifest.dependencies = { simwren: `file:${sdk}` };
      write("package.json", JSON.stringify(manifest, null, 2) + "\n");
      write(".gitignore", "node_modules/\ndist/\nmatch.json\n");
      for (const name of ["tsconfig.json", "game.ts", "simwren.ts", "client.ts", "index.html", "README.md"]) {
        write(name, readFileSync(join(template, name), "utf8"));
      }
      return { ok: true, directory, nextStep: "Run npm install in the new directory, then npm run build." };
    } catch {
      // Do not recursively delete files that another process may have added.
      const reason = `Cannot write the starter in ${argument}.`;
      try {
        for (const file of files) unlinkSync(file);
        rmdirSync(argument);
      } catch {
        return {
          ok: false,
          code: "create",
          reason,
          nextStep: "Check the partial directory before retrying.",
        };
      }
      return {
        ok: false,
        code: "create",
        reason,
        nextStep: "Check the SDK installation and available disk space.",
      };
    }
  },
};
