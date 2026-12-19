import type { Cell } from "../../src/level3d.ts";

export function el<T extends HTMLElement = HTMLElement>(id: string) {
  const node = document.getElementById(id);
  if (!node) throw new Error("Missing " + id);
  return node as T;
}
export const input = (id: string) => el<HTMLInputElement>(id);
export function notice(text: string, error = false) {
  el("notice").textContent = text;
  el("notice").dataset.error = String(error);
}
export function fail(error: unknown) {
  notice(error instanceof Error ? error.message : "Could not complete this edit.", true);
}
export const same = (a: Cell, b: Cell) => a.x === b.x && a.z === b.z;
export const select = (key: string) => el<HTMLSelectElement>(key);
