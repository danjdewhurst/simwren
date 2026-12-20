// npm runs this guard before `npm publish`. It must stay fast and run no tests and no nested npm, because an
// npm one-time code expires quickly and the publish credentials are in this process environment. Run
// `npm run check` and the release script before `npm publish`, as docs/release.md describes.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** Parse only the first release so a malformed heading cannot expose an older entry. */
export function latestRelease(changelog: string) {
  const heading = changelog.split(/\r?\n/).find(line => line.startsWith("## ") && line !== "## [Unreleased]");
  const match = heading?.match(/^## \[([^\]\s]+)\](?: - (\S+)|\(https:\/\/[^\s()]+\) \((\S+)\))$/);
  if (!match) return;
  return { version: match[1], date: match[2] ?? match[3] };
}

export function validReleaseDate(date: string, today: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date > today) return false;
  const parsed = new Date(date);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

/** List the reasons that the package in `root` is not ready to publish on the UTC day of `now`. */
export function publishProblems(root: string, now = new Date()) {
  const problems: string[] = [];
  const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const changelog = existsSync(join(root, "CHANGELOG.md"))
    ? readFileSync(join(root, "CHANGELOG.md"), "utf8")
    : "";
  const release = latestRelease(changelog);
  const today = now.toISOString().slice(0, 10);
  if (!release || release.version !== version) {
    problems.push(`The newest CHANGELOG.md release heading must name version ${version}.`);
  } else if (!release.date || !validReleaseDate(release.date, today)) {
    problems.push(
      `Set the date of ${version} in CHANGELOG.md to a valid YYYY-MM-DD on or before ${today} UTC.`,
    );
  }
  for (const file of ["dist/src/game.js", "dist/src/cli/bin.js"]) {
    if (!existsSync(join(root, file))) problems.push(`${file} is missing. Run npm run check first.`);
  }
  return problems;
}

// Early Node 24 releases lack import.meta.main.
const main = process.argv[1];
if (main && existsSync(main) && realpathSync(main) === realpathSync(fileURLToPath(import.meta.url))) {
  const problems = publishProblems(process.cwd());
  for (const problem of problems) process.stderr.write(`prepublishOnly: ${problem}\n`);
  if (problems.length > 0) process.exitCode = 1;
}
