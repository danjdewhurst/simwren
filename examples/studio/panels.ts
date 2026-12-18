import type { Level } from "../../src/level3d.ts";
import type { State } from "./game.ts";

// User panels occupy indices 0–11. The host reserves the next index for quest choices.
export const questPanel = 12;
export type Panels = NonNullable<Level["panels"]>;
export type Personal = { page: string; item: string };
export type PlayerState = State & {
  personal?: Personal;
  visit?: string;
  quest?: { text: string; buttons: { label: string; index: number; locked: boolean }[] };
};
export type Choice = { scene: string; visit: string; panel: number; button: number };
export function startPage(): Personal {
  return { page: "start", item: "" };
}
export function variables(state: Pick<State, "collected" | "custom">, personal: Personal) {
  const values: Record<string, string | number | boolean> = {
    ...personal,
    gems: state.collected.filter(Boolean).length,
  };
  for (const [name, value] of Object.entries(state.custom?.variables ?? {})) values["rule." + name] = value;
  return values;
}
export function visible(panel: Panels[number], values: ReturnType<typeof variables>) {
  return (!panel.page || panel.page === values.page) && (!panel.when || !!values[panel.when]);
}
export function choose(personal: Personal, button: Panels[number]["buttons"][number]) {
  return { page: button.page, item: button.item || personal.item };
}
