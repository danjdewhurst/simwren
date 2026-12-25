import { canvas2d, follow } from "../../src/client/ui.ts";
import {
  type Context,
  chance,
  deepRows,
  glow,
  layer,
  lookOf,
  paintGreatLantern,
  paintGround,
  paintLantern,
  paintMushroom,
  paintRunner,
  paintSea,
  paintSky,
  paintSpark,
  paintStrip,
  paintWalker,
  runners,
  stripHeight,
  stripWidth,
  tile,
} from "./art.ts";
import { courseOf, type Player, type State } from "./game.ts";
import { walkerAt } from "./levels.ts";
import { groundTicks, size } from "./motion.ts";

/** Space at the top and bottom of the canvas that other parts of the page cover, in CSS pixels. */
export type Insets = { top: number; bottom: number };
type Particle = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  pull: number;
  size: number;
  color: string;
  born: number;
  life: number;
  light: boolean;
};
/** What the last picture showed of one runner. */
type Actor = {
  x: number;
  y: number;
  stride: number;
  facing: number;
  air: boolean;
  landed: number;
  falls: number;
  speed: number;
};

/** Columns in one picture of the ground. */
const chunk = 16;
const ease = (from: number, to: number, rate: number, dt: number) =>
  from + (to - from) * (1 - Math.exp(-rate * dt));

/**
 * Match the times at which the lanterns were lit to the shown state, and return the lanterns that are new.
 * A replay can also go back, and then a lantern goes out. A lantern of the first picture is not new.
 */
export function followLights(
  since: Map<number, number>,
  { lit, over, lanterns }: Pick<State, "lit" | "over"> & { lanterns: number },
  now: number,
  first: boolean,
) {
  const fresh: number[] = [];
  for (let i = 0; i < lanterns; i++) {
    if (!(i === lanterns - 1 ? over : lit > i)) since.delete(i);
    else if (!since.has(i)) {
      since.set(i, first ? -Infinity : now);
      if (!first) fresh.push(i);
    }
  }
  return fresh;
}

export function createScene(canvas: HTMLCanvasElement) {
  const view = canvas2d(canvas);
  const { ctx } = view;
  let unit = 2;
  let insets: Insets = { top: 0, bottom: 0 };
  let level = -1;
  let backdrop: HTMLCanvasElement[] = [];
  const ground = new Map<number, HTMLCanvasElement>();
  let camera: { x: number; y: number; lead: number } | undefined;
  let actors: (Actor | undefined)[] = [];
  let particles: Particle[] = [];
  let sparks = new Set<number>();
  /** The time when each lantern was lit and each mushroom was pressed, in seconds. */
  const lights = new Map<number, number>();
  const pressed = new Map<number, number>();
  let last = 0;
  let clock = -1;

  function forget() {
    backdrop = [];
    ground.clear();
  }
  function burst(
    count: number,
    make: (i: number) => Partial<Particle> & Pick<Particle, "x" | "y" | "color">,
    now: number,
  ) {
    for (let i = 0; i < count; i++)
      particles.push({ vx: 0, vy: 0, pull: 0, size: 1.5, life: 0.5, light: false, born: now, ...make(i) });
    if (particles.length > 260) particles = particles.slice(-260);
  }
  const ring = (i: number, count: number, speed: number) => ({
    vx: Math.cos((i / count) * Math.PI * 2) * speed,
    vy: Math.sin((i / count) * Math.PI * 2) * speed,
  });

  /** Paint the sky and the strips once for each level and size. */
  function paintBackdrop(height: number) {
    const look = lookOf(level);
    const sky = layer(canvas.width, canvas.height);
    paintSky(sky.ctx, look, canvas.width, canvas.height, height);
    backdrop = [sky.canvas];
    for (let depth = 0; depth < 3; depth++) {
      const strip = layer(stripWidth * unit, stripHeight * unit);
      strip.ctx.scale(unit, unit);
      paintStrip(strip.ctx, look, depth);
      backdrop.push(strip.canvas);
    }
  }
  function groundAt(index: number, state: State) {
    let picture = ground.get(index);
    if (!picture) {
      const course = courseOf(state);
      const made = layer((chunk + 2) * tile * unit, (course.rows.length + deepRows) * tile * unit);
      made.ctx.scale(unit, unit);
      made.ctx.translate((1 - index * chunk) * tile, 0);
      const from = Math.max(0, index * chunk);
      paintGround(made.ctx, lookOf(level), course, from, Math.min(course.width / tile, from + chunk));
      picture = made.canvas;
      ground.set(index, picture);
    }
    return picture;
  }

  /** Compare a runner with the last picture, start its effects and return the pose. */
  function act(player: Player, slot: number, now: number, dt: number, calm: boolean): Actor {
    const [x, y] = [player.x + size.width / 2, player.y + size.height];
    const air = player.ground !== groundTicks && !player.wait;
    const old = actors[slot];
    const actor: Actor = old ?? {
      x,
      y,
      stride: 0,
      facing: 1,
      air,
      landed: -9,
      falls: player.falls,
      speed: 0,
    };
    const { moss } = lookOf(level);
    if (old && !calm) {
      if (player.falls > old.falls) {
        const wet = old.y > courseOf({ level }).height - 24;
        const colors = wet ? ["#d6f4f2", "#8fd3e8"] : [runners[slot]?.body ?? "", "#fff0d8"];
        burst(
          22,
          i => ({
            x: old.x,
            y: wet ? courseOf({ level }).height - 14 : old.y - 8,
            ...ring(i, 22, 40 + chance(i, 1) * 60),
            ...(wet && { vy: -60 - chance(i, 2) * 90 }),
            pull: 220,
            size: 1.2 + chance(i, 3) * 1.8,
            life: 0.7,
            color: colors[i % 2] ?? "",
          }),
          now,
        );
      } else if (air !== old.air) {
        const jumped = air && player.vy < 0;
        if (!air) actor.landed = now;
        if (jumped || !air)
          burst(
            7,
            i => ({
              x: x + (i - 3) * 1.6,
              y,
              vx: (i - 3) * (jumped ? 7 : 13),
              vy: -6 - chance(i, 4) * 14,
              size: 1.4 + chance(i, 5),
              life: 0.35,
              color: i % 2 ? "#ffffffb0" : moss,
            }),
            now,
          );
      }
    }
    if (player.hold.x && !player.wait) actor.facing = player.hold.x;
    actor.speed = Math.min(1, Math.abs(player.vx) / 5.5);
    if (!air) actor.stride += actor.speed * dt * 17;
    if (calm) actor.stride = 0;
    return Object.assign(actor, { x, y, air, falls: player.falls });
  }

  /** Start the effects for sparks, lanterns and mushrooms that changed since the last picture. */
  function react(state: State, now: number, calm: boolean, first: boolean) {
    const course = courseOf(state);
    for (const id of state.sparks) {
      const at = course.sparks[id];
      if (sparks.has(id) || !at || calm) continue;
      burst(
        10,
        i => ({
          ...at,
          ...ring(i, 10, 34 + (i % 2) * 26),
          size: 1.5,
          life: 0.45,
          color: "#ffe27a",
          light: true,
        }),
        now,
      );
    }
    sparks = new Set(state.sparks);
    const { lit, over } = state;
    for (const i of followLights(lights, { lit, over, lanterns: course.lanterns.length }, now, first)) {
      const at = course.lanterns[i];
      if (!at || calm) continue;
      const goal = i === course.lanterns.length - 1;
      const count = goal ? 60 : 18;
      burst(
        count,
        n => ({
          x: at.x + 8,
          y: at.y - (goal ? 44 : 22),
          ...ring(n, count, (goal ? 60 : 30) + chance(n, 6) * (goal ? 130 : 40)),
          pull: goal ? 50 : 20,
          size: 1.3 + chance(n, 7) * 1.4,
          life: goal ? 1.5 : 0.8,
          color: ["#ffd98a", "#ff9d5c", "#fff3c8"][n % 3] ?? "",
          light: true,
        }),
        now,
      );
    }
    for (const [i, { x, y, width }] of course.mushrooms.entries())
      for (const { x: left, y: top, vy } of state.players)
        if (vy < -14 && Math.abs(top + size.height - y) < 26 && left + size.width > x && left < x + width)
          pressed.set(i, now);
  }

  function drawParticles(now: number, dt: number) {
    particles = particles.filter(({ born, life }) => now - born < life);
    for (const part of particles) {
      part.vy += part.pull * dt;
      part.x += part.vx * dt;
      part.y += part.vy * dt;
      const left = 1 - (now - part.born) / part.life;
      ctx.globalAlpha = Math.min(1, left * 1.6);
      ctx.fillStyle = part.color;
      ctx.beginPath();
      ctx.arc(part.x, part.y, part.size * (0.4 + left * 0.6), 0, Math.PI * 2);
      ctx.fill();
      if (part.light) glow(ctx, part.x, part.y, part.size * 4, "#ffc45e", left * 0.5);
    }
    ctx.globalAlpha = 1;
  }

  /** A sign at the edge of the screen shows where the partner is. */
  function drawEdge(
    context: Context,
    slot: number,
    at: Actor,
    box: { left: number; top: number; right: number; bottom: number },
  ) {
    if (at.x > box.left - 6 && at.x < box.right + 6) return;
    const side = at.x < box.left ? -1 : 1;
    const x = side < 0 ? box.left + 15 : box.right - 15;
    const y = Math.max(box.top + 18, Math.min(box.bottom - 22, at.y - 10));
    context.fillStyle = "#17122ed8";
    context.beginPath();
    context.arc(x, y, 11, 0, Math.PI * 2);
    context.fill();
    context.fillStyle = runners[slot]?.body ?? "";
    context.beginPath();
    context.moveTo(x + side * 14, y);
    context.lineTo(x + side * 8.5, y - 5);
    context.lineTo(x + side * 8.5, y + 5);
    context.fill();
    context.save();
    context.translate(x - side * 1.5, y + 6.5);
    context.scale(0.62, 0.62);
    paintRunner(context, slot, 0, 0, {
      facing: side,
      stride: 0,
      speed: 0,
      vy: 0,
      air: false,
      land: 0,
      time: 1,
      alpha: 1,
    });
    context.restore();
  }

  return {
    /** Set the size in CSS pixels, the pixel ratio and the free area. */
    resize(width: number, height: number, ratio: number, covered: Insets) {
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      insets = { top: covered.top * ratio, bottom: covered.bottom * ratio };
      const free = canvas.height - insets.top - insets.bottom;
      // Show at least 13 columns and 11 rows. A whole number of pixels for a tile avoids seams.
      unit = Math.max(1, Math.floor(Math.min(canvas.width / 13, free / 11))) / tile;
      forget();
    },
    /** Draw one view. `calm` leaves out the easing, the particles and the small movements. */
    draw(state: State, own: number, connected: readonly boolean[], ms: number, calm: boolean) {
      const now = ms / 1000;
      const dt = Math.min(0.1, Math.max(0, now - last));
      last = now;
      const time = calm ? 1 : now;
      const course = courseOf(state);
      const older = state.clock < clock - 20;
      clock = state.clock;
      const first = state.level !== level || older;
      if (first) {
        if (state.level !== level) forget();
        level = state.level;
        camera = undefined;
        actors = [];
        particles = [];
        sparks = new Set(state.sparks);
        lights.clear();
        pressed.clear();
      }
      const look = lookOf(level);
      const free = { width: canvas.width, height: canvas.height - insets.top - insets.bottom };
      const world = { width: course.width, height: course.height };
      const me = state.players[own] as Player;

      // Look ahead in the direction of the run, and follow a jump softly.
      const lead = calm ? 0 : Math.max(-1, Math.min(1, me.vx / 5.5)) * Math.min(44, free.width / unit / 6);
      const target = { x: me.x + size.width / 2, y: me.y - 4 };
      camera ??= { ...target, lead: 0 };
      if (calm) camera = { ...target, lead: 0 };
      else {
        const far = Math.abs(camera.x - target.x) > 70;
        camera = {
          x: ease(camera.x, target.x, far ? 7 : 22, dt),
          y: ease(camera.y, target.y, me.vy > 6 ? 9 : 5, dt),
          lead: ease(camera.lead, lead, 2.2, dt),
        };
      }
      const eye = follow({ x: camera.x + camera.lead, y: camera.y }, { ...free, zoom: unit }, world);
      const top = eye.y - insets.top / unit;
      const box = {
        left: eye.x,
        right: eye.x + canvas.width / unit,
        top: eye.y,
        bottom: eye.y + free.height / unit,
      };
      const bottom = top + canvas.height / unit;
      const seaLevel = course.height - 13;

      // The hills stand on the horizon, a little above the sea in front.
      const horizon = Math.round((seaLevel - 12 - top) * unit);
      if (!backdrop.length)
        paintBackdrop(Math.max(canvas.height * 0.5, Math.round((seaLevel - 12 - top) * unit)));
      const [sky, ...strips] = backdrop;
      if (sky) ctx.drawImage(sky, 0, 0);
      strips.forEach((strip, depth) => {
        const shift = Math.round(eye.x * unit * ([0.08, 0.18, 0.34][depth] ?? 0)) % strip.width;
        const y = horizon - strip.height + Math.round((2 - depth) * -5 * unit);
        for (let x = -shift; x < canvas.width; x += strip.width) ctx.drawImage(strip, x, y);
      });
      ctx.fillStyle = look.close;
      ctx.fillRect(0, horizon - 1, canvas.width, canvas.height - horizon + 1);

      actors = state.players.map((player, slot) => {
        // During a result the held direction must not turn the runner.
        const hold = state.over ? { ...player.hold, x: 0 as const } : player.hold;
        return act({ ...player, hold }, slot, now, dt, calm);
      });
      react(state, now, calm, first);
      const lit = (i: number) => {
        const at = lights.get(i);
        return at === undefined ? 0 : calm ? 1 : Math.min(1, (now - at) / 0.5);
      };

      view.camera({ x: eye.x, y: top, zoom: unit }, () => {
        course.lanterns.forEach(({ x, y }, i) => {
          if (x < box.left - 170 || x > box.right + 170) return;
          if (i === course.lanterns.length - 1) paintGreatLantern(ctx, x, y, lit(i), time);
          else paintLantern(ctx, x, y, lit(i), time);
        });
        const from = Math.max(0, Math.floor(box.left / tile / chunk));
        const to = Math.min(Math.ceil(course.width / tile / chunk) - 1, Math.floor(box.right / tile / chunk));
        for (let i = from; i <= to; i++) {
          const picture = groundAt(i, state);
          ctx.drawImage(picture, (i * chunk - 1) * tile, 0, picture.width / unit, picture.height / unit);
        }
        for (const i of ground.keys()) if (i < from - 1 || i > to + 1) ground.delete(i);
        for (const [i, { x, y, width }] of course.mushrooms.entries()) {
          const age = now - (pressed.get(i) ?? -9);
          const squash = calm || age > 0.6 ? 0 : Math.exp(-age * 6) * Math.cos(age * 24);
          paintMushroom(ctx, x, y + tile, width, squash);
        }
        course.sparks.forEach(({ x, y }, id) => {
          if (sparks.has(id) || x < box.left - 20 || x > box.right + 20) return;
          paintSpark(ctx, x, y + (calm ? 0 : Math.sin(now * 2.4 + x * 0.06) * 1.6), time);
        });
        for (const walker of course.walkers) {
          const { x, facing } = walkerAt(walker, state.clock);
          paintWalker(ctx, x, walker.y, facing, time);
        }
        // Draw the own runner last, in front of the partner.
        for (const slot of [1 - own, own]) {
          const actor = actors[slot];
          const player = state.players[slot];
          if (!actor || !player || (!connected[slot] && slot !== own)) continue;
          glow(ctx, actor.x, actor.y - 9, 34, runners[slot]?.body ?? "", 0.28);
          const age = now - actor.landed;
          paintRunner(ctx, slot, actor.x, actor.y, {
            facing: actor.facing,
            stride: actor.stride,
            speed: calm ? 0 : actor.speed,
            vy: calm ? 0 : player.vy,
            air: actor.air,
            land: calm || age > 0.18 ? 0 : 1 - age / 0.18,
            time,
            alpha: player.wait && !state.over ? 0.35 + (calm ? 0 : 0.25 * Math.sin(now * 20)) : 1,
          });
        }
        paintSea(ctx, look, box.left - 4, box.right + 4, seaLevel, bottom, time);
        if (!calm) drawParticles(now, dt);
        const partner = actors[1 - own];
        if (partner && connected[1 - own]) drawEdge(ctx, 1 - own, partner, box);
      });
    },
  };
}
