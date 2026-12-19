import assert from "node:assert/strict";
import { mkdirSync, rmSync } from "node:fs";
import test from "node:test";
import { host } from "./watch-fixture.ts";

test("a changed, deleted or newly declared asset rebuilds and the room serves its new bytes", {
  timeout: 60000,
}, async t => {
  const list = (...files: string[]) =>
    JSON.stringify({
      version: 1,
      assets: files.map(file => ({ name: file.slice(4, -4), type: "image", file })),
    });
  const { write, file, until, watch } = await host(t, {}, ({ write, file }) => {
    mkdirSync(file("art"));
    write("art/hero.png", "first");
    write("assets.json", list("art/hero.png"));
  });
  const asset = async (name: string) => (await fetch(`http://127.0.0.1:${watch.port}/assets/${name}`)).text();
  assert.equal(await asset("hero"), "first");
  write("art/hero.png", "second");
  const changed = await until(status => status.generation === 2);
  assert.deepEqual(changed.changed, ["art/hero.png"]);
  assert.equal(await asset("hero"), "second");

  rmSync(file("art/hero.png"));
  const missing = await until(status => !status.building && !status.build.ok);
  assert.equal(missing.build.code, "assets");
  assert.match(missing.build.reason ?? "", /Missing file art\/hero\.png/);
  assert.equal(await asset("hero"), "second");
  write("art/hero.png", "third");
  await until(status => status.generation === 3);
  assert.equal(await asset("hero"), "third");

  // A file that a new list declares rebuilds from then on.
  write("art/boss.png", "boss");
  write("assets.json", list("art/hero.png", "art/boss.png"));
  await until(status => status.generation === 4 && !status.building);
  assert.equal(await asset("boss"), "boss");
  write("art/boss.png", "boss two");
  await until(status => status.generation === 5);
  assert.equal(await asset("boss"), "boss two");
});
