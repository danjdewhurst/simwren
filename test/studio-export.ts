import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export async function withGame(
  archive: string,
  check: (url: string, cwd: string) => Promise<void>,
  profile = false,
  listenPort = 0,
) {
  const cwd = mkdtempSync(join(tmpdir(), "studio-game-"));
  try {
    execFileSync("tar", ["-xf", archive], { cwd });
    const child = spawn(process.execPath, ["start.mjs"], {
      cwd,
      env: { PORT: String(listenPort), SIMWREN_PROFILE: profile ? "1" : "0" },
      stdio: ["ignore", "pipe", "inherit"],
    });
    const exit = once(child, "exit");
    try {
      const [line] = await once(child.stdout, "data", { signal: AbortSignal.timeout(10000) });
      const port = /ready on port (\d+)/.exec(String(line))?.[1];
      assert(port);
      await check("http://127.0.0.1:" + port, cwd);
    } finally {
      child.kill();
      await exit;
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}
