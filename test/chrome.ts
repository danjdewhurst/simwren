import { isAbsolute, resolve } from "node:path";
import { chromium, type LaunchOptions } from "playwright-core";

/** An unset path lets Playwright select its own Chromium build. */
export function chromePath(env: NodeJS.ProcessEnv = process.env) {
  // Screenshot subprocesses run in a generated project with a different working directory.
  const path = env.CHROME_PATH || env.CHROME;
  if (!path) return undefined;
  if (process.platform === "win32") return resolve(path);
  // Let the OS follow symlinks before interpreting any subsequent "..".
  return isAbsolute(path) ? path : `${process.cwd()}/${path}`;
}

export async function launchChrome(options: Omit<LaunchOptions, "executablePath"> = {}) {
  const executablePath = chromePath();
  try {
    return await chromium.launch({ ...options, executablePath });
  } catch (cause) {
    const source = executablePath ? JSON.stringify(executablePath) : "Playwright's default Chromium";
    throw new Error(
      `Could not launch ${source}. Set CHROME_PATH to a working Chrome or Chromium executable.`,
      { cause },
    );
  }
}
