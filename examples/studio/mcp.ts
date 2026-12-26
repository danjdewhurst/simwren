#!/usr/bin/env node
import { once } from "node:events";
import { realpathSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { session } from "./mcp-project.ts";

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function protocol(project: ReturnType<typeof session>) {
  let phase = "new";
  return (line: Buffer) => {
    let message: unknown;
    try {
      message = JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(line));
    } catch {
      return { id: null, error: { code: -32700, message: "Parse error" } };
    }
    if (
      !object(message) ||
      message.jsonrpc !== "2.0" ||
      typeof message.method !== "string" ||
      ("id" in message && typeof message.id !== "string" && !Number.isSafeInteger(message.id))
    )
      return { id: null, error: { code: -32600, message: "Invalid request" } };
    const { id, method, params = {} } = message;
    if (id === undefined) {
      if (method === "notifications/initialized" && phase === "initializing" && object(params))
        phase = "ready";
      return;
    }
    const invalid = { id, error: { code: -32602, message: "Invalid parameters" } };
    if (!object(params)) return invalid;
    if (method === "ping") return { id, result: {} };
    if (method === "initialize" && phase === "new") {
      if (
        typeof params.protocolVersion !== "string" ||
        !object(params.capabilities) ||
        !object(params.clientInfo) ||
        typeof params.clientInfo.name !== "string" ||
        typeof params.clientInfo.version !== "string"
      )
        return invalid;
      phase = "initializing";
      const versions = ["2024-11-05", "2025-06-18", "2025-11-25"];
      return {
        id,
        result: {
          protocolVersion: versions.includes(params.protocolVersion) ? params.protocolVersion : "2025-11-25",
          capabilities: { tools: {} },
          serverInfo: { name: "simwren-studio", version: "1.0.0" },
        },
      };
    }
    if (phase !== "ready") return { id, error: { code: -32600, message: "Complete initialization first" } };
    if (method === "tools/list") return { id, result: { tools: project.tools } };
    if (method !== "tools/call") return { id, error: { code: -32601, message: "Method not found" } };
    const { name, arguments: args = {} } = params;
    if (
      typeof name !== "string" ||
      !object(args) ||
      Object.keys(params).some(key => !["name", "arguments", "_meta"].includes(key))
    )
      return invalid;
    if (!project.tools.some(tool => tool.name === name))
      return { id, error: { code: -32602, message: "Unknown tool" } };
    try {
      const result = project.call(name, args);
      return {
        id,
        result: { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result },
      };
    } catch (error) {
      const text =
        error instanceof Error && !("code" in error) && !(error instanceof SyntaxError)
          ? error.message
          : "Cannot access project. Check the file and write lock.";
      return { id, result: { isError: true, content: [{ type: "text", text }] } };
    }
  };
}

async function main() {
  const [path, flag, ...rest] = process.argv.slice(2);
  if (!path?.endsWith(".json") || (flag !== undefined && flag !== "--write") || rest.length)
    throw new Error("Usage: simwren-studio-mcp project.json [--write]");
  if (path.split("/").includes("..")) throw new Error("Use a project path without parent components.");
  const target = resolve(path);
  if (realpathSync(target) !== target) throw new Error("Use the real project path without symbolic links.");
  process.chdir(dirname(target));
  if (process.cwd() !== dirname(target)) throw new Error("Project directory changed.");
  const respond = protocol(session(basename(target), flag === "--write"));
  async function send(response: ReturnType<typeof respond>) {
    if (response && !process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...response }) + "\n"))
      await once(process.stdout, "drain");
  }
  const line = Buffer.alloc(65536);
  let size = 0;
  let skip = false;
  for await (const chunk of process.stdin) {
    for (const byte of chunk) {
      if (byte === 10) {
        if (!skip) await send(respond(line.subarray(0, size)));
        size = 0;
        skip = false;
      } else if (size < line.length) line[size++] = byte;
      else if (!skip) {
        // Keep the session, because it holds the open preview and the undo record.
        skip = true;
        const message = "Request exceeds 64 KiB. Send less in one request, for example fewer fields.";
        await send({ id: null, error: { code: -32600, message } });
      }
    }
  }
}

main().catch(error => {
  console.error(
    error instanceof Error && !("code" in error) && !(error instanceof SyntaxError)
      ? error.message
      : "Cannot open Studio project. Check the path and JSON.",
  );
  process.exitCode = 1;
});
