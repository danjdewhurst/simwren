#!/usr/bin/env node
import console, { Console } from "node:console";
import { syncBuiltinESMExports } from "node:module";
import { runCli } from "./cli.ts";
import { createCommand } from "./create.ts";
import { screenshot } from "./screenshot.ts";
import { projectCommands } from "./project.ts";

// Leave stdout to the CLI even if a trusted project logs during import.
Object.assign(console, new Console(process.stderr));
syncBuiltinESMExports();
await runCli(process.argv.slice(2), [createCommand, ...projectCommands(), screenshot], "simwren");
