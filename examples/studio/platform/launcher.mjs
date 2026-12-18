// Run the exported host only for the lifetime of this app window.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

process.chdir(fileURLToPath(new URL(".", import.meta.url)));
const profile = mkdtempSync(join(tmpdir(), "simwren-"));
try {
  const port = Number(process.env.PORT ?? 3185);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Choose a port from 1 to 65535.");
  process.env.PORT = String(port);
  await import("./examples/studio/standalone.js");
  const browser = spawn(process.env.CHROME_PATH || "google-chrome", [
    "--user-data-dir=" + profile, "--no-first-run", "--no-default-browser-check",
    "--disable-background-mode", "--app=http://127.0.0.1:" + port + "/"
  ], { stdio: "inherit" });
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => browser.kill());
  const [code] = await once(browser, "exit");
  process.exitCode = code ?? 1;
} catch (error) {
  console.error("Cannot launch game. Check Node 24+, CHROME_PATH and PORT.", error.message);
  process.exitCode = 1;
} finally {
  rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  process.exit(process.exitCode ?? 0);
}
