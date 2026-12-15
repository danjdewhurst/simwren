#!/usr/bin/env node
import { Console } from "node:console";
import { runCli } from "./cli.ts";
import { projectCommands } from "./project.ts";

// Leave stdout to the CLI even if a trusted project logs during import.
globalThis.console = new Console(process.stderr);
await runCli(process.argv.slice(2), projectCommands(), "simwren");
