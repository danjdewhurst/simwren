import type { Level, Rules } from "../../src/level3d.ts";
import type { State } from "./game.ts";

type Handler = Rules["handlers"][number];
type Value = number | boolean;

function node<K extends keyof HTMLElementTagNameMap>(tag: K, text = "") {
  const element = document.createElement(tag);
  element.textContent = text;
  return element;
}
function row(...children: HTMLElement[]) {
  const group = node("div");
  group.className = "group";
  group.append(...children);
  return group;
}
function button(text: string, click: () => void, disabled = false) {
  const b = node("button", text);
  b.onclick = click;
  b.disabled = disabled;
  return b;
}
/** Keep the choice that a refused change restores. The index stays right after a rename. */
function accept(select: HTMLSelectElement) {
  select.dataset.accepted = String(select.selectedIndex);
}
function choice(label: string, options: string[], current: string, change: (value: string) => void) {
  const select = node("select");
  select.ariaLabel = label;
  for (const option of options) select.add(new Option(option, option));
  select.value = current;
  accept(select);
  select.onchange = () => {
    const invalid = select.closest("dialog")?.querySelector<HTMLInputElement>("input:invalid");
    if (invalid) {
      select.selectedIndex = Number(select.dataset.accepted);
      invalid.reportValidity();
      return;
    }
    accept(select);
    change(select.value);
  };
  return select;
}
function field(label: string, value: string, change: (value: string) => void) {
  const input = node("input");
  input.ariaLabel = label;
  input.value = value;
  input.onchange = () => change(input.value);
  return input;
}
function operand(label: string, value: Value, change: (v: Value) => void) {
  if (typeof value === "boolean")
    return choice(label, ["true", "false"], String(value), v => change(v === "true"));
  const input = field(label, String(value), () =>
    change(input.valueAsNumber === 0 ? 0 : input.valueAsNumber),
  );
  input.type = "number";
  input.required = true;
  input.min = String(Number.MIN_SAFE_INTEGER);
  input.max = String(Number.MAX_SAFE_INTEGER);
  return input;
}
/** The name in the Source list. Without the number of gems in the level, no count is All gems. */
function source(on: Handler["on"], gems?: number) {
  if ("gems" in on) return on.gems === gems ? "All gems" : "Gems";
  if ("caught" in on) return "Caught by the NPC";
  if ("seconds" in on) return "Timer";
  return on.role + " · " + on.x + ", " + on.z;
}
function describe(on: Handler["on"], gems?: number) {
  const name = source(on, gems);
  if ("gems" in on) return name + " · " + on.gems;
  // The full name does not fit in the list.
  if ("caught" in on) return "Caught";
  if ("seconds" in on) return name + " · " + on.seconds + " s";
  return name + (on.active ? " · On" : " · Off");
}

export function editRules(dialog: HTMLDialogElement, level: Level, save: (next: Level) => void) {
  const panels = structuredClone(level.panels);
  const quest = structuredClone(level.quest);
  const rules: Rules = structuredClone(level.rules ?? { variables: [], handlers: [] });
  const { variables, handlers } = rules;
  const sources: Handler["on"][] = [];
  for (const { role, x, z } of level.objects) {
    if (role === "objective" || role === "trigger" || role === "switch")
      sources.push({ role, x, z, active: true });
  }
  const gems = level.gems.length;
  if (gems) sources.push({ gems });
  if (gems > 1) sources.push({ gems: 1 });
  if (level.npc) sources.push({ caught: true });
  sources.push({ seconds: 60 });
  let index = 0;
  const message = node("div");
  message.role = "alert";
  const panel = node("div");
  panel.className = "rulePanel";
  const apply = button("Apply rules", () => {
    if (!valid()) return;
    try {
      const next = { ...level };
      if (panels) next.panels = panels;
      if (quest) next.quest = quest;
      if (handlers.length) next.rules = rules;
      else if (variables.length)
        return error("Add a rule or remove all variables to restore the default goal.");
      else delete next.rules;
      save(next);
      dialog.close();
    } catch (e) {
      error(e instanceof Error ? e.message : "Could not save rules.");
    }
  });
  apply.className = "primary";
  dialog.replaceChildren(
    row(node("strong", "Level rules"), node("small", level.name)),
    panel,
    row(
      message,
      button("Cancel", () => dialog.close()),
      apply,
    ),
  );
  function error(text: string) {
    message.textContent = text;
  }
  function valid() {
    for (const input of panel.querySelectorAll("input")) {
      if (!input.reportValidity()) return false;
    }
    return true;
  }
  function update(change: () => void) {
    if (!valid()) return;
    error("");
    const previous = index;
    const scroll = panel.lastElementChild?.scrollTop ?? 0;
    const size = variables.length;
    change();
    render();
    if (size < variables.length) {
      const input = Array.from(panel.querySelectorAll<HTMLInputElement>('input[aria-label="Name"]')).at(-1);
      input?.select();
    } else if (previous === index && panel.lastElementChild) panel.lastElementChild.scrollTop = scroll;
  }
  function add(handler?: Handler) {
    const on = sources[0];
    if (!on) return;
    handlers.push(structuredClone(handler ?? { on, conditions: [], actions: [{ outcome: "win" }] }));
    index = handlers.length - 1;
  }
  function references(name: string) {
    return handlers.findIndex(
      h =>
        h.conditions.some(c => "variable" in c && c.variable === name) ||
        h.actions.some(a => ("set" in a && a.set === name) || ("add" in a && a.add === name)),
    );
  }
  function render() {
    const list = node("div");
    const detail = node("div");
    panel.replaceChildren(list, detail);
    list.append(
      row(
        node("b", "Rules · " + handlers.length),
        button("+ Rule", () => update(() => add()), handlers.length >= 64),
      ),
    );
    handlers.forEach((h, i) => {
      const item = button(i + 1 + ". " + describe(h.on, gems), () =>
        update(() => {
          index = i;
        }),
      );
      item.setAttribute("aria-pressed", String(index === i));
      list.append(item);
    });
    list.querySelector("[aria-pressed=true]")?.scrollIntoView({ block: "nearest" });
    const h = handlers[index];
    if (h) {
      const move = (delta: number) => {
        update(() => {
          handlers.splice(index, 1);
          index += delta;
          handlers.splice(index, 0, h);
        });
      };
      detail.append(
        row(
          node("b", "Rule " + (index + 1)),
          button("↑", () => move(-1), !index),
          button("↓", () => move(1), index === handlers.length - 1),
          button("Duplicate", () => update(() => add(h)), handlers.length >= 64),
          button("Delete", () =>
            update(() => {
              handlers.splice(index, 1);
              index = Math.max(0, index - 1);
            }),
          ),
        ),
      );
      const { on } = h;
      const from = choice(
        "Source",
        sources.map(s => source(s, gems)),
        source(on, gems),
        v =>
          update(() => {
            const target = sources.find(s => source(s, gems) === v);
            if (!target) return;
            h.on = { ...target };
            if ("x" in h.on && "x" in on) h.on.active = h.on.role === "objective" || on.active;
          }),
      );
      function relabel() {
        const selected = list.querySelector("[aria-pressed=true]");
        if (selected) selected.textContent = index + 1 + ". " + describe(on, gems);
      }
      function amount(label: string, value: number, max: number, change: (n: number) => void) {
        const input = field(label, String(value), () => {
          if (!input.checkValidity()) return;
          change(input.valueAsNumber);
          from.value = source(on, gems);
          accept(from);
          relabel();
        });
        input.type = "number";
        input.required = true;
        input.min = "1";
        input.max = String(max);
        return [input, node("span", label.toLowerCase())];
      }
      const details =
        "gems" in on
          ? amount("Gems", on.gems, gems, n => {
              on.gems = n;
            })
          : "seconds" in on
            ? amount("Seconds", on.seconds, 3600, n => {
                on.seconds = n;
              })
            : "caught" in on
              ? []
              : [
                  choice(
                    "Event",
                    on.role === "objective" ? ["On"] : ["On", "Off"],
                    on.active ? "On" : "Off",
                    v => {
                      on.active = v === "On";
                      relabel();
                    },
                  ),
                ];
      detail.append(node("h3", "When"), row(from, ...details));
      const names = variables.map(v => v.name);
      const numbers = variables.filter(v => typeof v.initial === "number").map(v => v.name);
      const initial = (name: string) => variables.find(v => v.name === name)?.initial ?? 0;
      function signal(c: { channel: number; active: boolean }) {
        return [
          choice(
            "Channel",
            Array.from({ length: 8 }, (_, i) => String(i + 1)),
            String(c.channel),
            v => {
              c.channel = Number(v);
            },
          ),
          choice("Power", ["On", "Off"], c.active ? "On" : "Off", v => {
            c.active = v === "On";
          }),
        ];
      }
      const first = variables[0];
      const count = variables.find(v => typeof v.initial === "number");
      detail.append(node("h3", "If · all conditions match"));
      h.conditions.forEach((c, i) => {
        const controls =
          "variable" in c
            ? [
                choice("Variable", names, c.variable, v =>
                  update(() => {
                    c.variable = v;
                    c.equals = initial(v);
                  }),
                ),
                operand("Equals", c.equals, v => {
                  c.equals = v;
                }),
              ]
            : signal(c);
        detail.append(
          row(
            node("span", "variable" in c ? "Equals" : "Channel"),
            ...controls,
            button("Remove", () => update(() => h.conditions.splice(i, 1))),
          ),
        );
      });
      const full = h.conditions.length >= 8;
      detail.append(
        row(
          button(
            "+ Equals",
            () =>
              update(() => {
                if (first) h.conditions.push({ variable: first.name, equals: first.initial });
              }),
            full || !first,
          ),
          button("+ Channel", () => update(() => h.conditions.push({ channel: 1, active: true })), full),
        ),
      );
      detail.append(node("h3", "Then · in order"));
      h.actions.forEach((a, i) => {
        const kinds = ["Outcome", "Channel"];
        if (first) kinds.push("Set");
        if (count) kinds.push("Add");
        const kind = "set" in a ? "Set" : "add" in a ? "Add" : "channel" in a ? "Channel" : "Outcome";
        const type = choice("Action", kinds, kind, v =>
          update(() => {
            h.actions[i] =
              v === "Set" && first
                ? { set: first.name, value: first.initial }
                : v === "Add" && count
                  ? { add: count.name, amount: 1 }
                  : v === "Channel"
                    ? { channel: 1, active: true }
                    : { outcome: "win" };
          }),
        );
        const controls =
          "channel" in a
            ? signal(a)
            : "outcome" in a
              ? [
                  choice("Outcome", ["win", "loss"], a.outcome, v => {
                    a.outcome = v === "win" ? "win" : "loss";
                  }),
                ]
              : "add" in a
                ? [
                    choice("Counter", numbers, a.add, v => {
                      a.add = v;
                    }),
                    operand("Amount", a.amount, v => {
                      a.amount = Number(v);
                    }),
                  ]
                : [
                    choice("Target", names, a.set, v =>
                      update(() => {
                        a.set = v;
                        a.value = initial(v);
                      }),
                    ),
                    operand("Value", a.value, v => {
                      a.value = v;
                    }),
                  ];
        detail.append(
          row(
            type,
            ...controls,
            button("Remove", () => update(() => h.actions.splice(i, 1)), h.actions.length === 1),
          ),
        );
      });
      detail.append(
        button("+ Action", () => update(() => h.actions.push({ outcome: "win" })), h.actions.length >= 8),
      );
      detail.append(
        node(
          "p",
          "Rules run from top to bottom. Gem, NPC and timer rules run after the others. The first win or loss ends play and replaces the default goal.",
        ),
      );
    } else detail.append(node("p", "Choose + Rule to replace the default goal."));
    detail.append(
      node("hr"),
      row(
        node("b", "Variables · initial values"),
        button(
          "+ Variable",
          () =>
            update(() => {
              let n = 1;
              while (variables.some(v => v.name === "value" + n)) n++;
              variables.push({ name: "value" + n, initial: 0 });
            }),
          variables.length >= 32,
        ),
      ),
    );
    if (!variables.length)
      detail.append(node("p", "Add an integer or boolean for Equals and Set. Use Add with integers."));
    variables.forEach((variable, i) => {
      const name = field("Name", variable.name, v => {
        if (!name.checkValidity() || variables.some(other => other !== variable && other.name === v)) {
          name.setCustomValidity("Choose a unique variable name.");
          error("Use a unique name. Start with a letter and use up to 32 letters, digits or underscores.");
          return;
        }
        for (const rule of handlers) {
          for (const c of rule.conditions)
            if ("variable" in c && c.variable === variable.name) c.variable = v;
          for (const a of rule.actions) {
            if ("set" in a && a.set === variable.name) a.set = v;
            if ("add" in a && a.add === variable.name) a.add = v;
          }
        }
        for (const option of panel.querySelectorAll("option")) {
          if (
            option.value === variable.name &&
            ["Variable", "Target", "Counter"].includes(option.parentElement?.ariaLabel ?? "")
          ) {
            option.value = option.text = v;
          }
        }
        for (const card of panels ?? []) {
          const key = "rule." + variable.name;
          if (card.when === key) card.when = "rule." + v;
          card.text = card.text.replaceAll("{" + key + "}", "{rule." + v + "}");
        }
        for (const branch of quest?.branches ?? []) if (branch.when === variable.name) branch.when = v;
        variable.name = v;
        error("");
      });
      name.oninput = () => name.setCustomValidity("");
      name.required = true;
      name.pattern = "[A-Za-z][A-Za-z0-9_]{0,31}";
      function unused(change: () => void) {
        update(() => {
          const ref = references(variable.name);
          if (ref >= 0)
            error("Rule " + (ref + 1) + " uses " + variable.name + ". Change its reference first.");
          else change();
        });
      }
      detail.append(
        row(
          name,
          choice(
            "Type",
            ["Integer", "Boolean"],
            typeof variable.initial === "number" ? "Integer" : "Boolean",
            v =>
              unused(() => {
                variable.initial = v === "Integer" ? 0 : false;
              }),
          ),
          operand("Initial", variable.initial, v => {
            variable.initial = v;
          }),
          button("Remove", () => unused(() => variables.splice(i, 1))),
        ),
      );
    });
  }
  render();
  dialog.showModal();
}

export function inspector(container: HTMLElement, rules: Rules) {
  const values = node("dl");
  const recent = node("div", "No events yet");
  container.replaceChildren(
    node("b", "Live variables"),
    values,
    node("b", "Last fired · newest first"),
    recent,
  );
  container.hidden = false;
  const entries = rules.variables.map(({ name }) => {
    const value = node("dd");
    values.append(node("dt", name), value);
    return { name, value };
  });
  if (!entries.length) values.textContent = "None";
  const log: string[] = [];
  let tick = 0;
  return {
    fired(i: number) {
      const handler = rules.handlers[i];
      if (!handler) return;
      log.unshift("#" + (i + 1) + " · " + describe(handler.on) + " · tick " + tick);
      log.length = Math.min(6, log.length);
      recent.replaceChildren(...log.map(line => node("div", line)));
    },
    /** Call this once for each tick and once at the start. */
    draw(state: State) {
      for (const { name, value } of entries) {
        const text = String(state.custom?.variables[name]);
        if (value.textContent !== text) value.textContent = text;
      }
      tick++;
    },
  };
}
