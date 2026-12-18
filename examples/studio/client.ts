import { join } from "./shared.ts";
import { enableUsage } from "./model-usage.ts";
import { reviewAsset } from "./asset-review.ts";
import { timeline } from "./timeline.ts";
import { editQuest } from "./quest-editor.ts";
import { generateLayout } from "../../src/layout.ts";
import { defaultTree, showTree } from "./behaviour-panel.ts";
import { appearancePanel } from "./appearance-panel.ts";
import { navigation } from "./navigation.ts";
import { prefabPanel } from "./prefab-panel.ts";
import { selection, editPrefab } from "./prefabs.ts";
import { connect } from "../../src/client/connection.ts";
import { type Cell, compileLevel, importOBJ, type Level, type Placement } from "../../src/level3d.ts";
import { parseProject, projectLevel, readProject } from "../../src/project3d.ts";
import { archive } from "./archive.ts";
import { controls, networkInput, score } from "./controls.ts";
import { openDraft, sourceKey } from "./drafts.ts";
import { editorViewport, importGLTF } from "./editor.ts";
import type { analyseRoutes } from "./routes.ts";
import { playerGame, type PlayerCommand as Command } from "./player-game.ts";
import type { PlayerState as State } from "./panels.ts";
import { playerUI } from "./player-ui.ts";
import { editPanels } from "./panel-editor.ts";
import { editRules, inspector } from "./rules.ts";
import { transform } from "./transform.ts";
import { editLevel, editProject, exportStandalone, openWorkspace, type Workspace } from "./workspace.ts";

function el<T extends HTMLElement = HTMLElement>(id: string) {
  const node = document.getElementById(id);
  if (!node) throw new Error("Missing " + id);
  return node as T;
}
const input = (id: string) => el<HTMLInputElement>(id);
function notice(text: string, error = false) {
  el("notice").textContent = text;
  el("notice").dataset.error = String(error);
}
function fail(error: unknown) {
  notice(error instanceof Error ? error.message : "Could not complete this edit.", true);
}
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
const same = (a: Cell, b: Cell) => a.x === b.x && a.z === b.z;

async function start() {
  async function readHosted() {
    const response = await fetch("/project.json", { cache: "no-store" });
    if (!response.ok) throw new Error("Could not load the hosted level.");
    return readProject(await response.text());
  }
  const token = new URLSearchParams(location.hash.slice(1)).get("share");
  const shared = token === null ? undefined : await join(token, el);
  let workspace = openWorkspace(shared?.project ?? (await readHosted()));
  let hostedKey = shared ? "" : await sourceKey(workspace.project);
  let source = hostedKey;
  let session = 0;
  let edited = false;
  function connectDraft(key: string) {
    const id = ++session;
    return openDraft(key, (message, recover, discard) => {
      if (shared || id !== session) return;
      el("draft").textContent = (discard && key !== source ? "Imported project · " : "") + message;
      el("recover").hidden = !recover;
      el("discard").hidden = !discard;
    });
  }
  // A tab can reload an imported draft even though the server still serves another project.
  const state = history.state;
  const resume =
    hostedKey &&
    state?.host === hostedKey &&
    typeof state.source === "string" &&
    /^simwren\.studio\.[a-f0-9]{64}$/.test(state.source)
      ? state.source
      : hostedKey;
  let drafts = connectDraft(resume);
  if (drafts.key !== source && !drafts.hasDraft()) switchSource(source);
  function switchSource(key: string) {
    edited = false;
    source = key;
    drafts = connectDraft(key);
    try {
      history.replaceState({ host: hostedKey, source: key }, "");
    } catch {
      /* Reopen the source file to recover. */
    }
  }
  window.addEventListener("storage", event => {
    if (event.key === null || event.key === drafts.key) drafts.check();
  });
  window.addEventListener("pageshow", () => drafts.check());
  let level = projectLevel(workspace.project);
  let revision = 0;
  let selected: Cell | undefined;
  let tool = "select";
  let assetId = level.assets[0]?.id;
  type Entry = { workspace: Workspace; source: string; edited: boolean; preserveInspector?: boolean };
  const undo: Entry[] = [],
    redo: Entry[] = [];
  let stop: (() => void) | undefined;
  const canvas = document.querySelector("canvas");
  if (!canvas) throw new Error("Missing canvas");
  const canvasStyle = canvas.style;
  const viewport = editorViewport(canvas, pick, drag);
  el("special").append(
    tile("Gem", "Gem", "gem"),
    tile("Spawn", "Spawn 1", "spawn0"),
    tile("Spawn", "Spawn 2", "spawn1"),
  );
  const select = (key: string) => el<HTMLSelectElement>(key);
  const roleHelp = {
    static: "Solid scenery. Players cannot push it.",
    dynamic: "Push it across the ground. Gravity and bounce control its fall.",
    switch: "Step on it to toggle all doors and lifts on this channel.",
    trigger: "Stand here or push a body onto it to power this channel.",
    door: "Opens while its channel has power.",
    lift: "Rises while its channel has power. Carries players.",
    objective: "Visit this point and collect every gem to win.",
  };
  for (let n = 1; n <= 8; n++) select("channel").add(new Option("Channel " + n, String(n)));
  const motion = { mass: 1, friction: 0.4, impulseX: 0, impulseZ: 0 };
  const fields = Object.keys(motion) as (keyof typeof motion)[];
  const momentum = input("momentum");
  momentum.onchange = () => {
    el("motionOptions").hidden = !momentum.checked;
  };
  const joint = select("joint");
  function showJoint() {
    const deck = joint.value === "suspension";
    el("jointOptions").hidden = !joint.value;
    el("limitLabel").textContent = deck ? "Max drop (m)" : "Swing each way (°)";
    input("limit").max = deck ? "5" : "180";
    el("breakLabel").textContent = joint.value ? "Break joint (N·s)" : "Shatter body (N·s)";
    select("shape").disabled = !!joint.value;
  }
  joint.onchange = () => {
    if (joint.value) select("shape").value = "box";
    const deck = joint.value === "suspension";
    if (deck) {
      input("impulseX").value = input("impulseZ").value = "0";
      input("elevation").value = "0.25";
    }
    input("limit").value = deck ? "0.5" : "90";
    showRole();
  };
  function showRole() {
    const role = select("role").value as Placement["role"];
    el("roleHelp").textContent =
      role === "objective" && level.rules
        ? "First contact activates this objective. Custom rules decide the outcome."
        : roleHelp[role || "static"];
    if (role === "dynamic" && joint.value)
      el("roleHelp").textContent =
        joint.value === "hinge"
          ? "Push across the arm to swing. Group both ends to move or copy."
          : "Choose a higher anchor. Riders pull the deck down. Group both ends to move or copy.";
    el("link").hidden = !role || !["switch", "trigger", "door", "lift"].includes(role);
    el("bodyOptions").hidden = role !== "dynamic";
    el("travel").hidden = role !== "dynamic" && role !== "lift";
    el("distance").textContent =
      role === "lift" ? "Lift travel (m)" : joint.value ? "Rest height (m)" : "Drop height (m)";
    showJoint();
  }
  select("role").onchange = () => {
    input("elevation").value = select("role").value === "lift" ? "2" : "0";
    showRole();
  };
  const panel = prefabPanel(
    el,
    edit => {
      if (!selected) return;
      try {
        record(editPrefab(workspace, selected, edit), "Prefab " + edit.action + " complete");
        tool = "select";
        refresh();
      } catch (error) {
        fail(error);
      }
    },
    () => {
      tool = "prefab";
      selected = undefined;
      assetId = undefined;
      refresh();
    },
    readObject,
  );
  function inspect(cell?: Cell) {
    const obj = cell && level.objects.find(p => same(p, cell));
    el("instance").hidden = !obj;
    if (obj) {
      input("group").value = obj.group ?? "";
      const groups = new Set(level.objects.flatMap(p => (p.group ? [p.group] : [])));
      el("groups").replaceChildren(...Array.from(groups, name => new Option(name, name)));
      input("scale").value = String(obj.scale ?? 1);
      select("role").value = obj.role ?? "";
      select("shape").value = obj.shape ?? "box";
      select("channel").value = String(obj.channel ?? 1);
      input("gravity").value = String(obj.gravity ?? 10);
      joint.value = obj.joint ?? "";
      input("limit").value = String(obj.limit ?? 90);
      input("breakImpulse").value = String(obj.breakImpulse ?? "");
      const anchors = level.objects.filter(o => o !== obj && !o.role);
      select("anchor").replaceChildren(
        new Option("Choose a static object", ""),
        ...anchors.map(o => {
          let x = o.x - obj.x,
            z = o.z - obj.z;
          for (let r = obj.rotation ?? 0; r > 0; r -= 90) [x, z] = [-z, x];
          return new Option(
            o.asset + " · X " + o.x + " Z " + o.z,
            x + "," + z,
            false,
            x === obj.anchorX && z === obj.anchorZ,
          );
        }),
      );
      momentum.checked = fields.some(key => obj[key] !== undefined);
      el("motionOptions").hidden = !momentum.checked;
      for (const key of fields) input(key).value = String(obj[key] ?? motion[key]);
      input("bounce").value = String(obj.bounce ?? 0);
      input("elevation").value = String(obj.elevation ?? (obj.role === "lift" ? 2 : 0));
      showRole();
    }
    const entries = level.objects.filter(p => p.role);
    el("connections").hidden = !entries.length;
    el("logic").replaceChildren(
      ...entries.map(p => {
        const item = document.createElement("li");
        const button = document.createElement("button");
        const coords = document.createElement("span");
        coords.textContent = p.x + ", " + p.z;
        const channel = p.role === "dynamic" || p.role === "objective" ? "" : " · " + (p.channel ?? 1);
        button.append((p.role === "dynamic" ? "body" : p.role) + channel, coords);
        button.onclick = () => {
          tool = "select";
          pick({ x: p.x, z: p.z });
          el("selection").closest("aside")?.scrollTo(0, 0);
        };
        item.append(button);
        return item;
      }),
    );
  }
  function change(from: Cell, to: Cell, action: "rotate" | "move" | "duplicate") {
    try {
      const draft = structuredClone(level);
      if (action === "duplicate" && selection(workspace, from).link) {
        record(
          editPrefab(workspace, from, { action, to, independent: panel.independent() }),
          "Instance duplicated",
        );
      } else {
        transform(draft, from, to, action);
        commit(draft, "Transform applied");
      }
      selected = to;
      tool = "select";
      assetId = level.objects.find(p => same(p, to))?.asset;
      refresh();
    } catch (error) {
      fail(error);
    }
  }
  function drag(from: Cell, to: Cell) {
    if (stop || tool !== "select") return false;
    change(from, to, "move");
    return true;
  }
  el("rotate").onclick = () => {
    if (selected) change(selected, selected, "rotate");
  };
  el("duplicate").onclick = () => {
    if (!selected) return;
    tool = "duplicate";
    refresh();
    notice("Choose an empty destination for the copy");
  };
  function readObject() {
    const cell = selected;
    if (!cell) return;
    const draft = structuredClone(level);
    const index = draft.objects.findIndex(p => same(p, cell));
    const old = draft.objects[index];
    if (!old) return;
    const obj: Placement = { x: old.x, z: old.z, asset: old.asset, scale: input("scale").valueAsNumber };
    if (old.objectId) obj.objectId = old.objectId;
    if (old.rotation) obj.rotation = old.rotation;
    const group = input("group").value.trim();
    if (group) obj.group = group;
    const role = select("role").value as Placement["role"];
    if (role) obj.role = role;
    if (!el("link").hidden) obj.channel = Number(select("channel").value);
    if (role === "dynamic") {
      obj.shape = select("shape").value === "ball" ? "ball" : "box";
      if (joint.value === "hinge" || joint.value === "suspension") {
        obj.joint = joint.value;
        [obj.anchorX, obj.anchorZ] = select("anchor").value.split(",").map(Number);
        obj.limit = input("limit").valueAsNumber;
      }
      if (input("breakImpulse").value || input("breakImpulse").validity.badInput)
        obj.breakImpulse = input("breakImpulse").valueAsNumber;
      obj.gravity = input("gravity").valueAsNumber;
      if (momentum.checked) for (const key of fields) obj[key] = input(key).valueAsNumber;
      obj.bounce = input("bounce").valueAsNumber;
    }
    if (role === "lift" || role === "dynamic") obj.elevation = input("elevation").valueAsNumber;
    return obj;
  }
  el("saveObject").onclick = () => {
    if (selection(workspace, selected).link) return panel.override();
    const obj = readObject();
    if (!obj) return;
    const draft = structuredClone(level);
    draft.objects[draft.objects.findIndex(p => same(p, obj))] = obj;
    try {
      commit(draft, "Object updated");
      tool = "select";
      refresh();
    } catch (error) {
      fail(error);
    }
  };
  function refreshLevels() {
    const { project, active } = workspace;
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
          if (stop || workspace.active === l.id) return;
          restore({ project: workspace.project, active: l.id });
          edited = true;
          if (!shared) drafts.select(workspace);
          notice("Active level · " + l.name);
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
    const { project, active } = workspace;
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
    const { project, active } = workspace;
    const levels = project.levels.map(l => {
      if (l.id !== active) return l;
      const exits = l.exits?.filter(e => !same(e, cell)) ?? [];
      if (!remove)
        exits.push({
          x: cell.x,
          z: cell.z,
          condition: select("condition").value === "touch" ? "touch" : "complete",
          destination: select("destination").value,
          spawn: select("arrival").value === "1" ? 1 : 0,
        });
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
      const next = { ...level };
      if (calendar) next.environment = calendar;
      else delete next.environment;
      if (appearance) next.appearance = appearance;
      else delete next.appearance;
      commit(next, "Scene appearance updated");
      const entry = undo.at(-1);
      if (entry) entry.preserveInspector = true;
      refreshAppearance();
    } catch (error) {
      showAppearance(level.appearance, level.environment);
      fail(error);
    }
  });
  function refreshAppearance() {
    showAppearance(level.appearance, level.environment);
    cancelRoutes();
    el<HTMLButtonElement>("undo").disabled = !undo.length;
    el<HTMLButtonElement>("redo").disabled = !redo.length;
    shared?.buttons();
    viewport.show(
      level,
      selected,
      workspace.project.levels.find(l => l.id === workspace.active)?.exits,
      showNpc(),
    );
  }
  function editNpc(change: (draft: Level, npc: NonNullable<Level["npc"]>) => void) {
    const draft = structuredClone(level);
    if (!draft.npc) return;
    change(draft, draft.npc);
    try {
      commit(draft, "NPC updated");
      tool = "select";
      refresh();
    } catch (error) {
      fail(error);
    }
  }
  select("behaviour").onchange = () =>
    editNpc((_, npc) => {
      const mode = select("behaviour").value;
      if (mode === "tree") {
        npc.behaviour = mode;
        npc.tree ??= defaultTree();
      }
      if (mode === "idle" || mode === "patrol" || mode === "chase") npc.behaviour = mode;
    });
  el("removeNpc").onclick = () =>
    editNpc(draft => {
      delete draft.npc;
    });
  function showNpc() {
    const npc = level.npc;
    el("npcPanel").hidden = !npc;
    if (!npc) return [];
    el("npcTitle").textContent = "NPC · X " + npc.x + " Z " + npc.z;
    select("behaviour").value = npc.behaviour;
    showTree(el("tree"), npc.behaviour === "tree" ? npc.tree : undefined, tree => {
      if (!level.npc) return false;
      try {
        commit({ ...level, npc: { ...level.npc, tree } }, "NPC updated");
      } catch (error) {
        fail(error);
        return false;
      }
      const entry = undo.at(-1);
      if (entry) entry.preserveInspector = true;
      cancelRoutes();
      viewport.warn([]);
      el<HTMLButtonElement>("undo").disabled = false;
      el<HTMLButtonElement>("redo").disabled = true;
      shared?.buttons();
      return true;
    });
    el("patrol").hidden = npc.behaviour !== "patrol" && npc.behaviour !== "tree";
    if (el("patrol").hidden) return [];
    const segments = navigation(compileLevel(level), level.objects, npc).preview();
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
        models: level.assets.length,
        placements: level.objects.map(object => object.asset),
      }) ?? "";
  }
  el("usage").onclick = () => {
    if (usage) {
      usage.unload();
      usage = undefined;
    } else usage = enableUsage();
    showUsage();
  };

  let inspectorDirty = false;
  function refresh() {
    inspectorDirty = false;
    showUsage();
    showAppearance(level.appearance, level.environment);
    cancelRoutes();
    showExits();
    refreshLevels();
    input("name").value = level.name;
    el("assets").replaceChildren(
      ...level.assets.map(a => tile(a.id, a.id[0]?.toUpperCase() + a.id.slice(1), "asset:" + a.id)),
    );
    for (const button of document.querySelectorAll<HTMLButtonElement>("[data-tool]"))
      button.setAttribute("aria-pressed", String(button.dataset.tool === tool));
    const asset = level.assets.find(a => a.id === assetId);
    inspect(selected);
    panel.show(workspace, selected, tool === "prefab");
    el("properties").hidden = !asset;
    const colorLabel = input("color").parentElement;
    if (colorLabel) colorLabel.hidden = !!asset?.gltf;
    const position = selected ? " · X " + selected.x + "  Z " + selected.z : "";
    const cell = selected;
    const marker = cell && level.spawns.findIndex(p => same(p, cell));
    el("selection").textContent =
      (asset?.id ??
        (marker !== undefined && marker >= 0
          ? "Spawn " + (marker + 1)
          : cell && level.gems.some(p => same(p, cell))
            ? "Gem"
            : "Terrain")) + position;
    if (asset) {
      for (const key of ["width", "depth", "height", "color"] as const) input(key).value = String(asset[key]);
      el<HTMLButtonElement>("remove").disabled =
        workspace.project.prefabs?.some(t => t.objects.some(o => o.asset === asset.id)) ||
        workspace.project.levels.some(l => l.objects.some(p => p.asset === asset.id));
    }
    el("stats").replaceChildren();
    for (const [label, value] of [
      ["Objects", level.objects.length],
      ["Gems", level.gems.length],
      ["Player starts", 2],
      ["Models", level.assets.length],
    ]) {
      const dt = document.createElement("dt"),
        dd = document.createElement("dd");
      dt.textContent = String(label);
      dd.textContent = String(value);
      el("stats").append(dt, dd);
    }
    el<HTMLButtonElement>("undo").disabled = !undo.length;
    el<HTMLButtonElement>("redo").disabled = !redo.length;
    shared?.buttons();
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
                      : tool === "gem"
                        ? "place a gem"
                        : tool + " terrain");
    if (tool.startsWith("stop:"))
      el("help").textContent = "Choose a new cell for waypoint " + (Number(tool.slice(5)) + 1);
    if (tool === "npc") el("help").textContent = "Choose a clear cell for the NPC";
    if (tool === "waypoint") el("help").textContent = "Click to add a stop · Select to finish";
    viewport.show(
      level,
      selected,
      workspace.project.levels.find(l => l.id === workspace.active)?.exits,
      showNpc(),
    );
  }
  function saveEdit(next: Workspace) {
    edited = true;
    drafts.save(next);
  }
  function record(next: Workspace, message: string, key?: string) {
    if (shared) {
      shared.edit(next.project);
      activate(next);
      notice(message);
      return;
    }
    undo.push({ workspace, source, edited });
    if (undo.length > 30) undo.shift();
    redo.length = 0;
    if (key !== undefined) switchSource(key);
    activate(next);
    if (key === undefined) saveEdit(next);
    notice(message);
  }
  function activate(next: Workspace) {
    revision++;
    workspace = next;
    level = projectLevel(next.project, next.active);
  }
  function commit(next: Level, message: string) {
    next.rules?.handlers.forEach(({ on }, i) => {
      if (!next.objects.some(p => same(p, on) && p.role === on.role))
        throw new Error(
          "Rule " +
            (i + 1) +
            " needs the " +
            on.role +
            " at " +
            on.x +
            ", " +
            on.z +
            ". Change its source in Rules first.",
        );
    });
    record(editLevel(workspace, next), message);
  }
  function restore(next: Workspace) {
    activate(next);
    resetTools();
  }
  function resetTools() {
    tool = "select";
    selected = undefined;
    assetId = level.assets[0]?.id;
    refresh();
  }
  function pick(cell: Cell) {
    if (stop) return;
    if ((tool === "move" || tool === "duplicate") && selected) return change(selected, cell, tool);
    try {
      const draft = structuredClone(level);
      const here = (p: Cell) => same(cell, p);
      const object = draft.objects.find(here);
      if (tool === "prefab") {
        record(editPrefab(workspace, cell, panel.placement()), "Prefab placed");
        selected = cell;
        assetId = level.objects.find(here)?.asset;
        tool = "select";
      } else if (tool === "erase" && selection(workspace, cell).link) {
        record(editPrefab(workspace, cell, { action: "erase" }), "Instance erased");
        selected = undefined;
        assetId = undefined;
      } else if (tool === "select" || (tool === "move" && !selected)) {
        if (tool === "move" && !object && !draft.gems.some(here) && !draft.spawns.some(here))
          throw new Error("Select an object, gem or start first.");
        selected = cell;
        assetId = object?.asset;
        notice("X " + cell.x + " · Z " + cell.z + " · Elevation " + draft.heights[cell.z]?.[cell.x] + " m");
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
        } else if (tool === "raise" || tool === "lower") {
          const row = draft.heights[cell.z];
          if (!row) return;
          row[cell.x] = (row[cell.x] ?? 0) + (tool === "raise" ? 0.25 : -0.25);
        } else if (tool === "gem") draft.gems.push(cell);
        else if (tool.startsWith("spawn")) draft.spawns[Number(tool.slice(-1))] = cell;
        else draft.objects.push({ ...cell, asset: tool.slice(6) });
        commit(draft, "Edit applied");
        if (tool === "npc" || tool.startsWith("stop:")) tool = "select";
        selected = tool === "erase" ? undefined : cell;

        assetId = level.objects.find(here)?.asset;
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
    if (!choice || stop) return;
    tool = choice;
    selected = undefined;
    assetId = choice.startsWith("asset:") ? choice.slice(6) : undefined;
    refresh();
  });
  function restoreHistory(entry: Entry) {
    const crossProject = source !== entry.source;
    if (crossProject) switchSource(entry.source);
    if (entry.preserveInspector && !crossProject && workspace.active === entry.workspace.active) {
      activate(entry.workspace);
      refreshAppearance();
    } else restore(entry.workspace);
    if (source === drafts.key && drafts.matchesPending(entry.workspace)) edited = false;
    else if (!crossProject || entry.edited) saveEdit(entry.workspace);
  }
  el("undo").onclick = () => {
    if (shared) return shared.history("undo");
    const prev = undo.pop();
    if (prev) {
      redo.push({ workspace, source, edited, preserveInspector: prev.preserveInspector });
      restoreHistory(prev);
      notice("Undone");
    }
  };
  el("redo").onclick = () => {
    if (shared) return shared.history("redo");
    const next = redo.pop();
    if (next) {
      undo.push({ workspace, source, edited, preserveInspector: next.preserveInspector });
      restoreHistory(next);
      notice("Redone");
    }
  };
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
    revision++;
    showName(input("name").value.trim() || level.name);
  };
  input("name").onchange = () => {
    try {
      commit({ ...level, name: input("name").value.trim() }, "Level renamed");
      input("name").value = level.name;
      showName(level.name);
      el<HTMLButtonElement>("undo").disabled = false;
      el<HTMLButtonElement>("redo").disabled = true;
      shared?.buttons();
    } catch (error) {
      input("name").value = level.name;
      showName(level.name);
      fail(error);
    }
  };
  el("apply").onclick = () => {
    const draft = structuredClone(level);
    const asset = draft.assets.find(a => a.id === assetId);
    if (!asset) return;
    for (const key of ["width", "depth", "height"] as const) asset[key] = input(key).valueAsNumber;
    asset.color = input("color").value;
    try {
      commit(draft, "Model and collision boxes updated");
      refresh();
    } catch (error) {
      fail(error);
    }
  };
  el("remove").onclick = () => {
    commit({ ...level, assets: level.assets.filter(a => a.id !== assetId) }, "Unused model removed");
    resetTools();
  };
  const layoutForm = el<HTMLDialogElement>("layoutForm");
  const landmarks = el("landmarks");
  const checked = () =>
    Array.from(landmarks.querySelectorAll<HTMLInputElement>(":checked"), item => item.value);
  el("cancelLayout").onclick = () => layoutForm.close();
  el("layouts").onclick = () => {
    const current = ++revision;
    const selected = landmarks.children.length ? checked() : ["pine", "oak"];
    const ids = level.assets.map(a => a.id);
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
    if (level.layoutSeed !== undefined) input("layoutSeed").value = String(level.layoutSeed);
    const error = el("layoutError");
    error.textContent =
      workspace.project.levels.length >= 16 ? "Project full. Remove a level before you add another." : "";
    layoutForm.showModal();
    el("generate").onclick = () => {
      if (current !== revision) {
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
          level.assets,
        );
        const ms = performance.now() - start;
        if (!result.ok) throw new Error(result.constraint);
        record(
          editLevel(editProject(workspace, "new"), result.level),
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
      if (stop) return;
      try {
        record(editProject(workspace, action), "Project updated · Undo to revert");
        resetTools();
      } catch (error) {
        fail(error);
      }
    };
  }
  el("recover").onclick = () => {
    const draft = drafts.recover();
    if (!draft) return;
    undo.push({ workspace, source, edited });
    if (undo.length > 30) undo.shift();
    redo.length = 0;
    source = drafts.key;
    edited = true;
    restore(draft);
    el("undo").focus();
    notice("Draft recovered · Undo to revert");
  };
  el("discard").onclick = () => {
    const current = drafts;
    input("name").focus();
    drafts.discard(() => {
      if (current !== drafts) return;
      const keepEdits = edited;
      if (current.key !== source) switchSource(source);
      if (keepEdits) saveEdit(workspace);
    });
  };
  el("reset").onclick = async () => {
    const current = revision;
    try {
      const hosted = await readHosted();
      const key = await sourceKey(hosted);
      if (stop || current !== revision) return;
      hostedKey = key;
      record(openWorkspace(hosted), "Hosted project restored", key);
      resetTools();
    } catch (error) {
      if (!stop && current === revision) fail(error);
    }
  };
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
  el("exportGame").onclick = async () => {
    const project = workspace.project;
    try {
      const response = await fetch("/runtime.tar");
      if (!response.ok) throw new Error("Cannot load the game runtime. Rebuild and restart Studio.");
      download("game.tar", archive(await response.arrayBuffer(), project));
    } catch (error) {
      fail(error);
    }
  };
  el("export").onclick = () => {
    try {
      download("level.json", exportStandalone(workspace));
    } catch (error) {
      fail(error);
    }
  };
  el("saveProject").onclick = () => {
    try {
      download("project.json", workspace.project);
      if (!shared) drafts.save(workspace, true);
    } catch (error) {
      fail(error);
    }
  };
  function download(filename: string, data: unknown) {
    const blob = data instanceof Blob ? data : new Blob([JSON.stringify(data)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    if (data instanceof Blob) notice("Extract game.tar and run node start.mjs · See README.md");
    else notice("Exported " + filename + " · npm run start:studio -- " + filename);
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
      if (!file) return;
      const current = revision;
      try {
        const binary = id === "obj" && /\.(glb|gltf)$/i.test(file.name);
        if (file.size > (id === "open" ? 4194304 : binary ? 2097152 : 524288))
          throw new Error("File too large. Use up to 4 MiB JSON, 2 MiB glTF or 512 KiB OBJ.");
        const bytes = new Uint8Array(await file.arrayBuffer());
        const text = binary ? "" : new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        if (stop || current !== revision) throw new Error("Workspace changed. Choose the file again.");
        if (id === "open") {
          const project = readProject(text);
          const key = await sourceKey(project);
          if (stop || current !== revision) throw new Error("Workspace changed. Choose the file again.");
          record(openWorkspace(project), "Level opened", key);
          resetTools();
        } else {
          const id = file.name
            .replace(/\.(obj|glb|gltf)$/i, "")
            .replace(/[^a-z0-9_-]/gi, "_")
            .slice(0, 32);
          const model = binary ? await importGLTF(bytes, id) : importOBJ(text, id, "#608cad");
          if (stop || current !== revision) throw new Error("Workspace changed. Choose the file again.");
          commit(
            { ...level, assets: [...level.assets, model] },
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
    const current = ++revision;
    let index = 1;
    while (level.assets.some(a => a.id === "vase" + index)) index++;
    reviewAsset(review, "vase" + index, model => {
      if (stop || current !== revision) throw new Error("Workspace changed. Reopen the preview.");
      commit(
        { ...level, assets: [...level.assets, model] },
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
    const current = ++revision;
    editQuest(questDialog, level, next => {
      if (current !== revision) throw new Error("Level changed. Reopen Quests.");
      commit(next, "Quest updated");
      refresh();
    });
  };
  el("interface").onclick = () => {
    const current = ++revision;
    editPanels(panelDialog, level, next => {
      if (current !== revision) throw new Error("Level changed. Reopen Player UI.");
      commit(next, "Player interface updated");
      refresh();
    });
  };
  el("routes").onclick = () => {
    if (stop) return;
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
    worker.postMessage({ ...workspace.project, start: workspace.active });
  };
  el("rules").onclick = () => {
    // Invalidate earlier imports and resets before they can replace the draft source.
    const current = ++revision;
    editRules(dialog, level, next => {
      if (current !== revision) throw new Error("Level changed. Reopen Rules.");
      commit(next, "Rules updated");
      refresh();
    });
  };
  const { held, command, checkpoint, select: choose } = controls(() => !!stop);
  window.addEventListener("keydown", e => {
    if (
      !dialog.open &&
      !review.open &&
      !layoutForm.open &&
      !panelDialog.open &&
      !questDialog.open &&
      !stop &&
      (e.metaKey || e.ctrlKey) &&
      e.key.toLowerCase() === "z" &&
      (!(e.target instanceof HTMLInputElement) || e.target.type === "checkbox")
    ) {
      // Native undo on a draft checkbox can erase the last text edit in another field.
      e.preventDefault();
      if (
        e.target instanceof HTMLInputElement &&
        e.target !== input("reduced") &&
        e.target !== input("calendar")
      )
        return;
      el<HTMLButtonElement>(e.shiftKey ? "redo" : "undo").click();
      return;
    }
    if (!stop) return;
    if (e.key === "Escape") {
      stop();
      return;
    }
  });
  function play(network: boolean) {
    if (stop) return;
    cancelRoutes();
    const profile = timeline(viewport, network);
    const drawUI = playerUI(el("playerUI"), choose);
    let map = level;
    let project = { ...workspace.project, start: workspace.active };
    let current = project.start;
    let live: ReturnType<typeof inspector> | undefined;
    checkpoint(false);
    function showMap(id: string) {
      current = id;
      map = projectLevel(project, id);
      viewport.show(map, undefined, project.levels.find(l => l.id === id)?.exits);
      el("inspector").hidden = true;
      live = !network && map.rules ? inspector(el("inspector"), map.rules) : undefined;
    }
    viewport.fit();
    if (network) canvasStyle.visibility = "hidden";
    else showMap(current);
    document.body.classList.add("playing");
    el("pad").hidden = el("playbar").hidden = false;
    el("mode").textContent = network ? "Hosted match" : "Playtest";
    el("score").textContent = "Connecting…";
    notice("WASD or arrows to move · Esc to exit");
    let close = () => {};
    const exit = () => {
      profile?.close();
      el("inspector").hidden = true;
      el("playerUI").replaceChildren();
      choose();
      stop = undefined;
      close();
      held.clear();
      canvasStyle.visibility = "";
      viewport.play();
      document.body.classList.remove("playing");
      el("pad").hidden = el("playbar").hidden = true;
      refresh();
      notice("Back in the editor");
    };
    stop = exit;
    let queued: State | undefined;
    function render(state: State, slot?: number) {
      // The particle loop already owns the next draw. Stage its pose before that callback.
      if (viewport.hasParticles()) {
        queued = undefined;
        drawFrame(state, slot);
        return;
      }
      // Keep input and acknowledgements at room cadence, but draw only the latest pose.
      if (!queued)
        requestAnimationFrame(() => {
          if (stop !== exit || !queued) return;
          drawFrame(queued, slot);
          queued = undefined;
        });
      queued = state;
    }
    function drawFrame(state: State, slot?: number) {
      if (state.checkpoint && current !== state.checkpoint.level) showMap(state.checkpoint.level);
      checkpoint(!!map.quest || !!state.checkpoint || !!state.environment);
      el("score").textContent = score(map, state, slot);
      drawUI(current, map.panels, state);
      const d = state.npc?.decision;
      if (d)
        el("score").textContent +=
          " · NPC branch " +
          d.branch +
          " · " +
          d.action +
          " · Target " +
          (d.target === null ? "none" : "P" + (d.target + 1)) +
          " · Checks " +
          d.checked +
          " · Scores " +
          d.relationships.join(" / ");
      viewport.play(state);
    }
    if (network) {
      let pending: State | undefined;
      let ready = false;
      const sendInput = networkInput(command);
      const room = connect<State, Command>(
        ({ state, slot, ack, tick }) => {
          profile?.snapshot(tick, state);
          if (stop !== exit) return;
          // Fetch after the first snapshot so a restarted host supplies its current map.
          if (!ready) {
            const loading = !!pending;
            pending = state;
            if (loading) return;
            return readHosted()
              .then(next => {
                if (stop !== exit || !pending) return;
                project = next;
                showMap(pending.checkpoint?.level ?? next.start);
                drawFrame(pending, slot);
                pending = undefined;
                canvasStyle.visibility = "";
                ready = true;
              })
              .catch(error => {
                if (stop === exit) {
                  exit();
                  fail(error);
                }
              });
          }
          render(state, slot);
          sendInput(room.send, !!state.joined[slot], ack);
        },
        reason => {
          if (stop === exit) {
            exit();
            fail(new Error(reason === "full" ? "Room full" : "Host disconnected"));
          }
        },
        profile?.traffic,
      );
      close = room.close;
    } else {
      const game = playerGame(project, true, i => live?.fired(i), profile?.physics);
      let state = game.initial();
      const draw = () => {
        live?.draw(state.world);
        render({ ...game.view(state, 0), players: state.world.players.slice(0, 1) });
      };
      draw();
      const timer = setInterval(() => {
        const input = command();
        state = profile
          ? profile.step(() => game.step(state, [input, null]))
          : game.step(state, [input, null]);
        const checkpoint = state.world.checkpoint;
        if (checkpoint && (current !== checkpoint.level || typeof input === "string"))
          showMap(checkpoint.level);
        else if (!checkpoint && typeof input === "string") showMap(current);
        draw();
      }, game.tickMs);
      close = () => clearInterval(timer);
    }
  }
  el("test").onclick = () => play(false);
  el("join").onclick = () => play(true);
  el("stop").onclick = () => stop?.();
  refresh();
  if (shared) {
    for (const id of ["draft", "reset", "open", "discard", "recover"]) el(id).hidden = true;
    if (!shared.viewer)
      for (const id of ["instance", "properties", "exitPanel"])
        el(id).addEventListener("input", () => {
          inspectorDirty = true;
        });
    shared.start(
      () => ({ level: workspace.active, x: selected?.x, z: selected?.z }),
      () =>
        !!stop ||
        inspectorDirty ||
        !!document.querySelector("dialog[open]") ||
        (!shared.viewer &&
          document.activeElement instanceof HTMLInputElement &&
          document.activeElement.matches(":focus") &&
          document.activeElement.value !== document.activeElement.defaultValue),
      project => {
        const active = project.levels.some(l => l.id === workspace.active) ? workspace.active : project.start;
        restore({ project, active });
      },
      () => workspace.project,
    );
  }
  notice(shared ? "Ready · Shared project" : "Ready · Open a level or edit this island");
}
start().catch(fail);
