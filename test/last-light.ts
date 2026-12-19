import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import type { Project } from "../src/project.ts";

export function installStarter(cwd: string, layout: "minimal" | "responsive") {
  const flags = { encoding: "utf8", timeout: 45000 } as const;
  const args = layout === "responsive" ? ["--layout", "responsive"] : [];
  execFileSync(process.execPath, ["dist/src/cli/bin.js", "create", cwd, ...args, "--json"], flags);
  const npm = process.env.npm_execpath;
  execFileSync(
    npm ? process.execPath : "npm",
    [
      ...(npm ? [npm] : []),
      "install",
      "--offline",
      "--no-save",
      "--no-audit",
      "--no-fund",
      "--ignore-scripts",
      ...["typescript", "@types/node", "playwright-core"].map(pkg => resolve("node_modules", pkg)),
    ],
    { ...flags, cwd },
  );
}

export async function starterHost(cwd: string) {
  const { default: project }: { default: Project } = await import(
    pathToFileURL(join(cwd, "simwren.ts")).href
  );
  const files = {
    "/": ["text/html", join(cwd, "index.html")],
    "/client.js": ["text/javascript", join(cwd, "dist/client.js")],
    "/simwren-ui.js": ["text/javascript", fileURLToPath(import.meta.resolve("simwren/ui"))],
  } satisfies Parameters<Project["createHost"]>[0];
  const host = project.createHost({
    ...files,
    "/simwren-client.js": ["text/javascript", fileURLToPath(import.meta.resolve("simwren/client"))],
  });
  return { project, files, host };
}
