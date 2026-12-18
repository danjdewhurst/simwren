// Keep clocks in the observer. Game rules only signal the boundaries of physics work.
export function tickTimer(now = () => performance.now()) {
  let start = 0;
  let physicsMs = 0;
  return {
    physics(active: boolean) {
      if (active) start = now();
      else physicsMs += now() - start;
    },
    measure<T>(step: () => T) {
      physicsMs = 0;
      const before = now();
      const result = step();
      return { result, timing: { stepMs: now() - before, physicsMs } };
    },
  };
}

export type Timing = { stepMs: number; physicsMs: number };
function bucket() {
  return {
    frameMs: 0,
    ticks: 0,
    stepMs: 0,
    physicsMs: 0,
    renderMs: 0,
    calls: 0,
    gpuMs: null as number | null,
    heapMiB: null as number | null,
    rx: 0,
    tx: 0,
  };
}
export type Sample = ReturnType<typeof bucket>;
export const limit = 240;
export function capture(network: boolean) {
  const frames: Sample[] = [];
  let current = bucket();
  let lastTick: number | undefined;
  return {
    frames,
    get current() {
      return current;
    },
    tick(timing: Timing) {
      current.ticks++;
      current.stepMs += timing.stepMs;
      current.physicsMs += timing.physicsMs;
    },
    snapshot(tick: number | undefined, state: unknown) {
      if (
        tick !== undefined &&
        tick !== lastTick &&
        tick > 0 &&
        state &&
        typeof state === "object" &&
        "timing" in state
      ) {
        const t = state.timing;
        if (
          t &&
          typeof t === "object" &&
          "stepMs" in t &&
          "physicsMs" in t &&
          typeof t.stepMs === "number" &&
          typeof t.physicsMs === "number" &&
          Number.isFinite(t.stepMs) &&
          Number.isFinite(t.physicsMs)
        )
          this.tick({ stepMs: t.stepMs, physicsMs: t.physicsMs });
      }
      lastTick = tick;
    },
    traffic(direction: "rx" | "tx", bytes: number) {
      current[direction] += bytes;
    },
    discardPartial() {
      current = bucket();
    },
    finish(frameMs: number, heapBytes?: number) {
      current.frameMs = frameMs;
      current.heapMiB = heapBytes === undefined ? null : heapBytes / 1048576;
      frames.push(current);
      if (frames.length > limit) frames.shift();
      current = bucket();
    },
    json() {
      return JSON.stringify({ version: 1, network, frames });
    },
  };
}
