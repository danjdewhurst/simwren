import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { acceptsHost, requireLocalHost } from "../../src/server.ts";
import { runHost } from "../host.ts";

export function materialHost() {
  const files = new Map<string, Buffer>();
  files.set("/", readFileSync("examples/materials/index.html"));
  for (const name of ["editor", "graph", "material"])
    files.set("/" + name + ".js", readFileSync("dist/examples/materials/" + name + ".js"));
  for (const name of ["three.core.js", "three.tsl.js", "three.webgpu.js"])
    files.set("/" + name, readFileSync(new URL(name, import.meta.resolve("three"))));
  const server = createServer((req, res) => {
    if (!acceptsHost(server, req.headers.host)) return res.writeHead(403).end();
    const file = files.get(req.url ?? "");
    if (!file) return res.writeHead(404).end();
    res.setHeader("Content-Type", req.url === "/" ? "text/html; charset=utf-8" : "text/javascript");
    res.end(file);
  });
  requireLocalHost(server);
  return { server };
}
runHost(import.meta, materialHost, "Materials", 3189);
