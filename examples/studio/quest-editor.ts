import type { Level } from "../../src/level3d.ts";
import { crossroads } from "./sample.ts";

export function editQuest(dialog: HTMLDialogElement, level: Level, save: (next: Level) => void) {
  let draft = structuredClone(level.quest ?? crossroads);
  function node<K extends keyof HTMLElementTagNameMap>(tag: K, text = "") {
    const el = document.createElement(tag);
    el.textContent = text;
    return el;
  }
  function button(text: string, click: () => void) {
    const b = node("button", text);
    b.onclick = click;
    return b;
  }
  function field(name: string, value: string, change: (value: string) => void, options?: string[]) {
    const label = node("label", name);
    const input = options ? node("select") : node("input");
    for (const option of options ?? []) input.append(new Option(option || "No prerequisite", option));
    input.value = value;
    input.oninput = () => change(input.value);
    label.append(input);
    return label;
  }
  const message = node("span");
  message.role = "alert";
  function apply(remove = false) {
    try {
      const next = { ...level };
      if (remove) delete next.quest;
      else next.quest = draft;
      save(next);
      dialog.close();
    } catch (e) {
      message.textContent = e instanceof Error ? e.message : "Check the quest fields.";
    }
  }
  function render() {
    const header = node("div");
    header.className = "row";
    header.append(
      node("strong", "Quest editor"),
      button("Load sample", () => {
        draft = structuredClone(crossroads);
        render();
      }),
      field(
        "Progress",
        draft.scope,
        v => {
          draft.scope = v === "shared" ? "shared" : "individual";
        },
        ["individual", "shared"],
      ),
    );
    const body = node("div");
    body.className = "branches";
    body.append(
      field("First objective", draft.objective, v => (draft.objective = v)),
      node(
        "p",
        "Use start or a branch ID as the parent. A prerequisite unlocks the choice when its rule variable is true or nonzero.",
      ),
    );
    for (const [i, b] of draft.branches.entries()) {
      const group = node("fieldset");
      group.append(
        node("legend", "Branch " + (i + 1)),
        field("ID", b.id, v => (b.id = v)),
        field("Parent", b.from, v => (b.from = v)),
        field("Choice", b.choice, v => (b.choice = v)),
        field("Prerequisite", b.when, v => (b.when = v), [
          "",
          ...(level.rules?.variables.map(v => v.name) ?? []),
        ]),
        field("Next objective or ending", b.objective, v => (b.objective = v)),
        field("Reward", b.reward, v => (b.reward = v)),
        button("Delete", () => {
          draft.branches.splice(i, 1);
          render();
        }),
      );
      body.append(group);
    }
    const add = button("Add branch", () => {
      let n = 1;
      while (draft.branches.some(b => b.id === "path" + n)) n++;
      draft.branches.push({ id: "path" + n, from: "start", when: "", choice: "", objective: "", reward: "" });
      render();
      dialog.querySelector<HTMLInputElement>("fieldset:last-child input")?.focus();
    });
    add.disabled = draft.branches.length >= 32;
    const footer = node("div");
    footer.className = "row";
    const submit = button("Apply quest", () => apply());
    submit.className = "primary";
    message.textContent = "";
    footer.append(
      add,
      ...(level.quest ? [button("Remove quest", () => apply(true))] : []),
      message,
      button("Cancel", () => dialog.close()),
      submit,
    );
    dialog.replaceChildren(header, body, footer);
  }
  render();
  dialog.showModal();
}
