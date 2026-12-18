import type { Level } from "../../src/level3d.ts";
import { choose, startPage } from "./panels.ts";
import { playerUI } from "./player-ui.ts";

import { starter } from "./sample.ts";

export function editPanels(dialog: HTMLDialogElement, level: Level, save: (next: Level) => void) {
  const panels = structuredClone(level.panels ?? starter);
  let index = panels.findIndex(p => p.layout === "Dialogue");
  if (index < 0) index = 0;
  let personal = startPage();
  function node<K extends keyof HTMLElementTagNameMap>(tag: K, text = "", className = "") {
    const el = document.createElement(tag);
    el.textContent = text;
    el.className = className;
    return el;
  }
  function button(text: string, run: () => void) {
    const el = node("button", text);
    el.onclick = run;
    return el;
  }
  function row(...children: HTMLElement[]) {
    const el = node("div", "", "row");
    el.append(...children);
    return el;
  }
  const fields = node("div", "", "fields");
  const screen = node("div");
  const preview = node("div", "", "preview");
  const alert = node("span");
  alert.role = "alert";
  const draw = playerUI(screen, ({ panel, button }) => {
    const action = panels[panel]?.buttons[button];
    if (action) personal = choose(personal, action);
    update();
  });
  const rules = level.rules;
  function update() {
    draw("preview", panels, {
      personal,
      collected: [],
      custom: rules
        ? {
            variables: Object.fromEntries(rules.variables.map(v => [v.name, v.initial])),
            channels: {},
            lost: false,
          }
        : undefined,
    });
  }
  const desktop = button("Desktop", () => size(false));
  const phone = button("Phone", () => size(true));
  function size(small: boolean) {
    desktop.ariaPressed = String(!small);
    phone.ariaPressed = String(small);
    screen.style.width = small ? "min(360px,100%)" : "480px";
  }
  size(false);
  preview.append(
    row(
      node("b", "Live preview"),
      node("span", "", "space"),
      desktop,
      phone,
      button("Reset", () => {
        personal = startPage();
        update();
      }),
    ),
    screen,
    node("p", "Test the buttons here. Playtest uses live game values."),
  );
  const bindings = ["gems", "page", "item", ...(rules?.variables.map(v => "rule." + v.name) ?? [])];
  function field(label: string, value: string, set: (value: string) => void, options?: string[], max = 32) {
    const wrap = node("label", label);
    const input = options ? node("select") : node("input");
    if (input instanceof HTMLSelectElement)
      for (const name of options ?? []) input.add(new Option(name || "Always", name));
    else input.maxLength = max;
    input.value = value;
    input.oninput = () => {
      set(input.value);
      update();
    };
    wrap.append(input);
    return wrap;
  }
  function edit() {
    fields.replaceChildren();
    const panel = panels[index];
    const list = node("select");
    list.ariaLabel = "Panel";
    for (const [i, p] of panels.entries()) list.add(new Option(i + 1 + " · " + p.layout, String(i)));
    list.value = String(index);
    list.onchange = () => {
      index = list.selectedIndex;
      edit();
      fields.querySelector("select")?.focus();
    };
    const add = button("Add panel", () => {
      index = panels.push({ layout: "Menu", text: "New menu", page: "start", when: "", buttons: [] }) - 1;
      edit();
    });
    add.disabled = panels.length >= 12;
    fields.append(
      row(
        add,
        button("Remove panel", () => {
          panels.splice(index, 1);
          index = 0;
          edit();
        }),
      ),
    );
    if (!panel) {
      fields.append(node("p", "Apply to remove the player interface."));
      update();
      return;
    }
    personal.page = panel.page || "start";
    if (panel.when === "item" && !personal.item) personal.item = "Sample item";
    fields.prepend(list);
    fields.append(
      field(
        "Layout",
        panel.layout,
        v => {
          panel.layout = v as typeof panel.layout;
          const option = list.options[index];
          if (option) option.text = index + 1 + " · " + v;
        },
        ["Menu", "HUD", "Dialogue", "Inventory"],
      ),
      field("Text", panel.text, v => (panel.text = v), undefined, 180),
      node("p", "Insert " + bindings.map(v => "{" + v + "}").join(", ") + "."),
      row(
        field("Page", panel.page, v => {
          panel.page = v;
          personal.page = v || "start";
        }),
        field("Show when set", panel.when, v => (panel.when = v), ["", ...bindings]),
      ),
      node("p", "Players enter at start. Leave Page empty for all pages."),
    );
    panel.buttons.forEach((b, i) => {
      const group = node("fieldset");
      group.append(
        node("legend", "Action " + (i + 1)),
        field("Button label", b.label, v => (b.label = v), undefined, 48),
        row(
          field("Go to page", b.page, v => (b.page = v)),
          field("Give item", b.item, v => (b.item = v)),
        ),
        button("Remove action", () => {
          panel.buttons.splice(i, 1);
          edit();
        }),
      );
      fields.append(group);
    });
    const action = button("Add action", () => {
      panel.buttons.push({ label: "Continue", page: "start", item: "" });
      edit();
    });
    action.disabled = panel.buttons.length >= 4;
    fields.append(action);
    update();
  }
  const apply = button("Apply", () => {
    const next = { ...level };
    if (panels.length) next.panels = panels;
    else delete next.panels;
    try {
      save(next);
      dialog.close();
    } catch (error) {
      alert.textContent = String(error);
    }
  });
  apply.className = "primary";
  const design = node("div", "", "design");
  design.append(fields, preview);
  const bar = row(
    node("strong", "Player interface"),
    node("span", "", "space"),
    button("Load sample", () => {
      panels.splice(0, panels.length, ...structuredClone(starter));
      index = 3;
      personal = startPage();
      edit();
    }),
  );
  bar.classList.add("bar");
  const footer = row(
    alert,
    button("Cancel", () => dialog.close()),
    apply,
  );
  footer.classList.add("bar");
  dialog.replaceChildren(bar, design, footer);
  edit();
  dialog.showModal();
}
