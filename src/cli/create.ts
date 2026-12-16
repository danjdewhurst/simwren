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
 * Choose the starter's SDK dependency for the SDK copy at the real path `sdk`. A registry install gives the
 * compatible npm range. A git install gives its git spec. A NAME folder directly in a node_modules folder without
 * an npm install record, such as a global npm install or a Yarn install, counts as a registry install. Any other
 * copy, such as a checkout, a local directory or a recorded tarball install, gives a file: link to that copy. A
 * copy inside the npx cache that did not come from a registry or git fails, because npm can remove that cache.
 */
export function sdkDependency(
  sdk: string,
  version: string,
): { ok: true; dependency: string } | { ok: false; reason: string; nextStep: string } {
  const name = "simwren";
  const parts = sdk.split(sep);
  const range = typeof version === "string" && version !== "" ? `^${version}` : undefined;
  const first = parts.indexOf("node_modules");
  // npm records each installed package's source in the hidden lockfile of the top-level node_modules.
  let resolved: unknown;
  let recorded = false;
  if (first >= 1) {
    try {
      const text = readFileSync(join(parts.slice(0, first + 1).join(sep), ".package-lock.json"), "utf8");
      recorded = true;
      const lock = JSON.parse(text);
      resolved = lock?.packages?.[parts.slice(first).join("/")]?.resolved;
    } catch {
      // Another package manager, an older npm or a global install wrote this installation.
    }
  }
  if (typeof resolved === "string") {
    const url = /^https?:\/\//.test(resolved) ? URL.parse(resolved) : null;
    if (url) {
      // A registry serves NAME/-/NAME-VERSION.tgz. Any other URL is a remote tarball that npm can fetch again.
      const registry = range && url.pathname.endsWith(`/${name}/-/${name}-${version}.tgz`);
      return { ok: true, dependency: registry ? range : resolved };
    }
    if (/^git(\+[a-z]+)?:/.test(resolved)) return { ok: true, dependency: resolved };
  } else if (range) {
    // pnpm and Bun keep registry packages in NAME@VERSION folders of a hidden store and write no npm record.
    const store = Math.max(parts.lastIndexOf(".pnpm"), parts.lastIndexOf(".bun"));
    const folder = store >= 0 ? parts[store + 1] : undefined;
    if (folder === `${name}@${version}` || folder?.startsWith(`${name}@${version}_`))
      return { ok: true, dependency: range };
    // npm writes no record for a global install, and Yarn Classic writes none at all. Most such copies come from
    // the registry, and a file: link to a global copy breaks when the Node.js version or the global SDK changes.
    // npm links a global install of a local directory, so its real path is not in node_modules. npx always
    // records its copies, so an unrecorded npx copy falls through to the error below.
    if (
      !recorded &&
      store < 0 &&
      !parts.includes("_npx") &&
      parts.at(-2) === "node_modules" &&
      parts.at(-1) === name
    )
      return { ok: true, dependency: range };
  }
  if (parts.includes("_npx")) {
    return {
      ok: false,
      reason: "This SDK runs from a temporary npx copy of a local archive or directory.",
      nextStep: `Install it in a project with npm install PATH, then run ./node_modules/.bin/${name} create.`,
    };
  }
  return { ok: true, dependency: `file:${sdk}` };
}

export const createCommand: Command = {
  name: "create",
  argument: "a new project directory",
  help: "create DIRECTORY [--layout responsive] [--json]\n    Write the minimal starter or choose a responsive canvas and touch controls. Then run npm install in the new directory. An SDK from the npm registry adds its version range and a git install adds its git spec. Any other SDK copy, such as a checkout or a local archive, adds a file: link to the copy you ran.",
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
    const { version } = JSON.parse(readFileSync(join(sdk, "package.json"), "utf8"));
    const dependency = sdkDependency(realpathSync.native(sdk), version);
    if (!dependency.ok)
      return { ok: false, code: "create", reason: dependency.reason, nextStep: dependency.nextStep };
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
      manifest.dependencies = { simwren: dependency.dependency };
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
