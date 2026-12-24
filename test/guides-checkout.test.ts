import test from "node:test";
import { checkCommands } from "./guide-cli.ts";
import { inventory } from "./guides.ts";
import { workspace } from "./starter-fixture.ts";

test("guide commands for a checkout", t => checkCommands(workspace(t), inventory(), true));
