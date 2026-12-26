import { join } from "./shared.ts";
import { enableUsage } from "./model-usage.ts";
import { reviewAsset } from "./asset-review.ts";
import { editQuest } from "./quest-editor.ts";
import { generateLayout } from "../../src/layout.ts";
import { defaultTree, showTree } from "./behaviour-panel.ts";
import { appearancePanel } from "./appearance-panel.ts";
import { navigation } from "./navigation.ts";
import { prefabPanel } from "./prefab-panel.ts";
import { selection, editPrefab } from "./prefabs.ts";
import { type Cell, compileLevel, importOBJ, type Level } from "../../src/level3d.ts";
import { parseProject, type Project, readProject } from "../../src/project3d.ts";
import { archive } from "./archive.ts";
import { sourceKey } from "./drafts.ts";
import { editorViewport, importGLTF } from "./editor.ts";
import type { analyseRoutes } from "./routes.ts";
import { editPanels } from "./panel-editor.ts";
import { editRules } from "./rules.ts";
import { brush, type BrushSize, brushSizes, line, paint, terrainTools } from "./terrain.ts";
import { transform } from "./transform.ts";
import { editLevel, editProject, exportStandalone, openWorkspace } from "./workspace.ts";
import { el, input, same, select, notice, fail } from "./editor-ui.ts";
import { editorSession, SubmitError } from "./editor-session.ts";
import { bindInspector } from "./object-inspector.ts";
import { bindPlaytest } from "./play-session.ts";

const icons = new Map([
  [
    "pine",
    '<path fill="#825634" d="M22 24h6v19h-6z"/><path fill="#195746" d="m25 9 17 26H8z"/><path fill="#27815c" d="m25 5 14 22H11z"/><path fill="#57a76d" d="m25 1 10 18H15z"/>',
  ],
  [
    "oak",
    '<path stroke="#8d5e37" stroke-width="5" d="M25 42V17"/><circle fill="#569441" cx="17" cy="21" r="12"/><circle fill="#81ad36" cx="32" cy="20" r="13"/><circle fill="#a2cc50" cx="23" cy="13" r="11"/>',
  ],
  [
    "crate",
    '<path fill="#a46035" d="m7 12 18-9 18 9v22l-18 9-18-9z"/><path fill="#eca958" d="m7 12 18-9 18 9-18 9z"/><path stroke="#ecaf6b" stroke-width="3" d="M8 14l16 26m2 0 16-26M25 20v22"/>',
  ],
  [
    "rock",
    '<path fill="#708494" d="m3 29 9-17 20-6 14 15-3 14-23 4z"/><path fill="#aabac2" d="m3 29 9-17 20-6-7 19z"/><path fill="#899ba7" d="m32 6 14 15-21 4z"/>',
  ],
  [
    "Gem",
    '<path fill="#ee8a18" d="m25 2 14 18-14 23-14-23z"/><path fill="#ffca26" d="m25 2 14 18H11z"/><path fill="#ffe690" d="M25 2v18H11z"/>',
  ],
  [
    "Spawn",
    '<path stroke="#594738" stroke-width="3" d="M15 4v37"/><path fill="#d65738" d="m16 4 25 8-25 9z"/>',
  ],
]);
function tile(id: string, label: string, tool: string) {
  const button = document.createElement("button");
  button.dataset.tool = tool;
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 50 45");
  svg.innerHTML =
    icons.get(id) ??
    '<path fill="#588bb2" d="m25 3 20 10v20L25 43 5 33V13z"/><path fill="#96c4df" d="m25 3 20 10-20 10L5 13z"/>';
  const title = document.createElement("span");
  title.textContent = label;
  button.append(svg, title);
  return button;
}

async function start() {
  const token = new URLSearchParams(location.hash.slice(1)).get("share");
  const shared = token === null ? undefined : await join(token, el);
  const session = await editorSession(shared, {
    resetTools,
    refreshAppearance,
  });
  const { record, commit } = session;
  let selected: Cell | undefined;
  let tool = "select";
  let assetId = session.level.assets[0]?.id;
  const canvas = document.querySelector("canvas");
  if (!canvas) throw new Error("Missing canvas");
  let brushSize: BrushSize = 3;
  const terrainTool = () => terrainTools.find(name => name === tool);
  let stroke: { cells: Map<string, Cell>; level: number } | undefined;
  const viewport = editorViewport(canvas, pick, drag, {
    cells: cell => (terrainTool() && !playtest.active ? brush(cell, brushSize) : undefined),
    paint(from, to) {
      const active = terrainTool();
      if (!active) return;
      if (!stroke) {
        stroke = { cells: new Map(), level: session.level.heights[from.z]?.[from.x] ?? 0 };
        viewport.warn([]);
      }
      const { cells } = stroke;
      const before = cells.size;
      for (const centre of line(from, to))
        for (const cell of brush(centre, brushSize)) cells.set(cell.x + "," + cell.z, cell);
      if (cells.size > before)
        viewport.sculpt(paint(session.level.heights, cells.values(), active, stroke.level));
    },
    finish: finishStroke,
    cancel() {
      stroke = undefined;
      viewport.sculpt();
      notice("Stroke cancelled");
    },
  });
  /** Save the stroke as one edit. A refused stroke leaves the level as it was. */
  function finishStroke() {
    const active = terrainTool();
    if (!stroke || !active) return;
    const { cells, level } = stroke;
    stroke = undefined;
    const { heights } = session.level;
    const next = paint(heights, cells.values(), active, level);
    if (next.every((row, z) => row.every((height, x) => height === heights[z]?.[x]))) {
      viewport.sculpt();
      notice("Terrain unchanged · Heights stay from 0 to 3 m");
      return;
    }
    const draft = { ...structuredClone(session.level), heights: next };
    try {
      commit(draft, "Terrain updated");
      refresh();
    } catch (error) {
      viewport.sculpt();
      fail(error);
      const bad = blocked(draft, error);
      if (bad) viewport.warn([bad]);
    }
  }
  /** Find the item that the validator names. */
  function blocked(draft: Level, error: unknown): Cell | undefined {
    const message = error instanceof Error ? error.message : "";
    const [, list, index] = /(spawns|gems|objects|placements)\[(\d+)\]/.exec(message) ?? [];
    if (list) return draft[list === "placements" ? "objects" : (list as "spawns")][Number(index)];
    if (/NPC/.test(message)) return draft.npc;
    if (!/exit/.test(message)) return;
    const exits = session.workspace.project.levels.find(l => l.id === session.workspace.active)?.exits;
    return exits?.find(({ x, z }) => {
      const at = (u: number, v: number) => draft.heights[v]?.[u] ?? 0;
      return Math.hypot(at(x + 1, z) - at(x, z), at(x, z + 1) - at(x, z)) > 0.75;
    });
  }
  function setBrush(size: BrushSize) {
    brushSize = size;
    for (const button of document.querySelectorAll<HTMLButtonElement>("[data-brush]"))
      button.setAttribute("aria-pressed", String(Number(button.dataset.brush) === size));
    viewport.resize();
  }
  for (const size of brushSizes) el("brush" + size).onclick = () => setBrush(size);
  el("special").append(
    tile("Gem", "Gem", "gem"),
    tile("Spawn", "Spawn 1", "spawn0"),
    tile("Spawn", "Spawn 2", "spawn1"),
  );
  const { inspect, readObject, pending } = bindInspector(
    () => ({ level: session.level, selected }),
    cell => {
      tool = "select";
      pick(cell);
    },
  );
  const panel = prefabPanel(
    el,
    edit => {
      if (!selected) return;
      // Override and update save the open fields. Reset discards them on purpose.
      if ((edit.action === "save" || edit.action === "detach") && keepObject() === undefined) return;
      try {
        record(editPrefab(session.workspace, selected, edit), "Prefab " + edit.action + " complete");
        tool = "select";
        refresh();
      } catch (error) {
        failure = error;
        fail(error);
      }
    },
    () => {
      if (keepObject() === undefined) return;
      tool = "prefab";
      selected = undefined;
      assetId = undefined;
      refresh();
    },
    readObject,
  );
  function change(from: Cell, to: Cell, action: "rotate" | "move" | "duplicate") {
    if (keepObject() === undefined) return;
    try {
      const draft = structuredClone(session.level);
      if (action === "duplicate" && selection(session.workspace, from).link) {
        record(
          editPrefab(session.workspace, from, { action, to, independent: panel.independent() }),
          "Instance duplicated",
        );
      } else {
        transform(draft, from, to, action);
        commit(draft, "Transform applied");
      }
      selected = to;
      tool = "select";
      assetId = session.level.objects.find(p => same(p, to))?.asset;
      refresh();
    } catch (error) {
      fail(error);
    }
  }
  function drag(from: Cell, to: Cell) {
    if (playtest.active || tool !== "select") return false;
    change(from, to, "move");
    return true;
  }
  el("rotate").onclick = () => {
    if (selected) change(selected, selected, "rotate");
  };
  el("duplicate").onclick = () => {
    if (!selected || keepObject() === undefined) return;
    tool = "duplicate";
    refresh();
    notice("Choose an empty destination for the copy");
  };
  /**
   * Apply an open Inspector change before the selection goes. Return the start of the next message,
   * or undefined if the change is invalid. The next attempt then discards it.
   */
  let refused = false;
  // The button that warned about the open change. The change itself can still be valid.
  let warned = "";
  let failure: unknown;
  el("instance").addEventListener("input", () => {
    refused = false;
    warned = "";
    // A file or hosted project that still loads must not replace the open fields.
    session.invalidate();
  });
  function keepObject() {
    if (shared?.viewer || !pending()) return "";
    if (refused) return "Object change discarded · ";
    const before = session.revision;
    const active = tool;
    failure = undefined;
    saveObject();
    tool = active;
    if (session.revision !== before) return "Object updated · ";
    if (failure instanceof SubmitError) {
      notice(failure.message + " The object change is still open. Try again, or restore the field.", true);
      return;
    }
    refused = true;
    notice(el("notice").textContent + " Fix it, or repeat the action to discard the change.", true);
  }
  /** Undo and the project buttons would save a change only to replace it, so warn once and then discard. */
  function mayDiscard(id: string) {
    if (shared?.viewer || !pending() || refused || warned === id) return true;
    warned = id;
    notice("The object change is not applied. Apply it, or repeat the action to discard it.", true);
    return false;
  }
  for (const id of ["undo", "redo", "recover", "reset", "latest"])
    el(id).addEventListener(
      "click",
      event => {
        // Shared history answers later, so do not wait for the new project.
        viewport.cancel();
        const step = id === "undo" || id === "redo";
        if (step && !session.replacesFields(id)) return;
        if (!mayDiscard(id)) event.stopImmediatePropagation();
        // An open field would hold back the answer of the host.
        else if (shared && step) refresh();
      },
      { capture: true },
    );
  el("otherDrafts").onclick = () => {
    if (keepObject() !== undefined) session.listDrafts();
  };
  el("saveObject").onclick = saveObject;
  function saveObject() {
    if (selection(session.workspace, selected).link) return panel.override();
    const obj = readObject();
    if (!obj) return;
    const draft = structuredClone(session.level);
    draft.objects[draft.objects.findIndex(p => same(p, obj))] = obj;
    try {
      commit(draft, "Object updated");
      tool = "select";
      refresh();
    } catch (error) {
      failure = error;
      fail(error);
    }
  }
  function refreshLevels() {
    const { project, active } = session.workspace;
    const { levels, start } = project;
    const index = levels.findIndex(l => l.id === active);
    el("levelCount").textContent = "Levels · " + levels.length;
    el("levels").replaceChildren(
      ...levels.map((l, i) => {
        const tab = document.createElement("button");
        tab.dataset.level = l.id;
        tab.setAttribute("aria-pressed", String(l.id === active));
        const number = document.createElement("b");
        number.textContent = String(i + 1).padStart(2, "0");
        const title = document.createElement("span");
        title.textContent = l.name;
        tab.append(number, title);
        tab.title = l.name;
        if (l.id === start) {
          const star = document.createElement("i");
          star.textContent = "★";
          star.setAttribute("aria-label", "Start level");
          tab.append(star);
        }
        tab.onclick = () => {
          if (playtest.active || session.workspace.active === l.id) return;
          const saved = keepObject();
          if (saved === undefined) return;
          session.selectLevel(l.id);
          notice(saved + "Active level · " + l.name);
        };
        return tab;
      }),
    );
    el("levels")
      .querySelector('button[aria-pressed="true"]')
      ?.scrollIntoView({ inline: "nearest", block: "nearest" });
    const disable = (key: string, value: boolean) => {
      el<HTMLButtonElement>(key).disabled = value;
    };
    disable("earlier", index === 0);
    disable("later", index === levels.length - 1);
    disable("deleteLevel", levels.length === 1);
    disable("startLevel", start === active);
    disable("generate", levels.length >= 16);
    disable("copyLevel", levels.length >= 16);
    disable("new", levels.length >= 16);
  }
  let routeWorker: Worker | undefined;
  function cancelRoutes() {
    routeWorker?.terminate();
    routeWorker = undefined;
    el("routeReport").hidden = true;
  }
  function showExits() {
    const { project, active } = session.workspace;
    const cell = selected;
    el("exitPanel").hidden = !cell || project.levels.length < 2;
    if (!cell) return;
    const exit = project.levels.find(l => l.id === active)?.exits?.find(e => same(e, cell));
    const target = select("destination");
    target.replaceChildren(
      ...project.levels.flatMap((l, i) =>
        l.id === active ? [] : [new Option(i + 1 + " · " + l.name, l.id)],
      ),
    );
    if (exit) target.value = exit.destination;
    select("arrival").value = String(exit?.spawn ?? 0);
    select("condition").value = exit?.condition ?? "complete";
    el("setExit").textContent = exit ? "Update exit" : "Add exit";
    el("removeExit").hidden = !exit;
  }
  function editExit(remove: boolean) {
    const cell = selected;
    if (!cell) return;
    // Read the fields first. An applied object change refreshes them.
    const exit = {
      x: cell.x,
      z: cell.z,
      condition: select("condition").value === "touch" ? ("touch" as const) : ("complete" as const),
      destination: select("destination").value,
      spawn: select("arrival").value === "1" ? (1 as const) : (0 as const),
    };
    if (keepObject() === undefined) return;
    const { project, active } = session.workspace;
    const levels = project.levels.map(l => {
      if (l.id !== active) return l;
      const exits = l.exits?.filter(e => !same(e, cell)) ?? [];
      if (!remove) exits.push(exit);
      return { ...l, exits };
    });
    try {
      record(
        { project: parseProject({ ...project, levels }), active },
        remove ? "Exit removed" : "Team exit saved",
      );
      refresh();
    } catch (error) {
      fail(error);
    }
  }
  el("setExit").onclick = () => editExit(false);
  el("removeExit").onclick = () => editExit(true);
  const showAppearance = appearancePanel((appearance, calendar) => {
    try {
      const next = { ...session.level };
      if (calendar) next.environment = calendar;
      else delete next.environment;
      if (appearance) next.appearance = appearance;
      else delete next.appearance;
      commit(next, "Scene appearance updated");
      session.preserveInspector();
      refreshAppearance();
    } catch (error) {
      showAppearance(session.level.appearance, session.level.environment);
      fail(error);
    }
  });
  function refreshAppearance() {
    showAppearance(session.level.appearance, session.level.environment);
    cancelRoutes();
    session.historyButtons();
    viewport.show(
      session.level,
      selected,
      session.workspace.project.levels.find(l => l.id === session.workspace.active)?.exits,
      showNpc(),
    );
  }
  function editNpc(change: (draft: Level, npc: NonNullable<Level["npc"]>) => void) {
    if (keepObject() === undefined) {
      select("behaviour").value = session.level.npc?.behaviour ?? "idle";
      return;
    }
    const draft = structuredClone(session.level);
    if (!draft.npc) return;
    change(draft, draft.npc);
    try {
      commit(draft, "NPC updated");
      tool = "select";
      refresh();
    } catch (error) {
      select("behaviour").value = session.level.npc?.behaviour ?? "idle";
      fail(error);
    }
  }
  select("behaviour").onchange = () => {
    const mode = select("behaviour").value;
    editNpc((_, npc) => {
      if (mode === "tree") {
        npc.behaviour = mode;
        npc.tree ??= defaultTree();
      }
      if (mode === "idle" || mode === "patrol" || mode === "chase") npc.behaviour = mode;
    });
  };
  el("removeNpc").onclick = () =>
    editNpc(draft => {
      delete draft.npc;
    });
  function showNpc() {
    const npc = session.level.npc;
    el("npcPanel").hidden = !npc;
    if (!npc) return [];
    el("npcTitle").textContent = "NPC · X " + npc.x + " Z " + npc.z;
    select("behaviour").value = npc.behaviour;
    showTree(el("tree"), npc.behaviour === "tree" ? npc.tree : undefined, tree => {
      if (!session.level.npc) return false;
      try {
        commit({ ...session.level, npc: { ...session.level.npc, tree } }, "NPC updated");
      } catch (error) {
        fail(error);
        return false;
      }
      session.preserveInspector();
      cancelRoutes();
      viewport.warn([]);
      el<HTMLButtonElement>("undo").disabled = false;
      el<HTMLButtonElement>("redo").disabled = true;
      shared?.buttons();
      return true;
    });
    el("patrol").hidden = npc.behaviour !== "patrol" && npc.behaviour !== "tree";
    if (el("patrol").hidden) return [];
    const segments = navigation(compileLevel(session.level), session.level.objects, npc).preview();
    el("stops").replaceChildren(
      ...npc.waypoints.map((p, i) => {
        const button = document.createElement("button");
        const row = document.createElement("div");
        row.className = "row";
        const move = document.createElement("button");
        move.dataset.tool = "stop:" + i;
        move.setAttribute("aria-pressed", String(tool === move.dataset.tool));
        move.textContent = i + 1 + " · X " + p.x + " Z " + p.z;
        move.title = "Move waypoint " + (i + 1);
        button.textContent = "×";
        button.setAttribute("aria-label", "Remove waypoint " + (i + 1));
        button.title = "Remove waypoint " + (i + 1);
        button.onclick = () =>
          editNpc((_, n) => {
            n.waypoints.splice(i, 1);
          });
        row.append(move, button);
        return row;
      }),
    );
    const blocked = segments.flatMap((s, i) =>
      s.path.length ? [] : [i === npc.waypoints.length ? "home" : String(i + 1)],
    );
    el("routeStatus").textContent = blocked.length
      ? "Unreachable in red · " + blocked.join(", ")
      : npc.waypoints.length
        ? "Loop clear · doors closed"
        : "Choose Waypoint, then click the map.";
    return segments;
  }
  let usage: ReturnType<typeof enableUsage> | undefined;
  function showUsage() {
    const report = el("usageReport");
    el("usage").setAttribute("aria-pressed", String(!!usage));
    report.hidden = !usage;
    report.textContent =
      usage?.run({
        models: session.level.assets.length,
        placements: session.level.objects.map(object => object.asset),
      }) ?? "";
  }
  el("usage").onclick = () => {
    if (usage) {
      usage.unload();
      usage = undefined;
    } else usage = enableUsage();
    showUsage();
  };

  /** The fields that wait for a button. A restored value is not a change. */
  const openFields = (panels = "#instance, #properties, #exitPanel") =>
    Array.from(document.querySelectorAll<HTMLInputElement>(`:is(${panels}) :is(input, select)`)).filter(
      field => shownFields.get(field) !== content(field),
    );
  const content = (field: HTMLInputElement) => (field.type === "checkbox" ? field.checked : field.value);
  const shownFields = new Map<HTMLInputElement, string | boolean>();
  // The field with text that no change event has committed yet.
  let typing: HTMLInputElement | undefined;
  document.addEventListener("input", ({ target }) => {
    if (target instanceof HTMLInputElement && target.type !== "checkbox") typing = target;
  });
  document.addEventListener("change", () => {
    typing = undefined;
  });
  /** Keep the tool and selection of this author, except for what the other author removed. */
  function receive(project: Project) {
    const { active } = session.workspace;
    const item = () =>
      selected &&
      JSON.stringify([
        session.level.objects.find(p => same(p, selected as Cell))?.asset,
        session.level.gems.some(p => same(p, selected as Cell)),
        session.level.spawns.findIndex(p => same(p, selected as Cell)),
      ]);
    const before = item();
    const present = project.levels.some(l => l.id === active);
    session.activate({ project, active: present ? active : project.start });
    if (!present) return resetTools();
    const { assets, npc } = session.level;
    if (before !== item()) {
      selected = undefined;
      assetId = undefined;
      if (tool === "move" || tool === "duplicate") tool = "select";
    }
    if (assetId && !assets.some(a => a.id === assetId)) assetId = undefined;
    const usable = tool.startsWith("asset:")
      ? !!assetId
      : tool.startsWith("stop:")
        ? !!npc?.waypoints[Number(tool.slice(5))]
        : tool === "waypoint"
          ? !!npc
          : tool !== "prefab" || project.prefabs?.some(p => p.name === select("prefabList").value);
    if (!usable) tool = "select";
    refresh();
  }
  function refresh() {
    refused = false;
    warned = "";
    typing = undefined;
    showUsage();
    showAppearance(session.level.appearance, session.level.environment);
    cancelRoutes();
    showExits();
    refreshLevels();
    input("name").value = session.level.name;
    el("assets").replaceChildren(
      ...session.level.assets.map(a => tile(a.id, a.id[0]?.toUpperCase() + a.id.slice(1), "asset:" + a.id)),
    );
    for (const button of document.querySelectorAll<HTMLButtonElement>("[data-tool]"))
      button.setAttribute("aria-pressed", String(button.dataset.tool === tool));
    const asset = session.level.assets.find(a => a.id === assetId);
    inspect(selected);
    panel.show(session.workspace, selected, tool === "prefab");
    el("properties").hidden = !asset;
    const colorLabel = input("color").parentElement;
    if (colorLabel) colorLabel.hidden = !!asset?.gltf;
    const position = selected ? " · X " + selected.x + "  Z " + selected.z : "";
    const cell = selected;
    const marker = cell && session.level.spawns.findIndex(p => same(p, cell));
    el("selection").textContent =
      (asset?.id ??
        (marker !== undefined && marker >= 0
          ? "Spawn " + (marker + 1)
          : cell && session.level.gems.some(p => same(p, cell))
            ? "Gem"
            : "Terrain")) + position;
    if (asset) {
      for (const key of ["width", "depth", "height", "color"] as const) input(key).value = String(asset[key]);
      el<HTMLButtonElement>("remove").disabled =
        session.workspace.project.prefabs?.some(t => t.objects.some(o => o.asset === asset.id)) ||
        session.workspace.project.levels.some(l => l.objects.some(p => p.asset === asset.id));
    }
    el("stats").replaceChildren();
    for (const [label, value] of [
      ["Objects", session.level.objects.length],
      ["Gems", session.level.gems.length],
      ["Player starts", 2],
      ["Models", session.level.assets.length],
    ]) {
      const dt = document.createElement("dt"),
        dd = document.createElement("dd");
      dt.textContent = String(label);
      dd.textContent = String(value);
      el("stats").append(dt, dd);
    }
    session.historyButtons();
    el("help").textContent =
      tool === "prefab"
        ? "Choose a destination for the prefab"
        : tool === "duplicate"
          ? "Choose a destination for the copy"
          : tool === "move"
            ? selected
              ? "Choose a destination"
              : "Choose an item to move"
            : tool === "select"
              ? "Select or drag an item"
              : tool === "erase"
                ? "Click an object or gem to erase it"
                : "Click the island to " +
                  (tool.startsWith("asset:")
                    ? "place " + assetId
                    : tool.startsWith("spawn")
                      ? "set a start"
                      : "place a gem");
    if (terrainTool()) el("help").textContent = "Drag to " + tool + " terrain · Esc cancels";
    if (tool.startsWith("stop:"))
      el("help").textContent = "Choose a new cell for waypoint " + (Number(tool.slice(5)) + 1);
    if (tool === "npc") el("help").textContent = "Choose a clear cell for the NPC";
    if (tool === "waypoint") el("help").textContent = "Click to add a stop · Select to finish";
    viewport.show(
      session.level,
      selected,
      session.workspace.project.levels.find(l => l.id === session.workspace.active)?.exits,
      showNpc(),
    );
    for (const field of openFields()) shownFields.set(field, content(field));
  }
  function resetTools() {
    tool = "select";
    selected = undefined;
    assetId = session.level.assets[0]?.id;
    refresh();
  }
  function pick(cell: Cell) {
    if (playtest.active) return;
    const saved = keepObject();
    if (saved === undefined) return;
    if ((tool === "move" || tool === "duplicate") && selected) return change(selected, cell, tool);
    try {
      const draft = structuredClone(session.level);
      const here = (p: Cell) => same(cell, p);
      const object = draft.objects.find(here);
      if (tool === "prefab") {
        record(editPrefab(session.workspace, cell, panel.placement()), "Prefab placed");
        selected = cell;
        assetId = session.level.objects.find(here)?.asset;
        tool = "select";
      } else if (tool === "erase" && selection(session.workspace, cell).link) {
        record(editPrefab(session.workspace, cell, { action: "erase" }), "Instance erased");
        selected = undefined;
        assetId = undefined;
      } else if (tool === "select" || (tool === "move" && !selected)) {
        if (tool === "move" && !object && !draft.gems.some(here) && !draft.spawns.some(here))
          throw new Error("Select an object, gem or start first.");
        selected = cell;
        assetId = object?.asset;
        notice(
          saved + "X " + cell.x + " · Z " + cell.z + " · Elevation " + draft.heights[cell.z]?.[cell.x] + " m",
        );
      } else {
        if (tool === "npc") {
          draft.npc = { behaviour: "patrol", waypoints: [], ...draft.npc, ...cell };
        } else if (tool.startsWith("stop:") && draft.npc) {
          draft.npc.waypoints[Number(tool.slice(5))] = cell;
        } else if (tool === "waypoint" && draft.npc) {
          draft.npc.waypoints.push(cell);
        } else if (tool === "erase") {
          if (!object && !draft.gems.some(here))
            throw new Error("Choose an object or gem. Move starts with the spawn tools.");
          draft.objects = draft.objects.filter(p => !here(p));
          draft.gems = draft.gems.filter(p => !here(p));
        } else if (tool === "gem") draft.gems.push(cell);
        else if (tool.startsWith("spawn")) draft.spawns[Number(tool.slice(-1))] = cell;
        else draft.objects.push({ ...cell, asset: tool.slice(6) });
        commit(draft, "Edit applied");
        if (tool === "npc" || tool.startsWith("stop:")) tool = "select";
        selected = tool === "erase" ? undefined : cell;

        assetId = session.level.objects.find(here)?.asset;
      }
      refresh();
    } catch (error) {
      fail(error);
    }
  }
  document.addEventListener("click", e => {
    const choice =
      e.target instanceof Element
        ? e.target.closest<HTMLButtonElement>("[data-tool]")?.dataset.tool
        : undefined;
    if (!choice || playtest.active || keepObject() === undefined) return;
    tool = choice;
    selected = undefined;
    assetId = choice.startsWith("asset:") ? choice.slice(6) : undefined;
    refresh();
  });
  // Keep the target tab in place between pointerdown, the name change and click.
  function showName(name: string) {
    const active = el("levels").querySelector<HTMLButtonElement>('button[aria-pressed="true"]');
    const title = active?.querySelector("span");
    if (active && title) {
      active.title = name;
      title.textContent = name;
    }
  }
  input("name").oninput = () => {
    session.invalidate();
    showName(input("name").value.trim() || session.level.name);
  };
  input("name").onchange = () => {
    try {
      commit({ ...session.level, name: input("name").value.trim() }, "Level renamed");
      input("name").value = session.level.name;
      showName(session.level.name);
      el<HTMLButtonElement>("undo").disabled = false;
      el<HTMLButtonElement>("redo").disabled = true;
      shared?.buttons();
    } catch (error) {
      input("name").value = session.level.name;
      showName(session.level.name);
      fail(error);
    }
  };
  el("apply").onclick = () => {
    // Read the fields first. An applied object change refreshes them.
    const [width, depth, height] = ["width", "depth", "height"].map(key => input(key).valueAsNumber);
    const color = input("color").value;
    if (keepObject() === undefined) return;
    const draft = structuredClone(session.level);
    const asset = draft.assets.find(a => a.id === assetId);
    if (!asset || width === undefined || depth === undefined || height === undefined) return;
    Object.assign(asset, { width, depth, height, color });
    try {
      commit(draft, "Model and collision boxes updated");
      refresh();
    } catch (error) {
      fail(error);
    }
  };
  el("remove").onclick = () => {
    try {
      commit(
        { ...session.level, assets: session.level.assets.filter(a => a.id !== assetId) },
        "Unused model removed",
      );
      resetTools();
    } catch (error) {
      fail(error);
    }
  };
  const layoutForm = el<HTMLDialogElement>("layoutForm");
  const landmarks = el("landmarks");
  const checked = () =>
    Array.from(landmarks.querySelectorAll<HTMLInputElement>(":checked"), item => item.value);
  el("cancelLayout").onclick = () => layoutForm.close();
  el("layouts").onclick = () => {
    if (keepObject() === undefined) return;
    const current = session.invalidate();
    const selected = landmarks.children.length ? checked() : ["pine", "oak"];
    const ids = session.level.assets.map(a => a.id);
    for (const key of ["wall", "house"]) {
      const menu = el<HTMLSelectElement>(key);
      const value = menu.value || (key === "wall" ? "rock" : "crate");
      menu.replaceChildren(...ids.map(id => new Option(id, id, false, id === value)));
    }
    landmarks.replaceChildren(
      ...ids.map(id => {
        const label = document.createElement("label");
        const box = document.createElement("input");
        box.type = "checkbox";
        box.value = id;
        box.checked = selected.includes(id);
        label.append(box, id);
        return label;
      }),
    );
    if (session.level.layoutSeed !== undefined) input("layoutSeed").value = String(session.level.layoutSeed);
    const error = el("layoutError");
    error.textContent =
      session.workspace.project.levels.length >= 16
        ? "Project full. Remove a level before you add another."
        : "";
    layoutForm.showModal();
    el("generate").onclick = () => {
      if (current !== session.revision) {
        error.textContent = "Level changed. Reopen Generate.";
        return;
      }
      const seed = input("layoutSeed").valueAsNumber;
      try {
        const start = performance.now();
        const result = generateLayout(
          {
            seed,
            rooms: input("rooms").valueAsNumber,
            plots: input("plots").valueAsNumber,
            paths: el<HTMLSelectElement>("layoutPaths").value === "tree" ? "tree" : "grid",
            wall: el<HTMLSelectElement>("wall").value,
            house: el<HTMLSelectElement>("house").value,
            landmarks: checked(),
            budget: input("budget").valueAsNumber,
          },
          session.level.assets,
        );
        const ms = performance.now() - start;
        if (!result.ok) throw new Error(result.constraint);
        record(
          editLevel(editProject(session.workspace, "new"), result.level),
          `Seed ${seed} · ${result.paths.length} paths · ${ms.toFixed(2)} ms · Playtest to explore`,
        );
        layoutForm.close();
        resetTools();
      } catch (cause) {
        error.textContent =
          "Seed " + seed + " · " + (cause instanceof Error ? cause.message : "Check layout settings.");
      }
    };
  };
  for (const action of ["new", "copyLevel", "earlier", "later", "deleteLevel", "startLevel"] as const) {
    el(action).onclick = () => {
      if (playtest.active || keepObject() === undefined) return;
      try {
        record(editProject(session.workspace, action), "Project updated · Undo to revert");
        resetTools();
      } catch (error) {
        fail(error);
      }
    };
  }
  el("grid").onclick = () => {
    const value = el("grid").getAttribute("aria-pressed") !== "true";
    el("grid").setAttribute("aria-pressed", String(value));
    viewport.grid(value);
  };
  el("fit").onclick = () => viewport.fit();
  el("in").onclick = () => viewport.zoom(1);
  el("out").onclick = () => viewport.zoom(-1);
  el("left").onclick = () => viewport.rotate(-1);
  el("right").onclick = () => viewport.rotate(1);
  /**
   * A download has the work on screen. Return a function that adds what happened to it to the notice,
   * or undefined if the open object change is invalid.
   */
  function beforeDownload() {
    // These fields have their own buttons, so a download leaves them open.
    const open = shared?.viewer
      ? []
      : openFields("#properties, #exitPanel").map(field => ({ field, value: field.value }));
    const saved = keepObject();
    // The host can refuse every edit. The author must still get a file.
    const held = saved === undefined && failure instanceof SubmitError;
    if (saved === undefined && !held) return;
    if (refused) refresh();
    for (const { field, value } of open) field.value = value;
    const missing = shared?.catchUp();
    const gaps = [
      held && "The open object change is",
      open.some(({ field }) => field.closest("#properties")) && "The open model change is",
      open.some(({ field }) => field.closest("#exitPanel")) && "The open exit change is",
      missing,
    ]
      .map(gap => (gap ? " · " + gap + " not included" : ""))
      .join("");
    return (text: string) => notice((saved ?? "") + text + gaps, !!gaps);
  }
  el("exportGame").onclick = async () => {
    const report = beforeDownload();
    if (!report) return;
    const project = session.workspace.project;
    try {
      const response = await fetch("/runtime.tar");
      if (!response.ok) throw new Error("Cannot load the game runtime. Rebuild and restart Studio.");
      download("game.tar", archive(await response.arrayBuffer(), project));
      report("Extract game.tar and run node start.mjs · See README.md");
    } catch (error) {
      fail(error);
    }
  };
  function downloadJSON(filename: string, read: () => unknown) {
    const report = beforeDownload();
    if (!report) return;
    try {
      download(filename, new Blob([JSON.stringify(read())], { type: "application/json" }));
      report("Exported " + filename + " · npm run start:studio -- " + filename);
      return true;
    } catch (error) {
      fail(error);
    }
  }
  el("export").onclick = () => downloadJSON("level.json", () => exportStandalone(session.workspace));
  el("saveProject").onclick = () => {
    if (downloadJSON("project.json", () => session.workspace.project)) session.saveCopy();
  };
  function download(filename: string, blob: Blob) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  }
  for (const [id, fileId] of [
    ["open", "json"],
    ["obj", "model"],
  ] as const) {
    const field = input(fileId);
    el(id).onclick = () => field.click();
    field.onchange = async () => {
      const file = field.files?.[0];
      field.value = "";
      if (!file || keepObject() === undefined) return;
      const current = session.revision;
      try {
        const binary = id === "obj" && /\.(glb|gltf)$/i.test(file.name);
        if (file.size > (id === "open" ? 4194304 : binary ? 2097152 : 524288))
          throw new Error("File too large. Use up to 4 MiB JSON, 2 MiB glTF or 512 KiB OBJ.");
        const bytes = new Uint8Array(await file.arrayBuffer());
        const text = binary ? "" : new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        if (playtest.active || current !== session.revision)
          throw new Error("Workspace changed. Choose the file again.");
        if (id === "open") {
          const project = readProject(text);
          const key = await sourceKey(project);
          if (playtest.active || current !== session.revision)
            throw new Error("Workspace changed. Choose the file again.");
          record(openWorkspace(project), "Level opened", key);
          resetTools();
        } else {
          const id = file.name
            .replace(/\.(obj|glb|gltf)$/i, "")
            .replace(/[^a-z0-9_-]/gi, "_")
            .slice(0, 32);
          const model = binary ? await importGLTF(bytes, id) : importOBJ(text, id, "#608cad");
          if (playtest.active || current !== session.revision)
            throw new Error("Workspace changed. Choose the file again.");
          commit(
            { ...session.level, assets: [...session.level.assets, model] },
            "Imported " + id + " · Select a cell to place it",
          );
          tool = "asset:" + id;
          assetId = id;
          selected = undefined;
          refresh();
        }
      } catch (error) {
        fail(error);
      }
    };
  }
  const review = el<HTMLDialogElement>("assetReview");
  el("generateAsset").onclick = () => {
    if (keepObject() === undefined) return;
    const current = session.invalidate();
    let index = 1;
    while (session.level.assets.some(a => a.id === "vase" + index)) index++;
    reviewAsset(review, "vase" + index, model => {
      if (playtest.active || current !== session.revision)
        throw new Error("Workspace changed. Reopen the preview.");
      commit(
        { ...session.level, assets: [...session.level.assets, model] },
        "Imported " + model.id + " · Select a cell to place it",
      );
      tool = "asset:" + model.id;
      assetId = model.id;
      selected = undefined;
      refresh();
    });
  };
  const dialog = el<HTMLDialogElement>("ruleEditor");
  const panelDialog = el<HTMLDialogElement>("panelEditor");
  const questDialog = el<HTMLDialogElement>("questEditor");
  el("quests").onclick = () => {
    if (keepObject() === undefined) return;
    const current = session.invalidate();
    editQuest(questDialog, session.level, next => {
      if (current !== session.revision) throw new Error("Level changed. Reopen Quests.");
      commit(next, "Quest updated");
      refresh();
    });
  };
  el("interface").onclick = () => {
    if (keepObject() === undefined) return;
    const current = session.invalidate();
    editPanels(panelDialog, session.level, next => {
      if (current !== session.revision) throw new Error("Level changed. Reopen Player UI.");
      commit(next, "Player interface updated");
      refresh();
    });
  };
  el("routes").onclick = () => {
    if (playtest.active) return;
    cancelRoutes();
    const report = el("routeReport");
    const worker = new Worker("/route-worker.js", { type: "module" });
    routeWorker = worker;
    report.textContent = "Checking routes…";
    report.hidden = false;
    worker.onerror = () => {
      if (routeWorker !== worker) return;
      cancelRoutes();
      fail(new Error("Could not check routes. Reload Studio and try again."));
    };
    worker.onmessage = ({ data: result }: MessageEvent<ReturnType<typeof analyseRoutes>>) => {
      if (routeWorker !== worker) return;
      cancelRoutes();
      const cells = new Map<string, Cell>();
      const lines = [result.reason ?? "Routes · " + result.status];
      for (const [i, r] of result.routes.entries()) {
        lines.push((i === 2 ? "Co-op" : "Spawn " + (i + 1)) + " · " + r.status);
        const mark = (cell: Cell) => {
          const key = cell.x + ", " + cell.z;
          cells.set(key, cell);
          return key;
        };
        for (const door of r.locks)
          lines.push("Locked door · channel " + (door.channel ?? 1) + " at " + mark(door));
        for (const cell of r.blocked ?? []) lines.push("Blocked · " + mark(cell));
        if (r.trap) lines.push("Softlock · spent win event at " + r.trap.cells.map(mark).join(" / "));
      }
      if (result.routes.some(r => r.status === "unknown")) lines.push("No proof within search limits");
      report.textContent = lines.join("\n");
      report.hidden = false;
      viewport.warn([...cells.values()]);
    };
    worker.postMessage({ ...session.workspace.project, start: session.workspace.active });
  };
  el("rules").onclick = () => {
    if (keepObject() === undefined) return;
    // Invalidate earlier imports and resets before they can replace the draft source.
    const current = session.invalidate();
    editRules(dialog, session.level, next => {
      if (current !== session.revision) throw new Error("Level changed. Reopen Rules.");
      commit(next, "Rules updated");
      refresh();
    });
  };
  const playtest = bindPlaytest(
    canvas,
    viewport,
    session,
    () => {
      const saved = keepObject();
      if (saved === undefined) return;
      viewport.cancel();
      cancelRoutes();
      return saved;
    },
    refresh,
  );
  window.addEventListener("keydown", e => {
    if (
      !document.querySelector("dialog[open]") &&
      !playtest.active &&
      (e.metaKey || e.ctrlKey) &&
      e.key.toLowerCase() === "z" &&
      (!(e.target instanceof HTMLInputElement) || e.target.type === "checkbox")
    ) {
      // Native undo on a draft checkbox can erase the last text edit in another field.
      e.preventDefault();
      // A disabled button gets no click.
      viewport.cancel();
      if (
        e.target instanceof HTMLInputElement &&
        e.target !== input("reduced") &&
        e.target !== input("calendar")
      )
        return;
      el<HTMLButtonElement>(e.shiftKey ? "redo" : "undo").click();
      return;
    }
    if (e.key === "Escape" && !viewport.cancel()) playtest.exit();
    const typing = e.target instanceof Element && !!e.target.closest("input, textarea, select");
    if ((e.key !== "[" && e.key !== "]") || typing || playtest.active) return;
    if (!terrainTool() || document.querySelector("dialog[open]")) return;
    const size = brushSizes[brushSizes.indexOf(brushSize) + (e.key === "]" ? 1 : -1)];
    if (size) setBrush(size);
  });
  refresh();
  session.bindHistory(() => playtest.active);
  if (shared) {
    for (const id of ["draft", "reset", "open", "discard", "recover"]) el(id).hidden = true;
    shared.start(
      () => ({ level: session.workspace.active, x: selected?.x, z: selected?.z }),
      () =>
        playtest.active ||
        !!document.querySelector("dialog[open]") ||
        (!shared.viewer && (!!openFields().length || !!typing?.matches(":focus"))),
      receive,
      () => session.workspace.project,
      viewport.cancel,
    );
  }
  notice(shared ? "Ready · Shared project" : "Ready · Open a level or edit this island");
}
start().catch(fail);
