import type { Page } from "playwright-core";

/** Lose and restore the WebGL context of the first canvas, as a device does when it needs the memory. */
export async function restoreContext(page: Page) {
  await page.evaluate(async () => {
    const canvas = document.querySelector("canvas");
    const control = canvas?.getContext("webgl2")?.getExtension("WEBGL_lose_context");
    if (!canvas || !control) throw new Error("Missing WEBGL_lose_context");
    const event = (name: string) =>
      new Promise(resolve => canvas.addEventListener(name, resolve, { once: true }));
    const lost = event("webglcontextlost");
    control.loseContext();
    await lost;
    // The context can come back only after all handlers of the event.
    await new Promise(resolve => setTimeout(resolve));
    const restored = event("webglcontextrestored");
    control.restoreContext();
    await restored;
    // An on-demand page needs one frame for its own draw.
    for (let i = 0; i < 2; i++) await new Promise(resolve => requestAnimationFrame(resolve));
  });
}
