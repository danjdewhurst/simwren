import assert from "node:assert/strict";
import test from "node:test";
import { project } from "../examples/foggy-pane/match.ts";

// Eight views for each tick make this slow, so it has its own file.
test("altered commands and idle players keep every invariant", () => {
  const result = project.fuzz({ runs: 1, seed: 5 });
  assert(result.ok, JSON.stringify(result));
  for (const name of ["start", "line,more,n,turn,wide", "n,tool,turn", "guess,n,turn"])
    assert((result.commands?.[name]?.accepted ?? 0) > 0, name);
});
