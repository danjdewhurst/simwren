import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import {
  type Dirent,
  type FSWatcher,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test, { type TestContext } from "node:test";
import { isBuildInput, type WatchDependencies, watchProject } from "../src/dev.ts";

test("the watcher does not search every watched directory for each path", t => {
  let compared = 0;
  const startsWith = String.prototype.startsWith;
  t.mock.method(String.prototype, "startsWith", function (this: string, ...args: [string, number?]) {
    compared++;
    return startsWith.apply(this, args);
  });
  const entry = (name: string) => ({ name, isDirectory: () => true, isSymbolicLink: () => false });
  const count = 2000;
  const watcher = watchProject(
    { changed() {}, failed: assert.fail },
    {
      recursive: false,
      isLink: () => false,
      watch: () => Object.assign(new EventEmitter(), { close() {} }) as unknown as FSWatcher,
      stat: path =>
        ({ isDirectory: () => true, dev: 1, ino: path, birthtimeMs: 1 }) as unknown as ReturnType<
          WatchDependencies["stat"]
        >,
      list: directory =>
        directory === "."
          ? [entry("many")]
          : directory === "many"
            ? Array.from({ length: count }, (_, i) => entry(`d${i}`))
            : [],
    },
  );
  t.after(() => watcher.close());
  assert.equal(watcher.directories().length, count + 2);
  assert(compared < count * 20, `${compared} comparisons`);
});

/** Watch a new project directory with the real file system. The watcher uses the working directory. */
function project(t: TestContext) {
  const previous = process.cwd();
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "simwren watch ")));
  process.chdir(cwd);
  t.after(() => {
    process.chdir(previous);
    rmSync(cwd, { recursive: true, force: true });
  });
  let seen: string[] = [];
  let wake = () => {};
  let markers = 0;
  function watch() {
    const errors: unknown[] = [];
    const watcher = watchProject({
      changed(path) {
        seen.push(path);
        wake();
      },
      failed: error => errors.push(error),
    });
    t.after(() => watcher.close());
    return { watcher, errors };
  }
  /** Run a save, then wait until the watcher reports the file. Events from earlier saves do not count. */
  async function reports(path: string, save: () => void, matches = (seen: string) => seen === path) {
    // The system reports changes in order, so this file comes after every earlier save.
    // The pause keeps a new directory from getting the inode and creation time of a removed one.
    const marker = `marker ${++markers}`;
    // macOS can lose the first events of a new watcher, so repeat the marker until it arrives.
    const again = setInterval(() => writeFileSync(marker, ""), 50);
    try {
      await arrives(marker, () => writeFileSync(marker, ""));
    } finally {
      clearInterval(again);
    }
    await new Promise(resolve => setTimeout(resolve, 20));
    return arrives(path, save, matches);
  }
  async function arrives(path: string, save: () => void, matches = (seen: string) => seen === path) {
    seen = [];
    save();
    const deadline = AbortSignal.timeout(5000);
    while (!seen.some(matches)) {
      await new Promise<void>((resolve, reject) => {
        wake = resolve;
        deadline.addEventListener("abort", () =>
          reject(new Error(`No change for ${path}. Seen: ${seen.join(", ") || "nothing"}`)),
        );
      });
    }
    return seen;
  }
  return { cwd, watch, reports };
}

test("every rename save of a nested file reports a change", async t => {
  const { watch, reports } = project(t);
  const file = join("rules", "cards", "one.ts");
  mkdirSync(join("rules", "cards"), { recursive: true });
  writeFileSync(file, "0");
  const { errors } = watch();
  for (const text of ["1", "2", "3"]) {
    await reports(file, () => {
      writeFileSync(`${file}.tmp`, text);
      renameSync(`${file}.tmp`, file);
    });
  }
  await reports(file, () => writeFileSync(file, "4"));
  assert.deepEqual(errors, []);
});

test("edits after a nested directory is replaced report a change", async t => {
  const { watch, reports } = project(t);
  const directory = join("rules", "cards");
  const deep = join(directory, "red", "one.ts");
  const replace = (text: string) => {
    rmSync(directory, { recursive: true, force: true });
    mkdirSync(join(directory, "red"), { recursive: true });
    writeFileSync(deep, text);
  };
  replace("0");
  const { errors } = watch();
  // A generator removes and writes the directory before the watcher handles any event.
  await reports(deep, () => replace("1"));
  await reports(deep, () => writeFileSync(deep, "2"));
  await reports(deep, () => replace("3"));
  await reports(deep, () => writeFileSync(deep, "4"));
  // A directory that moves into place brings its files. The old name stops.
  mkdirSync(join(".next", "red"), { recursive: true });
  writeFileSync(join(".next", "red", "one.ts"), "5");
  // macOS reports only the directory. That is enough for a rebuild if the last build read the file.
  const rebuilds = (path: string) => isBuildInput(path, new Set([resolve(deep)]));
  await reports(
    deep,
    () => {
      renameSync(directory, ".old");
      renameSync(".next", directory);
    },
    process.platform === "darwin" ? rebuilds : undefined,
  );
  await reports(deep, () => writeFileSync(deep, "6"));
  assert.deepEqual(errors, []);
});

test("a nested link reports changes in its target, and ignored directories stay quiet", {
  skip: process.platform !== "linux" && "Native recursive watchers do not follow links.",
}, async t => {
  const { cwd, watch, reports } = project(t);
  const target = `${cwd} shared`;
  mkdirSync(target);
  t.after(() => rmSync(target, { recursive: true, force: true }));
  writeFileSync(join(target, "hill.png"), "0");
  mkdirSync(join("assets", "node_modules", "x"), { recursive: true });
  mkdirSync(join("assets", ".git"));
  symlinkSync(join(target, "hill.png"), join("assets", "hill.png"));
  symlinkSync(target, join("assets", "pack"));
  // A link to a parent directory must not start an endless scan.
  symlinkSync(cwd, join("assets", "loop"));
  symlinkSync("missing", join("assets", "dangling"));
  symlinkSync("endless", join("assets", "endless"));
  const { watcher, errors } = watch();
  assert.deepEqual(
    watcher.directories(),
    [".", "assets", join("assets", "hill.png"), join("assets", "loop"), join("assets", "pack")].sort(),
  );
  for (const text of ["1", "2"]) {
    await reports(join("assets", "hill.png"), () => writeFileSync(join(target, "hill.png"), text));
    await reports(join("assets", "hill.png"), () => {
      writeFileSync(join(target, "new.png"), text);
      renameSync(join(target, "new.png"), join(target, "hill.png"));
    });
  }
  await reports(join("assets", "pack"), () => writeFileSync(join(target, "sky.png"), "0"));
  const seen = await reports(join("assets", "end.ts"), () => {
    writeFileSync(join("assets", "node_modules", "x", "x.ts"), "x");
    writeFileSync(join("assets", ".git", "x.ts"), "x");
    writeFileSync(join("assets", "end.ts"), "x");
  });
  assert.deepEqual(
    seen.filter(path => path.endsWith("x.ts")),
    [],
  );
  assert.deepEqual(errors, []);
});

class FakeWatcher extends EventEmitter {
  closed = false;
  close() {
    this.closed = true;
  }
}

test("with native recursion one watcher covers the tree and a new directory does not restart it", t => {
  const changes: string[] = [];
  const started: [string, boolean][] = [];
  let unnamed = 0;
  let listener: (event: string, name: string | null) => void = assert.fail;
  const watch = watchProject(
    { changed: path => changes.push(path), unnamed: () => unnamed++, failed: assert.fail },
    {
      recursive: true,
      watch(directory, options, listen) {
        started.push([directory, options.recursive]);
        listener = listen;
        return new FakeWatcher() as unknown as FSWatcher;
      },
      stat: () => ({ isDirectory: () => true, ino: started.length, dev: 1, birthtimeMs: 1 }),
    },
  );
  t.after(() => watch.close());
  listener("rename", "levels");
  listener("rename", join("levels", "one.ts"));
  listener("change", join("node_modules", "x", "x.ts"));
  assert.deepEqual(started, [[".", true]]);
  assert.deepEqual(changes, ["levels", join("levels", "one.ts")]);
  // The system can drop events. It then reports a change without a name.
  listener("change", null);
  assert.equal(unnamed, 1);
});

test("without native recursion each directory has a watcher that fails and recovers alone", t => {
  const code = (value: string) => Object.assign(new Error(value), { code: value });
  /** Directories by path, with an inode. Files need no entry. */
  const tree = new Map([
    [".", 1],
    ["rules", 2],
    [join("rules", "cards"), 3],
    [join("rules", "cards", "red"), 4],
    [join("rules", "dist"), 5],
  ]);
  const refused = new Map<string, string>();
  const listeners = new Map<string, (event: string, name: string | null) => void>();
  const watchers = new Map<string, FakeWatcher>();
  const changes: string[] = [];
  const errors: string[] = [];
  let recoveries = 0;
  const dependencies: WatchDependencies = {
    recursive: false,
    watch(directory, options, listener) {
      assert.equal(options.recursive, false);
      const refusal = refused.get(directory);
      if (refusal) throw code(refusal);
      const watcher = new FakeWatcher();
      listeners.set(directory, listener);
      watchers.set(directory, watcher);
      return watcher as unknown as FSWatcher;
    },
    stat(path) {
      const ino = tree.get(path);
      return ino === undefined ? undefined : { isDirectory: () => true, ino, dev: 1, birthtimeMs: ino };
    },
    isLink: () => false,
    list(directory) {
      const entry = (name: string, isDirectory: boolean) =>
        ({ name, isDirectory: () => isDirectory, isSymbolicLink: () => false }) as Dirent;
      const names = [...tree.keys()].flatMap(path => {
        const prefix = directory === "." ? "" : join(directory, "/");
        const name = path.slice(prefix.length);
        return path !== "." && path.startsWith(prefix) && name && join(name) === name && !/[\\/]/.test(name)
          ? [entry(name, true)]
          : [];
      });
      return directory === "." ? names : [...names, entry("a.ts", false), entry("a.ts.swp", false)];
    },
  };
  // The system refuses one nested watcher at start. The others work.
  const red = join("rules", "cards", "red");
  const cards = join("rules", "cards");
  refused.set(red, "ENOSPC");
  const watch = watchProject(
    {
      changed: path => changes.push(path),
      failed: error => errors.push((error as { code: string }).code),
      recovered: () => recoveries++,
    },
    dependencies,
  );
  t.after(() => watch.close());
  const take = () => changes.splice(0);
  assert.deepEqual(errors, ["ENOSPC"]);
  assert.deepEqual(watch.directories(), [".", "rules", cards]);
  // Files that the first build read are not changes.
  assert.deepEqual(take(), []);
  // The next event for the directory watches it and reports its files, because their edits were lost.
  refused.clear();
  listeners.get(cards)?.("change", "red");
  assert.deepEqual(watch.directories(), [".", "rules", cards, red]);
  assert.deepEqual(take(), [join(red, "a.ts"), red]);
  assert.equal(recoveries, 1);

  // The same directory keeps its watcher. A replaced one closes the old watchers below it too.
  const before = [cards, red].map(path => watchers.get(path));
  listeners.get("rules")?.("change", "cards");
  assert.deepEqual(
    before.map(watcher => watcher?.closed),
    [false, false],
  );
  assert.deepEqual(take(), [cards]);
  tree.set(cards, 13);
  listeners.get("rules")?.("rename", "cards");
  assert.deepEqual(
    before.map(watcher => watcher?.closed),
    [true, true],
  );
  assert.deepEqual(watch.directories(), [".", "rules", cards, red]);
  assert.deepEqual(take(), [join(red, "a.ts"), red, join(cards, "a.ts"), cards]);

  // A failure ends with the directory that had it, also when a parent directory disappears.
  watchers.get(red)?.emit("error", code("EMFILE"));
  assert.deepEqual(errors, ["ENOSPC", "EMFILE"]);
  assert.deepEqual(watch.directories(), [".", "rules", cards]);
  tree.delete(cards);
  tree.delete(red);
  listeners.get("rules")?.("rename", "cards");
  assert.deepEqual(watch.directories(), [".", "rules"]);
  assert.equal(recoveries, 2);
  // A directory that disappears before its watcher starts is not a failure.
  tree.set(cards, 23);
  refused.set(cards, "ENOENT");
  listeners.get("rules")?.("rename", "cards");
  assert.deepEqual(errors, ["ENOSPC", "EMFILE"]);
  assert.deepEqual(watch.directories(), [".", "rules"]);
});
