import { isAbsolute, resolve } from "node:path";
import { chromium, type LaunchOptions, type Page } from "playwright-core";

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

/** The parts of a browser check to run: the names in `requested`, or all. A wrong name must not pass as a check. */
export function chosenParts(known: readonly string[], requested: readonly string[] = process.argv.slice(2)) {
  for (const name of requested)
    if (!known.includes(name)) throw new Error(`Unknown part: ${name}. Choose ${known.join(", ")}.`);
  return requested.length ? known.filter(name => requested.includes(name)) : known;
}

/**
 * Change the window size and pixel ratio of an open page, then wait for the new canvas bitmap.
 * Change the size each time. Emulation sends no media query event for the ratio alone, but a real zoom does.
 */
export async function changeScreen(
  page: Page,
  screen: { width: number; height: number; deviceScaleFactor: number },
  bitmap: [width: number, height: number],
) {
  const devtools = await page.context().newCDPSession(page);
  await devtools.send("Emulation.setDeviceMetricsOverride", { ...screen, mobile: false });
  await page.waitForFunction(([width, height]) => {
    const canvas = document.querySelector("canvas");
    return canvas?.width === width && canvas.height === height;
  }, bitmap);
  // Keep the session open. Chromium restores the first screen when it closes.
}
