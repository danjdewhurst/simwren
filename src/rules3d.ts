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
    on: Cell & { role: "switch" | "trigger" | "objective"; active: boolean };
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

export function parseRules(input: unknown, objects: Placement[]): Rules {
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
  const handlers = Array.from(list(data.handlers, 1, 64), (entry): Rules["handlers"][number] => {
    const handler = fields(entry, "on", "conditions", "actions");
    const { x, z, role, active } = fields(handler.on, "x", "z", "role", "active");
    if (
      typeof x !== "number" ||
      typeof z !== "number" ||
      typeof active !== "boolean" ||
      !(role === "switch" || role === "trigger" || (role === "objective" && active)) ||
      !objects.some(p => p.x === x && p.z === z && p.role === role)
    )
      throw new TypeError("Invalid rules event or missing source");
    return {
      on: { x, z, role, active },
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
