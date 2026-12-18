import type { BehaviourTree } from "../../src/level3d.ts";

export function defaultTree(): BehaviourTree {
  return {
    sight: 8,
    hearing: 4,
    memory: 30,
    budget: 4,
    red: -2,
    blue: 2,
    factions: ["red", "blue"],
    branches: [
      { sense: "sight", attitude: "hostile", action: "follow", change: 0 },
      { sense: "hearing", attitude: "any", action: "follow", change: 0 },
      { sense: "memory", attitude: "hostile", action: "follow", change: 0 },
    ],
  };
}

export function showTree(
  panel: HTMLElement,
  value: BehaviourTree | undefined,
  save: (tree: BehaviourTree) => boolean,
) {
  panel.hidden = !value;
  panel.replaceChildren();
  if (!value) return;
  const tree = structuredClone(value);
  let committed = value;
  function submit(structural = false) {
    const next = structuredClone(tree);
    if (!save(next)) return showTree(panel, committed, save);
    committed = next;
    if (structural) showTree(panel, next, save);
  }
  function row(...items: HTMLElement[]) {
    const line = document.createElement("div");
    line.className = "row";
    line.append(...items);
    panel.append(line);
  }
  function label(name: string, field: HTMLInputElement | HTMLSelectElement) {
    const l = document.createElement("label");
    l.append(name, field);
    return l;
  }
  function number(name: string, n: number, min: number, max: number, set: (n: number) => void) {
    const field = document.createElement("input");
    field.type = "number";
    field.min = String(min);
    field.max = String(max);
    field.defaultValue = String(n);
    field.required = true;
    field.onchange = () => {
      if (!field.reportValidity()) {
        field.value = field.defaultValue;
        return;
      }
      field.defaultValue = field.value;
      set(field.valueAsNumber);
      submit();
    };
    return label(name, field);
  }
  function choice<T extends string>(name: string, current: T, options: T[], set: (n: T) => void) {
    const field = document.createElement("select");
    for (const option of options) field.add(new Option(option, option));
    field.value = current;
    field.onchange = () => {
      const next = options[field.selectedIndex];
      if (next) {
        set(next);
        submit();
      }
    };
    return label(name, field);
  }
  function button(name: string, disabled: boolean, edit: () => void) {
    const b = document.createElement("button");
    b.textContent = name;
    b.disabled = disabled;
    b.onclick = () => {
      edit();
      submit(true);
    };
    return b;
  }
  row(
    number("Sight · m", tree.sight, 0, 25, n => (tree.sight = n)),
    number("Hearing · m", tree.hearing, 0, 25, n => (tree.hearing = n)),
  );
  row(
    number("Memory · ticks", tree.memory, 0, 200, n => (tree.memory = n)),
    number("Checks / tick", tree.budget, 1, 8, n => (tree.budget = n)),
  );
  row(
    ...tree.factions.map((f, i) =>
      choice("Player " + (i + 1), f, ["red", "blue"] as const, n => (tree.factions[i] = n)),
    ),
  );
  row(
    number("Red attitude", tree.red, -10, 10, n => (tree.red = n)),
    number("Blue attitude", tree.blue, -10, 10, n => (tree.blue = n)),
  );
  const hint = document.createElement("p");
  hint.textContent = "Negative scores mean hostile. Positive scores mean friendly. First match wins.";
  panel.append(hint);
  const { branches } = tree;
  branches.forEach((b, i) => {
    const heading = document.createElement("strong");
    heading.textContent = "Branch " + (i + 1);
    row(
      heading,
      button("Up", !i, () => {
        branches.splice(i, 1);
        branches.splice(i - 1, 0, b);
      }),
      button("Delete", branches.length === 1, () => branches.splice(i, 1)),
    );
    row(
      choice("Sense", b.sense, ["sight", "hearing", "memory"] as const, n => (b.sense = n)),
      choice(
        "Attitude",
        b.attitude,
        ["any", "friendly", "neutral", "hostile"] as const,
        n => (b.attitude = n),
      ),
    );
    row(
      choice("Action", b.action, ["follow", "wait", "patrol"] as const, n => (b.action = n)),
      number("Score change", b.change, -10, 10, n => (b.change = n)),
    );
  });
  row(
    button("＋ Branch", branches.length >= 8, () =>
      branches.push({ sense: "sight", attitude: "any", action: "wait", change: 0 }),
    ),
  );
}
