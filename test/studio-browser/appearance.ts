import assert from "node:assert/strict";
import { restoreContext } from "../context-loss.ts";
import { type StudioFixture, exportLevel, trackParticles } from "./fixture.ts";

export async function appearance({ open }: StudioFixture) {
  const look = await open();
  const picture = () => look.locator("canvas").first().screenshot();
  const before = await picture();
  await restoreContext(look);
  assert(before.equals(await picture()), "The level did not return with the WebGL context");
  const usage = look.locator("#usageReport");
  assert(await usage.isHidden());
  await look.click("#usage");
  assert.match(await usage.innerText(), /models in this level/);
  await look.click("#usage");
  assert(await usage.isHidden());
  await look.locator("#appearance summary").click();
  await look.fill("#width", "1.4");
  const settings = { sun: "south", shadows: "low", fog: "mist", particles: "snow" };
  for (const [key, value] of Object.entries(settings)) await look.selectOption("#" + key, value);
  assert.equal(await look.inputValue("#width"), "1.4");
  await look.check("#reduced");
  assert(await look.locator("#particles").isDisabled());
  assert.deepEqual((await exportLevel(look)).level.appearance, { ...settings, reduced: true });
  await look.locator("#reduced").press("Control+z");
  assert.equal(await look.locator("#reduced").isChecked(), false);
  assert.equal(await look.inputValue("#width"), "1.4");
  await look.locator("#reduced").press("Control+Shift+z");
  assert(await look.isChecked("#reduced"));
  assert.equal(await look.inputValue("#width"), "1.4");
  await look.locator("#reduced").press("Control+z");
  await look.click("#test");
  await look.locator("#score").filter({ hasText: /./ }).waitFor();
  const draws = await look.evaluate(async () => {
    const gl = document.querySelector("canvas")?.getContext("webgl2");
    if (!gl) throw new Error("Missing WebGL");
    const clear = gl.clear;
    let count = 0;
    gl.clear = mask => {
      if (!gl.getParameter(gl.FRAMEBUFFER_BINDING) && mask & gl.COLOR_BUFFER_BIT) count++;
      clear.call(gl, mask);
    };
    const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    // Playtest resizes the canvas. Studio draws once for that, after the animation frame.
    // Observers run in the order of their creation, so this one runs after the one of Studio.
    await new Promise(resolve => new ResizeObserver(resolve).observe(gl.canvas as HTMLCanvasElement));
    try {
      await frame();
      const frames = [];
      for (let i = 0; i < 10; i++) {
        count = 0;
        await frame();
        frames.push(count);
      }
      return frames;
    } finally {
      gl.clear = clear;
    }
  });
  assert.deepEqual(draws, Array(10).fill(1));
  await look.click("#stop");
  await trackParticles(look);
  await look.click("#resetAppearance");
  assert.equal(await look.locator("body").getAttribute("data-released"), "1");
  assert.equal((await exportLevel(look)).level.appearance, undefined);
  await look.check("#calendar");
  await look.locator("#calendar").press("Control+z");
  assert(!(await look.isChecked("#calendar")));
  await look.locator("#calendar").press("Control+Shift+z");
  assert(await look.isChecked("#calendar"));
  await look.fill("#ticksPerDay", "12");
  await look.locator("#ticksPerDay").press("Tab");
  await look.check("#reduced");
  assert.equal((await exportLevel(look)).level.environment?.ticksPerDay, 12);
  await look.click("#test");
  await look
    .locator("#score")
    .filter({ hasText: /summer/ })
    .waitFor();
  await look.click("#stop");
  await look.click("#resetAppearance");
  assert.equal((await exportLevel(look)).level.environment, undefined);
  await look.close();
}
