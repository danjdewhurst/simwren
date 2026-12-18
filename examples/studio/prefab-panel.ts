import type { Cell, Placement } from "../../src/level3d.ts";
import { selection, type editPrefab } from "./prefabs.ts";
import type { Workspace } from "./workspace.ts";

type Edit = Parameters<typeof editPrefab>[2];
export function prefabPanel(
  el: <T extends HTMLElement = HTMLElement>(id: string) => T,
  apply: (edit: Edit) => void,
  place: () => void,
  read: () => Placement | undefined,
) {
  const list = el<HTMLSelectElement>("prefabList");
  const name = el<HTMLInputElement>("prefabName");
  const independent = () => el<HTMLSelectElement>("wiring").value === "free";
  let initial: Placement | undefined;
  function properties(action: "update" | "override") {
    const current = read();
    if (!initial || !current) return;
    const changes: Partial<Placement> = {};
    for (const key of new Set([...Object.keys(initial), ...Object.keys(current)] as (keyof Placement)[])) {
      if (key !== "group" && initial[key] !== current[key]) Object.assign(changes, { [key]: current[key] });
    }
    if (Object.keys(changes).length) apply({ action, changes });
  }
  el("savePrefab").onclick = () => apply({ action: "save", name: name.value.trim() });
  el("placePrefab").onclick = place;
  el("detach").onclick = () => apply({ action: "detach" });
  el("resetMember").onclick = () => apply({ action: "reset" });
  el("updatePrefab").onclick = () => properties("update");
  return {
    independent,
    override: () => properties("override"),
    placement: (): Edit => ({ action: "place", name: list.value, independent: independent() }),
    show(workspace: Workspace, cell: Cell | undefined, placing: boolean) {
      const { link, index } = selection(workspace, cell);
      const library = workspace.project.prefabs ?? [];
      const previous = list.value;
      list.replaceChildren(...library.map(p => new Option(p.name, p.name)));
      if (library.some(p => p.name === previous)) list.value = previous;
      el("prefabLibrary").hidden = !library.length;
      el("placePrefab").setAttribute("aria-pressed", String(placing));
      el("createPrefab").hidden = !!link;
      el("linked").hidden = !link;
      el("updatePrefab").hidden = !link;
      el<HTMLInputElement>("group").disabled = !!link;
      el("saveObject").textContent = link ? "Apply override" : "Apply to object";
      initial = link ? read() : undefined;
      if (link) {
        const keys = link.overrides[index] ?? [];
        el("prefabInfo").textContent =
          link.name + " · " + (keys.length ? "Overrides: " + keys.join(", ") : "No overrides");
        el<HTMLButtonElement>("resetMember").disabled = !keys.length;
      }
    },
  };
}
