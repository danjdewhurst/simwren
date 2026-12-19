import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import { normalize, sep } from "node:path";

const requested = process.argv.slice(2);
const files = requested.length
  ? requested.map(file => normalize(file).split(sep).join("/"))
  : ["test/game.test.ts", "test/replay.test.ts", "test/hosts.test.ts"];

// Node can silently skip a missing path when another test file exists.
for (const file of files) {
  if (!/^test\/[\w.-]+\.test\.ts$/.test(file) || !statSync(file, { throwIfNoEntry: false })?.isFile()) {
    console.error(`Invalid test file: ${file}. Use a path such as test/game.test.ts.`);
    process.exit(2);
  }
}

// A rename after validation must also fail, even when other files pass.
for (const file of files) {
  const result = spawnSync(process.execPath, ["--test", file], { stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
