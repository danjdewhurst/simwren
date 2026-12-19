import { resolve } from "node:path";
import { chromium, type LaunchOptions } from "playwright-core";

/** An unset path lets Playwright select its own Chromium build. */
export function chromePath(env: NodeJS.ProcessEnv = process.env) {
  // Screenshot subprocesses run in a generated project with a different working directory.
  const path = env.CHROME_PATH || env.CHROME;
  return path ? resolve(path) : undefined;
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
