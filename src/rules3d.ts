import type { Cell, Placement } from "./level3d-core.ts";

type Value = number | boolean;
type Condition = { variable: string; equals: Value } | { channel: number; active: boolean };
type Action =
  | { set: string; value: Value }
  | { add: string; amount: number }
  | { channel: number; active: boolean }
  | { outcome: "win" | "loss" };
export type Rules = {
  variables: { name: string; initial: Value }[];
  handlers: {
    on:
      | (Cell & { role: "switch" | "trigger" | "objective"; active: boolean })
      | { gems: number }
      | { caught: true }
      | { seconds: number };
    conditions: Condition[];
    actions: Action[];
  }[];
};

function fields(input: unknown, ...keys: string[]): Record<string, unknown> {
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).length !== keys.length ||
    keys.some(k => !Object.hasOwn(input, k))
  )
    throw new TypeError(`Expected rules fields: ${keys.join(", ")}`);
  return input as Record<string, unknown>;
}

function list(value: unknown, min: number, max: number): unknown[] {
  if (!Array.isArray(value) || value.length < min || value.length > max)
    throw new RangeError(`Expected ${min}–${max} rules entries`);
  return value;
}

function value(input: unknown): Value {
  if (
    typeof input === "boolean" ||
    (typeof input === "number" && Number.isSafeInteger(input) && !Object.is(input, -0))
  )
    return input;
  throw new TypeError("Expected a boolean or safe integer in rules");
}

function signal(input: unknown) {
  const { channel, active } = fields(input, "channel", "active");
  if (
    typeof channel !== "number" ||
    !Number.isInteger(channel) ||
    channel < 1 ||
    channel > 8 ||
    typeof active !== "boolean"
  )
    throw new TypeError("Expected rules channel 1–8 and boolean active");
  return { channel, active };
}

function whole(n: unknown, max: number, unit: string) {
  if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > max)
    throw new RangeError(`Expected 1–${max} ${unit} in rules`);
  return n;
}

export function parseRules(input: unknown, objects: Placement[], gems: number, npc: boolean): Rules {
  const data = fields(input, "variables", "handlers");
  const names = new Map<string, Value>();
  const variables = Array.from(list(data.variables, 0, 32), entry => {
    const { name, initial } = fields(entry, "name", "initial");
    if (typeof name !== "string" || !/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(name) || names.has(name))
      throw new TypeError("Invalid or duplicate rules variable");
    const start = value(initial);
    names.set(name, start);
    return { name, initial: start };
  });
  function reference(name: unknown, operand: Value) {
    if (typeof name !== "string" || typeof names.get(name) !== typeof operand)
      throw new TypeError("Unknown rules variable or wrong type");
    return name;
  }
  function condition(entry: unknown): Condition {
    if (entry && typeof entry === "object" && "variable" in entry) {
      const data = fields(entry, "variable", "equals");
      const equals = value(data.equals);
      return { variable: reference(data.variable, equals), equals };
    }
    return signal(entry);
  }
  function action(entry: unknown): Action {
    if (entry && typeof entry === "object") {
      if ("set" in entry) {
        const data = fields(entry, "set", "value");
        const operand = value(data.value);
        return { set: reference(data.set, operand), value: operand };
      }
      if ("add" in entry) {
        const data = fields(entry, "add", "amount");
        const amount = value(data.amount);
        if (typeof amount !== "number") throw new TypeError("Expected integer rules increment");
        return { add: reference(data.add, amount), amount };
      }
      if ("outcome" in entry) {
        const { outcome } = fields(entry, "outcome");
        if (outcome !== "win" && outcome !== "loss") throw new TypeError("Unknown rules outcome");
        return { outcome };
      }
    }
    return signal(entry);
  }
  function event(input: unknown, rule: number): Rules["handlers"][number]["on"] {
    // A later edit can remove the source, so name the rule.
    const missing = (what: string) =>
      new RangeError(`Rule ${rule} needs ${what}. Change its source in Rules first.`);
    if (input && typeof input === "object") {
      if ("gems" in input) {
        const count = whole(fields(input, "gems").gems, 32, "gems");
        if (count > gems) throw missing(`${count} gem${count === 1 ? "" : "s"}, but the level has ${gems}`);
        return { gems: count };
      }
      if ("caught" in input) {
        if (fields(input, "caught").caught !== true) throw new TypeError("Expected caught: true in rules");
        if (!npc) throw missing("an NPC");
        return { caught: true };
      }
      if ("seconds" in input) return { seconds: whole(fields(input, "seconds").seconds, 3600, "seconds") };
    }
    const { x, z, role, active } = fields(input, "x", "z", "role", "active");
    if (
      typeof x !== "number" ||
      typeof z !== "number" ||
      typeof active !== "boolean" ||
      !(role === "switch" || role === "trigger" || (role === "objective" && active))
    )
      throw new TypeError("Invalid rules event");
    if (!objects.some(p => p.x === x && p.z === z && p.role === role))
      throw missing(`the ${role} at ${x}, ${z}`);
    return { x, z, role, active };
  }
  const handlers = Array.from(list(data.handlers, 1, 64), (entry, i): Rules["handlers"][number] => {
    const handler = fields(entry, "on", "conditions", "actions");
    return {
      on: event(handler.on, i + 1),
      conditions: Array.from(list(handler.conditions, 0, 8), condition),
      actions: Array.from(list(handler.actions, 1, 8), action),
    };
  });
  return { variables, handlers };
}

export type Panel = {
  layout: "Menu" | "HUD" | "Dialogue" | "Inventory";
  text: string;
  page: string;
  when: string;
  buttons: { label: string; page: string; item: string }[];
};

export function parsePanels(input: unknown, rules?: Rules): Panel[] {
  const names = new Set(["item", "page", "gems", ...(rules?.variables.map(v => "rule." + v.name) ?? [])]);
  function text(value: unknown, max = 32, optional = false) {
    if (
      typeof value !== "string" ||
      value.length > max ||
      (!optional && !value.trim()) ||
      value.trim() !== value
    )
      throw new TypeError("Use player interface text up to " + max + " characters without outer spaces.");
    return value;
  }
  function binding(key: string) {
    if (!names.has(key)) throw new TypeError("Unknown interface variable: " + key);
    return key;
  }
  const panels = Array.from(list(input, 1, 12), entry => {
    const p = fields(entry, "layout", "text", "page", "when", "buttons");
    const layout = (["Menu", "HUD", "Dialogue", "Inventory"] as const).find(k => k === p.layout);
    if (!layout) throw new TypeError("Unknown player layout");
    const template = text(p.text, 180);
    if (/[{}]/.test(template.replace(/\{([^{}]*)\}/g, (_, key) => binding(key))))
      throw new TypeError("Use {variable} in player text.");
    const buttons = Array.from(list(p.buttons, 0, 4), entry => {
      const b = fields(entry, "label", "page", "item");
      return { label: text(b.label, 48), page: text(b.page), item: text(b.item, 32, true) };
    });
    return {
      layout,
      text: template,
      page: text(p.page, 32, true),
      when: p.when === "" ? "" : binding(text(p.when, 40)),
      buttons,
    };
  });
  const pages = new Set(["start", ...panels.map(p => p.page).filter(Boolean)]);
  for (const panel of panels)
    for (const button of panel.buttons)
      if (!pages.has(button.page)) throw new TypeError("Unknown destination page: " + button.page);
  return panels;
}

export type Quest = {
  scope: "shared" | "individual";
  objective: string;
  branches: { id: string; from: string; choice: string; objective: string; when: string; reward: string }[];
};

export function parseQuest(input: unknown, rules?: Rules): Quest {
  const q = fields(input, "scope", "objective", "branches");
  if (q.scope !== "shared" && q.scope !== "individual")
    throw new TypeError("Choose shared or individual quest progress.");
  function text(v: unknown, key: string, max: number, optional = false) {
    if (typeof v !== "string" || v.trim() !== v || (!optional && !v) || v.length > max)
      throw new TypeError("Check quest " + key + " (up to " + max + " characters, no outer spaces).");
    return v;
  }
  const ids = new Set(["start"]);
  const branches = Array.from(list(q.branches, 1, 32), entry => {
    const b = fields(entry, "id", "from", "choice", "objective", "when", "reward");
    const id = text(b.id, "branch ID", 32);
    if (ids.has(id)) throw new TypeError("Duplicate quest branch: " + id);
    ids.add(id);
    const when = text(b.when, "prerequisite", 32, true);
    if (when && !rules?.variables.some(v => v.name === when))
      throw new TypeError("Unknown rules variable on " + id + ": " + when);
    return {
      id,
      from: text(b.from, "parent", 32),
      choice: text(b.choice, "choice", 48).replace(/[\t\n\f\r ]+/g, " "),
      objective: text(b.objective, "objective", 160),
      when,
      reward: text(b.reward, "reward", 48, true),
    };
  });
  for (const b of branches) {
    if (!ids.has(b.from)) throw new TypeError("Unknown parent on " + b.id + ": " + b.from);
    if (branches.some(other => other !== b && other.from === b.from && other.choice === b.choice))
      throw new TypeError("Duplicate choice from " + b.from + ": " + b.choice);
  }
  const reachable = new Set(["start"]);
  for (let i = 0; i < branches.length; i++)
    for (const b of branches) if (reachable.has(b.from)) reachable.add(b.id);
  const missing = branches.filter(b => !reachable.has(b.id));
  if (missing.length) throw new TypeError("Unreachable quest branches: " + missing.map(b => b.id).join(", "));
  return { scope: q.scope, objective: text(q.objective, "objective", 160), branches };
}
