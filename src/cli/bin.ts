#!/usr/bin/env node
import console, { Console } from "node:console";
import { syncBuiltinESMExports } from "node:module";
import { deployCommand, hostCommand } from "../../deploy/cli.ts";
import { runCli } from "./cli.ts";
import { createCommand } from "./create.ts";
import { projectCommands } from "./project.ts";
import { screenshot } from "./screenshot.ts";
import { publishingCommand, targetCommand } from "./target.ts";
import { verifyCommand } from "./verify.ts";

// Leave stdout to the CLI even if a trusted project logs during import.
Object.assign(console, new Console(process.stderr));
syncBuiltinESMExports();
await runCli(
  process.argv.slice(2),
  [
    createCommand,
    ...projectCommands(),
    screenshot,
    targetCommand,
    publishingCommand("publish"),
    publishingCommand("status"),
    publishingCommand("logs"),
    publishingCommand("releases"),
    publishingCommand("rollback"),
    publishingCommand("unpublish"),
    deployCommand("project"),
    hostCommand,
    verifyCommand,
  ],
  "simwren",
);
