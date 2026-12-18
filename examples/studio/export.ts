import { writeFileSync } from "node:fs";
import { parseProject } from "../../src/project3d.ts";
import { readExport } from "./read.ts";
import { archive } from "./archive.ts";
import { runtime } from "./runtime.ts";

try {
  const [source, target, ...extra] = process.argv.slice(2);
  if (!source || !target || extra.length)
    throw new Error("Use npm run export:studio -- project.json game.tar");
  const project = parseProject(readExport(source));
  const game = archive(runtime(), project);
  writeFileSync(target, new Uint8Array(await game.arrayBuffer()), { flag: "wx" });
  console.log("Extract", target, "into an empty directory and run node start.mjs.");
} catch (error) {
  console.error(
    "Cannot export game.",
    error instanceof Error ? error.message : "Check the project.",
    "Check all model references and choose a new output path.",
  );
  process.exitCode = 1;
}
