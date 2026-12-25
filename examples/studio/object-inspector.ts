import type { Cell, Level, Placement } from "../../src/level3d.ts";
import { el, input, same, select } from "./editor-ui.ts";

/** Read the active selection at event time, including after undo or a remote edit. */
export function bindInspector(
  current: () => { level: Level; selected?: Cell },
  choose: (cell: Cell) => void,
) {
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
      role === "objective" && current().level.rules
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
  // The fields as shown. A difference is a change that the author has not applied.
  let shown: string | undefined;
  const pending = () => JSON.stringify(readObject()) !== shown;
  function inspect(cell?: Cell) {
    const { level } = current();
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
    shown = JSON.stringify(readObject());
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
          choose({ x: p.x, z: p.z });
          el("selection").closest("aside")?.scrollTo(0, 0);
        };
        item.append(button);
        return item;
      }),
    );
  }
  function readObject() {
    const { level, selected: cell } = current();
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

  return { inspect, readObject, pending };
}
