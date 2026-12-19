import { inspectLayout, runLayout, seeds } from "../layout-corpus.ts";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { type StudioFixture, exportLevel } from "./fixture.ts";

export async function layouts({ open }: StudioFixture) {
  const editor = await open();
  async function savedProject() {
    const pending = editor.waitForEvent("download");
    await editor.click("#saveProject");
    return JSON.parse(await readFile(await (await pending).path(), "utf8"));
  }
  const original = await savedProject();
  await editor.click("#layouts");
  await editor.fill("#budget", "6");
  await editor.click("#generate");
  assert.match(await editor.innerText("#layoutError"), /Seed 42.*encounter/);
  await editor.fill("#budget", "2");
  for (const seed of seeds) {
    if (!(await editor.isVisible("#generate"))) await editor.click("#layouts");
    await editor.fill("#layoutSeed", String(seed));
    await editor.click("#generate");
    const notice = await editor.innerText("#notice");
    const chromeMs = Number(/([0-9.]+) ms/.exec(notice)?.[1]);
    assert(Number.isFinite(chromeMs), notice);
    const { level } = await exportLevel(editor);
    const { result, ms } = runLayout(seed);
    const { hash, commands } = inspectLayout(result.level);
    assert.equal(inspectLayout(level).hash, hash);
    const won = await editor.evaluate(
      async ({ level, commands }) => {
        const path = "/game.js";
        const { createGame } = (await import(path)) as typeof import("../../examples/studio/game.ts");
        const game = createGame(level, true);
        let state = game.initial();
        for (const move of commands) state = game.step(state, [move, null]);
        return state.won;
      },
      { level, commands },
    );
    assert(won);
    console.log({ seed, hash, won, chromeMs, nodeMs: ms, ticks: commands.length });
  }
  await editor.click("#test");
  await editor.click("#stop");
  const generated = await savedProject();
  assert.equal(generated.levels.length, 1 + seeds.length);
  assert.equal(generated.start, original.start);
  assert.deepEqual(generated.levels[0], original.levels[0]);
  await editor.fill("#name", "Old fort");
  await editor.locator("#name").blur();
  assert.equal((await exportLevel(editor)).level.layoutSeed, seeds.at(-1));
  await editor.click("#layouts");
  await editor.fill("#layoutSeed", "1");
  await editor.click("#cancelLayout");
  await editor.click("#layouts");
  assert.equal(await editor.inputValue("#layoutSeed"), String(seeds.at(-1)));
  await editor.click("#cancelLayout");
  await editor.click("#undo");
  await editor.click("#undo");
  assert.equal(await editor.inputValue("#name"), "Expedition · " + seeds.at(-2));
  const undone = await savedProject();
  assert.deepEqual(undone.levels, generated.levels.slice(0, -1));
  assert.equal(undone.start, original.start);
  for (let i = undone.levels.length; i < 16; i++) await editor.click("#copyLevel");
  await editor.click("#layouts");
  assert.equal(await editor.inputValue("#layoutSeed"), String(seeds.at(-2)));
  assert(await editor.isDisabled("#generate"));
  assert.match(await editor.innerText("#layoutError"), /Project full/);
  await editor.close();
}
