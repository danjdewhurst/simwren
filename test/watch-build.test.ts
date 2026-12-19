import assert from "node:assert/strict";
import test from "node:test";
import { maxStaleBuilds } from "../src/dev.ts";
import { game } from "./project-fixture.ts";
import { host, revision } from "./watch-fixture.ts";

test("a build that its own tools keep changing stops after a few attempts and says so", {
  timeout: 60000,
}, async t => {
  let writes = 0;
  const { write, until, reports, settle, loaded } = await host(t, {
    compiled() {
      // A tool rewrites a source after every compile, so each build is stale before it can run.
      if (writes < maxStaleBuilds) write("game.ts", `${game}\n// ${++writes}\n`);
    },
  });
  write("simwren.ts", revision("2"));
  const stuck = await until(status => !status.building && !status.build.ok);
  assert.equal(stuck.generation, 1);
  assert.equal(stuck.build.code, "build");
  assert.match(stuck.build.reason ?? "", new RegExp(`each of ${maxStaleBuilds} builds in a row`));
  assert.match(stuck.build.nextStep ?? "", /last successful build keeps running/);
  assert(reports.some(event => !event.ok && /in a row/.test(event.reason)));
  // The next save builds again.
  const { generation } = await settle();
  write("simwren.ts", revision("3"));
  await until(status => status.generation > generation && !status.building);
  assert.equal(loaded.at(-1), "3");
});
