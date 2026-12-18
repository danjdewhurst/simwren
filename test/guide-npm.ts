import { execFileSync } from "node:child_process";
export const npm = (cwd: string, ...args: string[]) => {
  const cli = process.env.npm_execpath;
  // --dry-run=false keeps pack working when an outer npm command sets npm_config_dry_run.
  const flags = [
    "--offline",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
    "--no-update-notifier",
    "--dry-run=false",
  ];
  return execFileSync(cli ? process.execPath : "npm", [...(cli ? [cli] : []), ...flags, ...args], {
    encoding: "utf8",
    timeout: 30000,
    cwd,
  });
};
