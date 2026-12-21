import type { Calendar } from "../../src/environment.ts";
import type { Appearance } from "../../src/level3d.ts";

export function appearancePanel(commit: (value?: Appearance, calendar?: Calendar) => void) {
  const panel = document.querySelector<HTMLDetailsElement>("#appearance");
  if (!panel) throw new Error("Missing scene appearance panel");
  const enabled = document.querySelector<HTMLInputElement>("#calendar");
  const fields = document.querySelector("#calendarFields");
  if (!enabled || !(fields instanceof HTMLElement)) throw new Error("Missing calendar controls");
  const preset: Calendar = {
    ticksPerDay: 400,
    daysPerSeason: 2,
    weatherTicks: 100,
    seed: 42,
    westWind: 3,
    eastWind: -3,
  };
  const inputs = Object.keys(preset).map(key => {
    const input = document.getElementById(key);
    if (!(input instanceof HTMLInputElement)) throw new Error("Missing " + key);
    return { key: key as keyof Calendar, input };
  });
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
    const calendar = { ...preset };
    for (const { key, input } of inputs) calendar[key] = input.valueAsNumber;
    commit({ ...defaults, ...values, reduced: reduced.checked }, enabled.checked ? calendar : undefined);
  };
  reset.onclick = () => commit();
  return (value = defaults, calendar?: Calendar) => {
    enabled.checked = !!calendar;
    fields.hidden = !calendar;
    // The shared editor compares both values to find an unfinished edit.
    for (const { key, input } of inputs) input.value = input.defaultValue = String((calendar ?? preset)[key]);
    for (const key of keys) select(key).value = value[key];
    reduced.checked = value.reduced;
    select("particles").disabled = select("shadows").disabled = value.reduced;
    reset.disabled = value === defaults && !calendar;
  };
}
