import { availableParallelism } from "node:os";
import { globSync } from "node:fs";
import { run } from "node:test";
import { spec } from "node:test/reporters";

// Spread long integration tests across workers. Names are scheduling hints only.
// Discover the suite on every run so new files never need a matrix edit.
const groups = [
  ["package", "guides-layout", "guides-reuse", "dev-build"],
  ["cli", "dev-host", "rooms"],
  ["create", "watch-assets", "dev-check", "study", "studio-panels"],
  ["dev-assets", "guides-starter", "watch", "deploy"],
  ["watch-build", "create-media", "guides-examples", "dev-watch", "host"],
  ["guides-projects", "package-survival", "cli-tide", "watch-save", "verify"],
  ["guides", "watch-inputs", "dev-reload", "lantern-yard"],
  ["guides-checkout", "watch-errors", "dev", "save-failures"],
  ["package-templates", "watch-import", "guides-create", "capture"],
];

export function shards() {
  const files = new Set(globSync("test/*.test.ts").sort());
  const jobs = groups.map(group =>
    group.map(name => `test/${name}.test.ts`).filter(file => files.delete(file)),
  );
  const rest = [...files];
  jobs.forEach((job, index) => {
    if (index === 1) {
      // Start the socket probes immediately so their deadlines overlap the CLI tests.
      const studies = globSync("docs/benchmark/{effort,layout,reuse}/*.test.mjs").sort();
      job.unshift(...studies.filter(file => file.endsWith("/probe.test.mjs")));
      job.push(...studies.filter(file => !file.endsWith("/probe.test.mjs")));
    }
    job.push(...rest.filter((_, i) => i % jobs.length === index));
  });
  return jobs;
}

if (process.argv[1] === import.meta.filename) {
  const files = shards()[Number(process.argv[2]) - 1];
  if (!files?.length) throw Error("Expected a valid CI shard number");
  console.log(files.join("\n"));
  // Explicit file order starts the longest tests first. The CLI sorts paths.
  run({ files, concurrency: availableParallelism() })
    .on("test:summary", ({ success }) => {
      if (!success) process.exitCode = 1;
    })
    .compose(spec)
    .pipe(process.stdout);
}
