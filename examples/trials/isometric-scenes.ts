import { build } from "esbuild";
import { chromium } from "playwright-core";
import { initial } from "../burrowbound/game.ts";
import { game } from "../seed-dash/game.ts";
import type * as Helpers from "../../src/client/ui.ts";

declare const iso: typeof Helpers;
const bundle = await build({
  entryPoints: ["src/client/ui.ts"],
  bundle: true,
  write: false,
  globalName: "iso",
});

const browser = await chromium.launch({ args: ["--no-sandbox"] });
try {
  for (const [width, height, density] of [
    [960, 540, 1],
    [390, 720, 2],
  ] as const) {
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: density });
    const scenes = [
      { label: "Burrowbound", actors: initial(291).players, grass: "#377672", accent: "#91ede0" },
      { label: "Seed Dash", actors: game.initial().birds, grass: "#698345", accent: "#f6dc80" },
    ];
    await page.setContent(
      '<body style="margin:0;background:#102029"><canvas style="display:block"></canvas>',
    );
    if (process.argv.includes("--before"))
      await page.evaluate(() => {
        location.hash = "before";
      });
    await page.addScriptTag({ content: bundle.outputFiles[0]?.text ?? "" });
    await page.evaluate(
      ({ scenes, width, height, density }) => {
        const canvas = document.querySelector("canvas");
        if (!canvas) throw Error("Missing canvas");
        canvas.width = width * density;
        canvas.height = height * density;
        canvas.style.width = `${width}px`;
        canvas.style.height = `${height}px`;
        const context = canvas.getContext("2d");
        if (!context) throw Error("Missing context");
        const ctx = context;
        ctx.scale(density, density);
        const portrait = width < height;
        const w = portrait ? width : width / 2,
          h = portrait ? height / 2 : height;
        for (const [i, scene] of scenes.entries()) {
          ctx.save();
          ctx.translate(portrait ? 0 : w * i, portrait ? h * i : 0);
          ctx.fillStyle = "#182f38";
          ctx.beginPath();
          ctx.roundRect(10, 10, w - 20, h - 20, 20);
          ctx.fill();
          ctx.textAlign = "center";
          ctx.fillStyle = scene.accent;
          ctx.font = "bold 20px sans-serif";
          ctx.fillText(scene.label, w / 2, 48);
          const u = (w - 72) / 14;
          const camera = iso.isometric({ x: w / 2, y: h * 0.57 - 3 * u }, u);
          const project = (x: number, y: number) => camera.project({ x, y });
          // Exercise both sides of a diamond edge with browser event coordinates.
          const rect = canvas.getBoundingClientRect();
          const left = rect.left + (portrait ? 0 : w * i);
          const top = rect.top + (portrait ? h * i : 0);
          for (const x of [2.4, 2.6]) {
            const point = project(x, 3);
            const coords = { clientX: left + point.x, clientY: top + point.y };
            const pointer = new PointerEvent("pointerdown", coords);
            const touch = new TouchEvent("touchstart", {
              touches: [new Touch({ ...coords, identifier: 1, target: canvas })],
            });
            for (const event of [pointer, touch.touches.item(0)]) {
              if (!event) throw Error("Missing touch");
              const tile = camera.tile({ x: event.clientX - left, y: event.clientY - top });
              if (tile.x !== Math.round(x) || tile.y !== 3) throw Error("Incorrect tile selection");
            }
          }
          function polygon(color: string, ...points: number[][]) {
            ctx.beginPath();
            for (const [x = 0, y = 0] of points) ctx.lineTo(x, y);
            ctx.closePath();
            ctx.fillStyle = color;
            ctx.fill();
          }
          for (let a = 0; a < 7; a++)
            for (let b = 0; b < 7; b++) {
              const { x, y } = project(a, b);
              polygon(scene.grass, [x - u, y], [x, y - u / 2], [x + u, y], [x, y + u / 2]);
              ctx.strokeStyle = "#192e3266";
              ctx.stroke();
            }
          function actor(a: number, b: number, color: string) {
            const { x, y } = project(a, b);
            ctx.fillStyle = color;
            ctx.beginPath();
            ctx.arc(x, y - u * 0.5, u * 0.49, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = "#122430";
            ctx.beginPath();
            ctx.arc(x + u * 0.16, y - u * 0.58, u * 0.09, 0, Math.PI * 2);
            ctx.fill();
            polygon(
              "#ffbd54",
              [x + u * 0.38, y - u * 0.53],
              [x + u * 0.74, y - u * 0.39],
              [x + u * 0.38, y - u * 0.3],
            );
          }
          function prop(a: number, b: number) {
            const { x, y } = project(a, b);
            const t = y - 2 * u;
            polygon("#395061", [x - u, y], [x, y + u / 2], [x, t + u / 2], [x - u, t]);
            polygon("#263e50", [x + u, y], [x, y + u / 2], [x, t + u / 2], [x + u, t]);
            polygon(scene.accent, [x - u, t], [x, t - u / 2], [x + u, t], [x, t + u / 2]);
          }
          const actors = scene.actors.map((p, j) => ({
            x: i ? 1.8 + (p.x - 1) * 0.24 : p.y - 2,
            y: i ? p.y - 2 + j * 2 : p.x + j * 2,
            color: j ? "#ffc474" : "#fd826c",
          }));
          const props = i
            ? [{ x: 3, y: 3 }]
            : [
                { x: 3, y: 3 },
                { x: 4, y: 3 },
              ];
          const items = [...props, ...actors].map((p, id) => ({
            ...p,
            id,
            color: "color" in p ? String(p.color) : "",
          }));
          const ordered = location.hash === "#before" ? items : camera.order(items);
          for (const item of ordered) {
            if (item.color) actor(item.x, item.y, String(item.color));
            else prop(item.x, item.y);
          }
          for (const item of ordered) {
            if (
              !item.color ||
              !camera.hidden(ordered, item, (other, point) => {
                const foot = camera.project(other);
                return (
                  !other.color &&
                  Math.abs(point.x - foot.x) < u &&
                  point.y > foot.y - 2 * u &&
                  point.y < foot.y
                );
              })
            )
              continue;
            const point = camera.project(item);
            ctx.strokeStyle = item.color;
            ctx.lineWidth = 3;
            ctx.setLineDash([4, 3]);
            ctx.beginPath();
            ctx.arc(point.x, point.y - u * 0.5, u * 0.49, 0, Math.PI * 2);
            ctx.stroke();
          }
          ctx.restore();
        }
      },
      { scenes, width, height, density },
    );
    await page.screenshot({
      path: `/tmp/sim291-${process.argv.includes("--before") ? "before" : "after"}-${width}.png`,
    });
    await page.close();
  }
} finally {
  await browser.close();
}
