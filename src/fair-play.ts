/** @deprecated Since 0.4.3. See docs/release.md#deprecated-modules. */
export interface FairPlayLimits {
  maxDistancePerTick?: number;
  maxCommandsPerTick?: number;
  /** Bank unused valid commands across consecutive observations, up to this limit. */
  burstAllowance?: number;
  minActionTicks?: number;
  capacity?: number;
}

/** @deprecated Since 0.4.3. See docs/release.md#deprecated-modules. */
export interface FairPlaySample {
  tick: number;
  validCommands: number;
  invalidCommands: number;
  distance: number;
  acted: boolean;
  exempt?: {
    movement?: boolean;
    commandRate?: boolean;
    actionTiming?: boolean;
  };
}

/** @deprecated Since 0.4.3. See docs/release.md#deprecated-modules. */
export type FairPlayEvidence = { tick: number; observed: number; limit: number } & (
  | { rule: "command"; decision: "invalid" }
  | { rule: "command-rate" | "movement" | "action-timing"; decision: "review" }
);

function count(name: string, value: number) {
  if (!Number.isSafeInteger(value) || value < 0)
    throw new RangeError(`Use a non-negative safe integer for ${name}`);
}

function distance(value: number) {
  if (!Number.isFinite(value) || value < 0) throw new RangeError("Use a finite non-negative distance");
}

/**
 * One private monitor per server-owned slot and match. No input or state changes.
 * @deprecated Since 0.4.3. Copy this module into your game. See docs/release.md#deprecated-modules.
 */
export function createFairPlay({
  maxDistancePerTick,
  maxCommandsPerTick,
  burstAllowance = 0,
  minActionTicks,
  capacity = 64,
}: FairPlayLimits) {
  if (maxDistancePerTick !== undefined) distance(maxDistancePerTick);
  if (maxCommandsPerTick !== undefined) count("maxCommandsPerTick", maxCommandsPerTick);
  count("burstAllowance", burstAllowance);
  if (
    burstAllowance &&
    (maxCommandsPerTick === undefined || !Number.isSafeInteger(maxCommandsPerTick + burstAllowance))
  )
    throw new RangeError("Burst allowance needs a command limit and a safe total");
  if (minActionTicks !== undefined) count("minActionTicks", minActionTicks);
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > 4096)
    throw new RangeError("Use an evidence capacity of 1 to 4096");

  let credit = 0;
  let lastTick = -1;
  let lastAction: number | undefined;
  const records: FairPlayEvidence[] = [];
  let dropped = 0;

  function observe(sample: FairPlaySample) {
    const { tick, validCommands, invalidCommands, acted, exempt, distance: travelled } = sample;
    const { movement, commandRate, actionTiming } = exempt ?? {};
    count("tick", tick);
    if (tick <= lastTick) throw new RangeError(`Observe each tick once in order after tick ${lastTick}`);
    count("validCommands", validCommands);
    count("invalidCommands", invalidCommands);
    distance(travelled);
    if (typeof acted !== "boolean") throw new TypeError("Supply a boolean for acted");

    const events: FairPlayEvidence[] = [];
    if (invalidCommands > 0)
      events.push({ tick, rule: "command", decision: "invalid", observed: invalidCommands, limit: 0 });
    if (maxCommandsPerTick !== undefined) {
      // Only observed spare capacity counts. A gap or exemption clears the balance.
      const limit = maxCommandsPerTick + (tick === lastTick + 1 ? credit : 0);
      if (validCommands > limit && commandRate !== true)
        events.push({ tick, rule: "command-rate", decision: "review", observed: validCommands, limit });
      credit = commandRate === true ? 0 : Math.max(0, Math.min(burstAllowance, limit - validCommands));
    }
    if (maxDistancePerTick !== undefined && travelled > maxDistancePerTick && movement !== true)
      events.push({
        tick,
        rule: "movement",
        decision: "review",
        observed: travelled,
        limit: maxDistancePerTick,
      });
    if (acted) {
      if (
        lastAction !== undefined &&
        minActionTicks !== undefined &&
        tick - lastAction < minActionTicks &&
        actionTiming !== true
      )
        events.push({
          tick,
          rule: "action-timing",
          decision: "review",
          observed: tick - lastAction,
          limit: minActionTicks,
        });
      lastAction = tick;
    }
    lastTick = tick;
    for (const event of events) {
      if (records.length === capacity) {
        records[dropped % capacity] = event;
        dropped++;
      } else records.push(event);
    }
  }

  function snapshot() {
    const start = dropped % capacity;
    return {
      dropped,
      evidence: [...records.slice(start), ...records.slice(0, start)].map(record => ({ ...record })),
    };
  }
  return { observe, snapshot };
}
