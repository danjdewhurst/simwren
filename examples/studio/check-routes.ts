import { parseProject } from "../../src/project3d.ts";
import { readExport } from "./read.ts";
import { analyseProjectRoutes } from "./routes.ts";

try {
  const [file, limit, ...extra] = process.argv.slice(2);
  if (!file || extra.length) throw new Error("Use check-routes.ts level.json [ticks]");
  const project = parseProject(readExport(file));
  const reports = project.levels.map(({ id }) => ({
    id,
    ...analyseProjectRoutes({ ...project, start: id }, limit === undefined ? undefined : Number(limit)),
  }));
  console.log(JSON.stringify({ reports }));
  if (reports.some(r => r.status !== "solved" || r.routes.some(route => route.trap))) process.exitCode = 1;
} catch (error) {
  console.log(JSON.stringify({ error: error instanceof Error ? error.message : "Invalid input" }));
  process.exitCode = 2;
}
