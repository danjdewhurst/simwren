import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { sample } from "../examples/studio/sample.ts";
import type { Snippet } from "./guides.ts";

export const counter = `import type {Game} from "simwren";
export const game: Game<number, number> = {
 slots: 2, tickMs: 100, initial: () => 0,
 accepts: (input): input is number => input === 1,
 step: (state, inputs) => state + (inputs[0] ?? 0) + (inputs[1] ?? 0),
};`;

/** Compile the examples in one program, then import each from its own directory in one process. */
export function checkSdk(directory: string, snippets: Snippet[]) {
  const files: string[] = [];
  const runs: string[] = [];
  for (const [i, block] of snippets.entries()) {
    if (block.language !== "ts") continue;
    const { kind, source } = block;
    const cwd = join(directory, source);
    mkdirSync(cwd, { recursive: true });
    let code = block.code;
    switch (kind) {
      case "fragment":
        // Check public declarations even when a browser or the surrounding game owns the other names.
        code = [...code.matchAll(/^\s*import\s+(?:[^;]+?from\s+)?["'][^."'][^"']*["'];?/gm)]
          .map(m => m[0])
          .join("\n");
        if (!code) continue;
        break;
      case "balance": {
        const replay = snippets[i + 1];
        assert(replay?.kind === "replay", source);
        code += "\n" + replay.code;
        writeFileSync(
          join(cwd, "match.ts"),
          readFileSync("examples/balance/race.ts", "utf8").replace("../../src/balance.ts", "simwren/balance"),
        );
        break;
      }
      case "replay":
        assert.equal(snippets[i - 1]?.kind, "balance", source);
        continue;
      case "host":
        mkdirSync(join(cwd, "dist"));
        writeFileSync(join(cwd, "index.html"), "<html></html>");
        writeFileSync(join(cwd, "dist/client.js"), "");
        writeFileSync(join(cwd, "game.ts"), counter);
        code = code.replace("server.listen(3177,", "server.listen(0,");
        code += `\nawait new Promise<void>(resolve => server.once("listening", resolve));
    const address = server.address();
    if (!address || typeof address === "string" || !address.port) throw Error("No port");
    server.close();`;
        break;
      case "project":
        writeFileSync(join(cwd, "game.ts"), counter);
        break;
      case "sdk":
        writeFileSync(join(cwd, "level.json"), JSON.stringify(sample));
        if (code.includes("function expedition")) code += `\nexpedition(${JSON.stringify(sample.assets)});`;
        if (code.includes("function enableCount")) code += "\nenableCount();";
        if (code.includes("export const game:")) code += "\ngame.step(game.initial(), [{push: 1}]);";
        break;
      default:
        assert.fail(source);
    }
    const file = join(cwd, "example.ts");
    writeFileSync(file, code);
    files.push(file);
    if (kind !== "fragment") runs.push(cwd);
  }
  // This program must fail for exactly one import, so an example cannot pass unchecked.
  const broken = join(directory, "broken.ts");
  writeFileSync(broken, 'import { missingGame } from "simwren";');
  const result = spawnSync(
    process.execPath,
    [
      resolve("node_modules/typescript/bin/tsc"),
      "--ignoreConfig",
      "--noEmit",
      "--allowImportingTsExtensions",
      "--module",
      "NodeNext",
      "--target",
      "ES2023",
      "--strict",
      "--erasableSyntaxOnly",
      "--types",
      "node",
      "--verbatimModuleSyntax",
      // The package test checks the library declarations.
      "--skipLibCheck",
      "--pretty",
      "false",
      ...files,
      broken,
    ],
    { cwd: directory, timeout: 30000, encoding: "utf8" },
  );
  if (result.error) throw result.error;
  const report = result.stdout + result.stderr;
  assert.notEqual(result.status, 0);
  assert.match(report, /^broken\.ts\(.*missingGame.*\n$/, report);
  const main = join(directory, "examples.mjs");
  writeFileSync(
    main,
    `import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
for (const cwd of ${JSON.stringify(runs)}) {
  process.chdir(cwd);
  await import(pathToFileURL(resolve("example.ts")).href);
}`,
  );
  execFileSync(process.execPath, [main], { timeout: 30000, stdio: "pipe" });
}
