import { availableParallelism, tmpdir } from "node:os";
import { globSync, mkdtempSync, rmSync } from "node:fs";
import { basename, join, relative, resolve, sep } from "node:path";
import { run } from "node:test";
import { spec } from "node:test/reporters";

/** The number of CI jobs for each Node version. Keep it equal to the matrix in the workflow. */
const count = 8;

// Seconds on a CI runner, from the list at the end of each log. They only balance the jobs.
// A file without a value counts as one second, so new files need no edit here.
export const seconds: Record<string, number> = {
  "remote-stage": 13,
  "lantern-yard-duels": 9,
  "lantern-yard-bots": 7,
  "dev-check": 8,
  package: 8,
  releases: 8,
  rooms: 7,
  stage: 7,
  "watch-build": 7,
  "guides-checkout": 8,
  "package-export": 4,
  "castle-crash": 5,
  "castle-crash-shots": 7,
  create: 5,
  dev: 5,
  "dev-keep": 5,
  "dev-watch": 5,
  "foggy-pane": 5,
  guides: 6,
  "lantern-leap-bots": 7,
  "paint-quay": 5,
  "save-failures": 5,
  "dev-host": 4,
  "foggy-pane-fuzz": 4,
  "watch-inputs": 4,
  cli: 3,
  "client-modules": 3,
  deploy: 3,
  "dev-bots": 3,
  "dev-lag": 3,
  "dev-reload": 3,
  harbour: 3,
  persistent: 3,
  sqlite: 3,
  target: 3,
  "dev-build": 2,
  "dev-keep-rules": 2,
  handoff: 2,
  host: 2,
  "lantern-leap": 2,
  "lantern-yard": 2,
  "package-templates": 2,
  recovery: 2,
  "sqlite-rooms": 2,
  "studio-export": 2,
  "studio-shared": 2,
  sweep: 2,
  verify: 2,
};
const cost = (file: string) => seconds[basename(file, ".test.ts")] ?? 1;

/** Every test file, with the longest first. */
function suite() {
  const files = globSync(["test/*.test.ts", "docs/benchmark/{effort,layout,reuse}/*.test.mjs"]);
  return files.sort().sort((a, b) => cost(b) - cost(a));
}

/** Give each file to the job with the least work. */
export function shards() {
  const jobs = Array.from({ length: count }, () => ({ work: 0, files: [] as string[] }));
  for (const file of suite()) {
    const least = jobs.reduce((a, b) => (b.work < a.work ? b : a));
    // The guide tests need the screenshots, which CI fetches only for the last job.
    const job = (file.startsWith("test/guides") && jobs.at(-1)) || least;
    job.work += cost(file);
    job.files.push(file);
  }
  return jobs.map(({ files }) => files);
}

function usage(reason: string): never {
  console.error(reason);
  console.error(`Usage: node test/ci-shard.ts [1-${count} | --list [substring] | --match substring]`);
  process.exit(2);
}

function select(args: string[]) {
  const [mode, filter] = args;
  if (mode === undefined) return suite();
  if (mode === "--list" || mode === "--match") {
    if (args.length > 2 || (mode === "--match" && !filter)) usage("Expected one path substring.");
    const matches = shards()
      .flatMap((files, index) => files.map(path => ({ file: path.split(sep).join("/"), shard: index + 1 })))
      .filter(({ file }) => file.includes(filter ?? ""));
    if (mode === "--list") {
      console.log(JSON.stringify(matches));
      return;
    }
    if (!matches.length) usage(`No test paths contain ${JSON.stringify(filter)}.`);
    return matches.map(({ file }) => file).sort((a, b) => cost(b) - cost(a));
  }
  if (args.length !== 1) usage("Unexpected arguments.");
  const files = shards()[Number(mode) - 1];
  if (!files?.length) throw Error("Expected a valid CI shard number");
  return files;
}

function runTests(files: string[]) {
  const limit = process.env.SIMWREN_TEST_CONCURRENCY;
  const concurrency = limit === undefined ? Math.ceil(availableParallelism() * 1.5) : Number(limit);
  if (!Number.isSafeInteger(concurrency) || concurrency < 1)
    usage("SIMWREN_TEST_CONCURRENCY must be a positive integer.");
  console.log(files.join("\n"));
  // The suite runs the native compiler many times at once. More threads for each run only cost CPU time.
  process.env.GOMAXPROCS ??= "2";
  // Avoid frequent collections in short compiler runs, but let Go collect under memory pressure.
  process.env.GOGC ??= "off";
  process.env.GOMEMLIMIT ??= "1GiB";
  // Tests start many Node processes. Let them share compiled code for this run only, because each
  // run adds files under new temporary paths.
  if (!process.env.NODE_COMPILE_CACHE) {
    const cache = mkdtempSync(join(tmpdir(), "simwren-compile-"));
    process.env.NODE_COMPILE_CACHE = cache;
    process.on("exit", () => rmSync(cache, { recursive: true, force: true }));
  }
  const selected = new Set(files.map(file => resolve(file)));
  const failed = new Set<string>();
  function recordFailure(file: string) {
    if (selected.has(resolve(file))) failed.add(relative(".", file).split(sep).join("/"));
  }
  const times: [seconds: number, file: string][] = [];
  process.on("exit", () => {
    console.log("Longest files, to balance the shards:");
    for (const [seconds, file] of times.sort(([a], [b]) => b - a).slice(0, 10))
      console.log(`${seconds.toFixed(1).padStart(6)} s ${file}`);
    if (failed.size) {
      const paths = [...failed].sort();
      if (paths.every(path => /^[\w./-]+$/.test(path))) {
        const cap = limit === undefined ? "" : " --test-concurrency=" + concurrency;
        console.log("Rerun: node --test" + cap, ...paths);
      } else console.log("Failed test files:", JSON.stringify(paths));
    }
  });
  // Explicit file order starts the longest tests first. The CLI sorts paths.
  // Many files spend part of their time in waits for a process or a timer, so run more files than cores.
  run({ files, concurrency })
    // A file that fails during import can have no per-file summary.
    .on("test:fail", ({ file, todo }) => {
      if (file && !todo) recordFailure(file);
    })
    .on("test:summary", ({ success, file, duration_ms }) => {
      if (!success) {
        process.exitCode = 1;
        if (file) recordFailure(file);
      }
      if (file) times.push([duration_ms / 1000, relative(".", file)]);
    })
    .compose(spec)
    .pipe(process.stdout);
}

if (process.argv[1] === import.meta.filename) {
  const files = select(process.argv.slice(2));
  if (files) runTests(files);
}
