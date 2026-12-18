import type { Appearance } from "../../src/level3d.ts";

export function appearancePanel(commit: (value?: Appearance) => void) {
  const panel = document.querySelector<HTMLDetailsElement>("#appearance");
  if (!panel) throw new Error("Missing scene appearance panel");
  const keys = ["sun", "shadows", "fog", "particles"] as const;
  const reduced = panel.querySelector<HTMLInputElement>("#reduced");
  const reset = panel.querySelector<HTMLButtonElement>("#resetAppearance");
  if (!reduced || !reset) throw new Error("Missing effect controls");
  const defaults: Appearance = {
    sun: "west",
    shadows: "standard",
    fog: "clear",
    particles: "none",
    reduced: false,
  };
  function select(key: (typeof keys)[number]) {
    const field = document.querySelector<HTMLSelectElement>("#" + key);
    if (!field) throw new Error("Missing " + key);
    return field;
  }
  panel.onchange = () => {
    const values = Object.fromEntries(keys.map(key => [key, select(key).value]));
    // editLevel validates the complete level before it enters history.
    commit({ ...defaults, ...values, reduced: reduced.checked });
  };
  reset.onclick = () => commit();
  return (value = defaults) => {
    for (const key of keys) select(key).value = value[key];
    reduced.checked = value.reduced;
    select("particles").disabled = select("shadows").disabled = value.reduced;
    reset.disabled = value === defaults;
  };
}
