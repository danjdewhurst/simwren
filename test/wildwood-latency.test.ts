import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { compare } from "../examples/wildwood/latency.ts";

test("Wildwood prediction responds sooner, corrects less often and settles on the room", () => {
  const report = compare();
  const json = execFileSync(process.execPath, ["examples/wildwood/latency.ts"], { encoding: "utf8" });
  assert.deepEqual(JSON.parse(json), report);
  assert.deepEqual(
    report.profiles.map(profile => profile.name),
    ["lan", "wan", "jitter"],
  );
  for (const { name, snapshot, prediction } of report.profiles) {
    assert.equal(snapshot.responseMs.count, report.starts, name);
    assert.equal(prediction.responseMs.count, report.starts, name);
    assert.ok(prediction.responseMs.p95 < snapshot.responseMs.p95, name);
    assert.ok(prediction.responseMs.p95 <= (name === "jitter" ? 80 : 60), name);
    assert.equal(snapshot.snapshotJumpMetres.max, 0.16, name);
    assert.ok(prediction.snapshotJumpMetres.count < snapshot.snapshotJumpMetres.count, name);
    assert.ok(prediction.snapshotJumpMetres.max <= 0.24, name);
    assert.equal(snapshot.settledErrorMetres, 0, name);
    assert.equal(prediction.settledErrorMetres, 0, name);
  }
});
