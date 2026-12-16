import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { join, sep } from "node:path";

/** Image, sprite sheet, font or audio file that the browser loads by name. Paths are relative to the project. */
export type AssetDeclaration =
  | { name: string; type: "image" | "audio"; file: string }
  | { name: string; type: "sheet"; file: string; frameWidth: number; frameHeight: number }
  | { name: string; type: "font"; file: string; family: string };

/** A rejected asset list or file. `path` locates the field in assets.json when one is at fault. */
export class AssetError extends Error {
  readonly code = "assets";
  readonly reason: string;
  readonly nextStep: string;
  readonly path: string | undefined;
  constructor(reason: string, nextStep: string, path?: string) {
    super(reason + " " + nextStep);
    this.name = "AssetError";
    this.reason = reason;
    this.nextStep = nextStep;
    this.path = path;
  }
}

export const assetLimits = Object.freeze({
  assets: 256,
  nameLength: 64,
  frameSize: 4096,
  fileBytes: 16 * 1024 * 1024,
  totalBytes: 64 * 1024 * 1024,
});

const images = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
};
const formats: Record<AssetDeclaration["type"], Record<string, string>> = {
  image: images,
  sheet: images,
  font: { woff2: "font/woff2", woff: "font/woff", ttf: "font/ttf", otf: "font/otf" },
  audio: { mp3: "audio/mpeg", ogg: "audio/ogg", wav: "audio/wav", m4a: "audio/mp4" },
};
const fields: Record<AssetDeclaration["type"], string[]> = {
  image: ["name", "type", "file"],
  audio: ["name", "type", "file"],
  sheet: ["name", "type", "file", "frameWidth", "frameHeight"],
  font: ["name", "type", "file", "family"],
};
const namePattern = /^[A-Za-z0-9][\w-]*$/;
// Each segment starts with a letter, digit or underscore. This excludes "..", hidden files and absolute paths.
const filePattern = /^(?:\w[\w.-]*\/)*\w[\w.-]*$/;
const familyPattern = /^[\w -]{1,64}$/;

export const assetListFile = "assets.json";
export const assetManifestPath = "/simwren-assets.json";
export const assetUrl = (name: string) => "/assets/" + name;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function frameSize(entry: Record<string, unknown>, key: "frameWidth" | "frameHeight", at: string) {
  const value = entry[key];
  if (!Number.isSafeInteger(value) || (value as number) < 1 || (value as number) > assetLimits.frameSize) {
    throw new AssetError(
      `${at}.${key} must be a whole number of pixels from 1 to ${assetLimits.frameSize}.`,
      `Set ${key} to the size of one frame in ${assetListFile}.`,
      `${at}.${key}`,
    );
  }
  return value as number;
}

function declaration(entry: unknown, at: string): AssetDeclaration {
  const fix = `Correct ${at} in ${assetListFile}.`;
  if (!record(entry)) throw new AssetError(`${at} must be an object.`, fix, at);
  const { name, type, file } = entry;
  if (typeof name !== "string" || name.length > assetLimits.nameLength || !namePattern.test(name)) {
    throw new AssetError(
      `${at}.name must have 1 to ${assetLimits.nameLength} letters, digits, underscores or hyphens and start with a letter or digit.`,
      "Choose a short name such as hero or jump-sound.",
      at + ".name",
    );
  }
  if (typeof type !== "string" || !Object.hasOwn(formats, type)) {
    throw new AssetError(
      `Asset "${name}" has an unknown type.`,
      'Use "image", "sheet", "font" or "audio".',
      at + ".type",
    );
  }
  const kind = type as AssetDeclaration["type"];
  for (const key of Object.keys(entry)) {
    if (!fields[kind].includes(key)) {
      throw new AssetError(
        `Asset "${name}" has an unknown field ${key}.`,
        `Use only ${fields[kind].join(", ")} for the ${kind} type.`,
        `${at}.${key}`,
      );
    }
  }
  if (typeof file !== "string" || file.length > 256 || !filePattern.test(file)) {
    throw new AssetError(
      `Asset "${name}" needs a relative file path inside the project.`,
      'Use forward slashes and no "..", hidden or absolute segments, for example "assets/hero.png".',
      at + ".file",
    );
  }
  const extension = file.slice(file.lastIndexOf(".") + 1).toLowerCase();
  if (!Object.hasOwn(formats[kind], extension)) {
    throw new AssetError(
      `Asset "${name}" uses an unsupported ${kind} file: ${file}.`,
      `Use a .${Object.keys(formats[kind]).join(", .")} file.`,
      at + ".file",
    );
  }
  if (kind === "sheet") {
    return {
      name,
      type: kind,
      file,
      frameWidth: frameSize(entry, "frameWidth", at),
      frameHeight: frameSize(entry, "frameHeight", at),
    };
  }
  if (kind === "font") {
    const family = entry.family ?? name;
    if (typeof family !== "string" || !familyPattern.test(family) || !family.trim()) {
      throw new AssetError(
        `Asset "${name}" has an invalid font family.`,
        "Use 1 to 64 letters, digits, spaces, underscores or hyphens, or omit family to use the name.",
        at + ".family",
      );
    }
    return { name, type: kind, file, family };
  }
  return { name, type: kind, file };
}

/**
 * Read and check assets.json in `root`. A project without the file has no assets.
 * Throws AssetError for an invalid list, a duplicate name or a missing, linked or oversized file.
 */
export function readAssetList(root = "."): readonly AssetDeclaration[] {
  const list = join(root, assetListFile);
  const stat = lstatSync(list, { throwIfNoEntry: false });
  if (!stat) return [];
  if (!stat.isFile() || stat.size > 1024 * 1024) {
    throw new AssetError(
      `${assetListFile} must be a regular file up to 1 MiB.`,
      "Replace a link or directory with the file itself.",
    );
  }
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(list, "utf8"));
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : "unknown error";
    throw new AssetError(`${assetListFile} is not valid JSON: ${detail}.`, "Correct the JSON syntax.");
  }
  if (!record(data) || data.version !== 1 || !Array.isArray(data.assets) || Object.keys(data).length !== 2) {
    throw new AssetError(
      `${assetListFile} must contain only "version": 1 and an "assets" array.`,
      'Start from {"version":1,"assets":[]}.',
      "$",
    );
  }
  if (data.assets.length > assetLimits.assets) {
    throw new AssetError(
      `${assetListFile} declares more than ${assetLimits.assets} assets.`,
      "Combine small images into sprite sheets or remove unused assets.",
      "$.assets",
    );
  }
  const seen = new Map<string, number>();
  const assets = data.assets.map((entry: unknown, index: number) => {
    const at = `$.assets[${index}]`;
    const asset = declaration(entry, at);
    const first = seen.get(asset.name);
    if (first !== undefined) {
      throw new AssetError(
        `Duplicate asset name "${asset.name}" at $.assets[${first}] and ${at}.`,
        "Give each asset a unique name.",
        at + ".name",
      );
    }
    seen.set(asset.name, index);
    return Object.freeze(asset);
  });

  const base = realpathSync(root);
  let total = 0;
  for (const [index, asset] of assets.entries()) {
    const at = `$.assets[${index}].file`;
    const file = join(root, asset.file);
    const info = lstatSync(file, { throwIfNoEntry: false });
    if (!info) {
      throw new AssetError(
        `Missing file ${asset.file} for asset "${asset.name}".`,
        `Add the file or correct its path in ${assetListFile}.`,
        at,
      );
    }
    if (!info.isFile() || !realpathSync(file).startsWith(base + sep)) {
      throw new AssetError(
        `Asset "${asset.name}" must use a regular file inside the project: ${asset.file}.`,
        "Copy the file into the project instead of a link.",
        at,
      );
    }
    total += info.size;
    if (info.size > assetLimits.fileBytes || total > assetLimits.totalBytes) {
      throw new AssetError(
        `Asset "${asset.name}" exceeds the size limit of 16 MiB per file or 64 MiB in total.`,
        "Compress or remove large assets.",
        at,
      );
    }
  }
  return Object.freeze(assets);
}

/**
 * Host routes for the asset list in `root`: the manifest at /simwren-assets.json and each file at /assets/NAME.
 * Spread the result into the files of createHost or createRoomHost. Undeclared paths stay unavailable.
 */
export function assetFiles(root = "."): Record<string, [mime: string, file: string | Uint8Array]> {
  const assets = readAssetList(root);
  const manifest = {
    version: 1,
    assets: assets.map(({ file: _file, ...asset }) => ({ ...asset, url: assetUrl(asset.name) })),
  };
  const files: Record<string, [string, string | Uint8Array]> = {
    [assetManifestPath]: ["application/json", Buffer.from(JSON.stringify(manifest))],
  };
  for (const asset of assets) {
    const extension = asset.file.slice(asset.file.lastIndexOf(".") + 1).toLowerCase();
    files[assetUrl(asset.name)] = [formats[asset.type][extension] as string, join(root, asset.file)];
  }
  return files;
}
