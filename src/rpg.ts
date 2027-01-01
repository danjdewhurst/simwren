/** @deprecated Since 0.4.3. See docs/release.md#deprecated-modules. */
export interface RpgRules {
  /** Change this key when progress would acquire a different meaning. */
  revision: string;
  attributes: Record<string, number>;
  energy: number;
  /** Cumulative XP for levels 2, 3, ... */
  thresholds: readonly number[];
  rewards: Record<string, number>;
  skills: Record<
    string,
    {
      cost: number;
      requires?: readonly string[];
      modifiers?: Record<string, number>;
    }
  >;
  abilities: Record<string, { cost: number; cooldown: number; skill?: string }>;
}

/** @deprecated Since 0.4.3. See docs/release.md#deprecated-modules. */
export interface Character {
  revision: string;
  rewards: string[];
  skills: string[];
  energy: number;
  cooldowns: Record<string, number>;
  paidUses: Record<string, number>;
}

/** @deprecated Since 0.4.3. See docs/release.md#deprecated-modules. */
export type RpgInput = { kind: "unlock" | "use"; id: string };

function record(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

function amount(value: unknown, min = 0): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min && !Object.is(value, -0);
}

function check(valid: boolean, field: string): asserts valid {
  if (!valid) throw new RangeError(`Invalid RPG definition for ${field}`);
}

function lookup<T>(table: Record<string, T>, id: string): T {
  const value = table[id];
  check(Object.hasOwn(table, id) && value !== undefined, id);
  return value;
}

/**
 * Compile trusted game content once. Use accepts and legal on the host before each step.
 * @deprecated Since 0.4.3. Copy this module into your game. See docs/release.md#deprecated-modules.
 */
export function createRpg(rules: RpgRules) {
  const { revision, attributes, energy, thresholds, rewards, skills, abilities } = structuredClone(rules);
  check(typeof revision === "string" && !!revision.trim(), "revision");
  check(amount(energy), "energy");
  check(Array.isArray(thresholds), "thresholds");
  let previous = 0;
  for (const xp of thresholds) {
    check(amount(xp, previous + 1), "thresholds");
    previous = xp;
  }
  for (const table of [attributes, rewards, skills, abilities]) {
    check(record(table) && Object.keys(table).every(id => !!id.trim()), "IDs");
  }
  let total = 0;
  for (const [id, xp] of Object.entries(rewards)) {
    check(amount(xp, 1) && amount(total + xp), `reward ${id}`);
    total += xp;
  }

  const visiting = new Set<string>();
  const complete = new Set<string>();
  function visit(id: string) {
    if (complete.has(id)) return;
    check(typeof id === "string" && Object.hasOwn(skills, id), `prerequisite ${id}`);
    check(!visiting.has(id), `cyclic prerequisite ${id}`);
    visiting.add(id);
    const skill = lookup(skills, id);
    check(
      record(skill) &&
        amount(skill.cost, 1) &&
        (skill.requires === undefined || Array.isArray(skill.requires)) &&
        (skill.modifiers === undefined || record(skill.modifiers)),
      `skill ${id}`,
    );
    for (const prerequisite of skill.requires ?? []) visit(prerequisite);
    visiting.delete(id);
    complete.add(id);
  }
  // Bound every possible combination of additive bonuses and penalties.
  const bounds = new Map<string, number>();
  for (const [name, base] of Object.entries(attributes)) {
    check(amount(base, Number.MIN_SAFE_INTEGER), name);
    bounds.set(name, Math.abs(base));
  }
  for (const [id, skill] of Object.entries(skills)) {
    visit(id);
    for (const [name, delta] of Object.entries(skill.modifiers ?? {})) {
      const bound = bounds.get(name);
      check(
        bound !== undefined && amount(delta, Number.MIN_SAFE_INTEGER) && amount(bound + Math.abs(delta)),
        `modifier ${name}`,
      );
      bounds.set(name, bound + Math.abs(delta));
    }
  }
  for (const [id, a] of Object.entries(abilities)) {
    check(
      record(a) &&
        amount(a.cost) &&
        amount(a.cooldown) &&
        (a.skill === undefined || (typeof a.skill === "string" && Object.hasOwn(skills, a.skill))),
      `ability ${id}`,
    );
  }

  function initial(): Character {
    return { revision, rewards: [], skills: [], energy, cooldowns: {}, paidUses: {} };
  }

  function stats(c: Character) {
    const xp = c.rewards.reduce((sum, id) => sum + lookup(rewards, id), 0);
    const level = 1 + thresholds.filter(n => xp >= n).length;
    let points = level - 1;
    const values = { ...attributes };
    for (const id of c.skills) {
      const skill = lookup(skills, id);
      points -= skill.cost;
      for (const [name, delta] of Object.entries(skill.modifiers ?? {}))
        values[name] = lookup(values, name) + delta;
    }
    return { xp, level, points, attributes: values };
  }

  function accepts(value: unknown): value is RpgInput {
    return (
      record(value) &&
      Object.keys(value).length === 2 &&
      Object.hasOwn(value, "kind") &&
      Object.hasOwn(value, "id") &&
      (value.kind === "unlock" || value.kind === "use") &&
      typeof value.id === "string"
    );
  }

  function legal(c: Character, input: RpgInput) {
    if (!accepts(input)) return false;
    const { kind, id } = input;
    if (kind === "unlock") {
      if (!Object.hasOwn(skills, id) || c.skills.includes(id)) return false;
      const skill = lookup(skills, id);
      return stats(c).points >= skill.cost && (skill.requires ?? []).every(key => c.skills.includes(key));
    }
    if (!Object.hasOwn(abilities, id) || Object.hasOwn(c.cooldowns, id)) return false;
    const ability = lookup(abilities, id);
    return c.energy >= ability.cost && (ability.skill === undefined || c.skills.includes(ability.skill));
  }

  /** Host event only. Unknown or already claimed rewards return null. */
  function grant(c: Character, id: string): Character | null {
    if (typeof id !== "string" || !Object.hasOwn(rewards, id) || c.rewards.includes(id)) return null;
    return { ...c, rewards: [...c.rewards, id] };
  }

  /** One tick. Illegal actions return null without advancing. */
  function step(c: Character, input: RpgInput | null): Character | null {
    if (input !== null && !legal(c, input)) return null;
    const cooldowns = Object.fromEntries(
      Object.entries(c.cooldowns)
        .filter(([, n]) => n > 1)
        .map(([key, n]) => [key, n - 1]),
    );
    const next = { ...c, cooldowns };
    if (input?.kind === "unlock") next.skills = [...c.skills, input.id];
    if (input?.kind === "use") {
      const a = lookup(abilities, input.id);
      next.energy -= a.cost;
      if (a.cost) {
        const count = Object.hasOwn(c.paidUses, input.id) ? lookup(c.paidUses, input.id) : 0;
        next.paidUses = { ...c.paidUses, [input.id]: count + 1 };
      }
      if (a.cooldown) next.cooldowns = { ...cooldowns, [input.id]: a.cooldown };
    }
    return next;
  }

  function acceptsProgress(value: unknown): value is Character {
    if (
      !record(value) ||
      Object.keys(value).length !== 6 ||
      value.revision !== revision ||
      !amount(value.energy) ||
      value.energy > energy ||
      !record(value.cooldowns) ||
      !record(value.paidUses) ||
      !Array.isArray(value.rewards) ||
      !Array.isArray(value.skills)
    )
      return false;
    // Validate each history once. Replaying grant and step would copy every prefix.
    const claimed = new Set<string>();
    let xp = 0;
    for (const id of value.rewards) {
      if (typeof id !== "string" || claimed.has(id) || !Object.hasOwn(rewards, id)) return false;
      claimed.add(id);
      xp += lookup(rewards, id);
    }
    let points = thresholds.filter(n => xp >= n).length;
    const unlocked = new Set<string>();
    for (const id of value.skills) {
      if (typeof id !== "string" || unlocked.has(id) || !Object.hasOwn(skills, id)) return false;
      const skill = lookup(skills, id);
      if (skill.cost > points || (skill.requires ?? []).some(key => !unlocked.has(key))) return false;
      points -= skill.cost;
      unlocked.add(id);
    }
    const paid = value.paidUses;
    let remaining = energy;
    for (const [id, count] of Object.entries(paid)) {
      if (!amount(count, 1) || !Object.hasOwn(abilities, id)) return false;
      const a = lookup(abilities, id);
      if (!a.cost || (a.skill !== undefined && !unlocked.has(a.skill))) return false;
      remaining -= a.cost * count;
      if (remaining < 0) return false;
    }
    if (remaining !== value.energy) return false;
    const ages = new Set<number>();
    return Object.entries(value.cooldowns).every(([id, n]) => {
      if (!Object.hasOwn(abilities, id)) return false;
      const a = lookup(abilities, id);
      if (!amount(n, 1) || n > a.cooldown || ages.has(a.cooldown - n)) return false;
      ages.add(a.cooldown - n);
      return (!a.cost || Object.hasOwn(paid, id)) && (a.skill === undefined || unlocked.has(a.skill));
    });
  }

  return { initial, stats, accepts, legal, grant, step, acceptsProgress };
}
