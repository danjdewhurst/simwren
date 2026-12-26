import { availableParallelism, tmpdir } from "node:os";
import { globSync, mkdtempSync, rmSync } from "node:fs";
import { join, relative } from "node:path";
import { run } from "node:test";
import { spec } from "node:test/reporters";

// Spread long integration tests across workers. Names are scheduling hints only.
// Discover the suite on every run so new files never need a matrix edit.
// The guide tests need the screenshots, which CI fetches only for shard 1.
export const groups = [
  ["guides", "guides-checkout", "rooms", "castle-crash", "create"],
  ["watch-build", "dev", "stage", "handoff", "dev-build"],
  ["dev-host", "client-modules", "dev-reload"],
  ["package", "dev-check", "dev-bots", "cli", "package-templates"],
  ["package-export", "paint-quay", "lantern-yard"],
];

export function shards() {
  const files = new Set(globSync("test/*.test.ts").sort());
  const jobs = groups.map(group =>
    group.map(name => `test/${name}.test.ts`).filter(file => files.delete(file)),
  );
  const rest = [...files];
  jobs.forEach((job, index) => {
    if (index === 1) job.push(...globSync("docs/benchmark/{effort,layout,reuse}/*.test.mjs").sort());
    job.push(...rest.filter((_, i) => i % jobs.length === index));
  });
  return jobs;
}

// Without a number, run every shard's files in one go.
if (process.argv[1] === import.meta.filename) {
  const [, , index] = process.argv;
  const files = index === undefined ? shards().flat() : shards()[Number(index) - 1];
  if (!files?.length) throw Error("Expected a valid CI shard number");
  console.log(files.join("\n"));
  // The suite runs the native compiler many times at once. More threads for each run only cost CPU time.
  process.env.GOMAXPROCS ??= "2";
  // Tests start many Node processes. Let them share compiled code for this run only, because each
  // run adds files under new temporary paths.
  if (!process.env.NODE_COMPILE_CACHE) {
    const cache = mkdtempSync(join(tmpdir(), "simwren-compile-"));
    process.env.NODE_COMPILE_CACHE = cache;
    process.on("exit", () => rmSync(cache, { recursive: true, force: true }));
  }
  const times: [seconds: number, file: string][] = [];
  process.on("exit", () => {
    console.log("Longest files, to balance the shards:");
    for (const [seconds, file] of times.sort(([a], [b]) => b - a).slice(0, 10))
      console.log(`${seconds.toFixed(1).padStart(6)} s ${file}`);
  });
  // Explicit file order starts the longest tests first. The CLI sorts paths.
  run({ files, concurrency: availableParallelism() })
    .on("test:summary", ({ success, file, duration_ms }) => {
      if (!success) process.exitCode = 1;
      if (file) times.push([duration_ms / 1000, relative(".", file)]);
    })
    .compose(spec)
    .pipe(process.stdout);
}
