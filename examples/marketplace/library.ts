import { archives } from "./archives.ts";
import { catalogue, engine, type Release } from "./catalogue.ts";

export function key(id: string) {
  return `simwren:market:v1:${id}`;
}
export function source(item: Release) {
  return archives.get(`${item.id}@${item.version}`) ?? "";
}

export async function validate(item: Release, raw: string, runtime = engine) {
  if (!catalogue.includes(item) || item.withdrawn)
    throw new Error("Unavailable or withdrawn release. Choose another pack.");
  if (item.engine !== runtime) throw new Error(`Requires Simwren ${item.engine}. Check your version.`);
  if (!raw || raw.length > 65536) throw new Error("Missing or oversized archive. Restore the sample pack.");
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw));
  const digest = Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, "0")).join("");
  if (digest !== item.hash) throw new Error("Archive hash mismatch. Restore the original pack.");
  const data: unknown = JSON.parse(raw);
  if (
    !data ||
    typeof data !== "object" ||
    !("format" in data) ||
    data.format !== "simwren-pack" ||
    !("version" in data) ||
    data.version !== 1 ||
    !("file" in data) ||
    data.file !== item.file ||
    !("content" in data) ||
    typeof data.content !== "string" ||
    !data.content
  )
    throw new Error("Invalid archive. Check the catalogue.");
  return data.content;
}

export function plan(item: Release, current: string | null) {
  if (current === null) return "Install";
  const previous = catalogue.find(
    entry => entry.id === item.id && source(entry) === current && current !== "",
  );
  if (!previous) return "Conflict";
  if (previous.version === item.version) return "Installed";
  return previous.version < item.version ? "Update" : "Roll back";
}

type Shelf = Pick<Storage, "getItem" | "setItem" | "removeItem">;
export async function install(shelf: Shelf, item: Release, current: string | null, raw = source(item)) {
  await validate(item, raw);
  if (plan(item, current) === "Conflict" || shelf.getItem(key(item.id)) !== current)
    throw new Error("Library conflict. Reload and review the installed copy.");
  shelf.setItem(key(item.id), raw);
}
