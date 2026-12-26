import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, realpathSync } from "node:fs";
import { join, sep } from "node:path";

/** Image, sprite sheet, font or audio file that the browser loads by name. Paths are relative to the project. */
export type AssetDeclaration =
  | { name: string; type: "image" | "audio"; file: string }
  | { name: string; type: "sheet"; file: string; frameWidth: number; frameHeight: number }
  | { name: string; type: "font"; file: string; family: string };

/** A rejected asset list or file. `path` locates the field in assets.json when one is at fault. */
export class AssetListError extends Error {
  readonly code = "assets";
  readonly reason: string;
  readonly nextStep: string;
  readonly path: string | undefined;
  constructor(reason: string, nextStep: string, path?: string) {
    super(reason + " " + nextStep);
    this.name = "AssetListError";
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

/** The lower case extension after the last dot in the final segment, or "" for a file without one. */
function extensionOf(file: string) {
  const dot = file.lastIndexOf(".");
  return dot > file.lastIndexOf("/") ? file.slice(dot + 1).toLowerCase() : "";
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function frameSize(entry: Record<string, unknown>, key: "frameWidth" | "frameHeight", at: string) {
  const value = entry[key];
  if (!Number.isSafeInteger(value) || (value as number) < 1 || (value as number) > assetLimits.frameSize) {
    throw new AssetListError(
      `${at}.${key} must be a whole number of pixels from 1 to ${assetLimits.frameSize}.`,
      `Set ${key} to the size of one frame in ${assetListFile}.`,
      `${at}.${key}`,
    );
  }
  return value as number;
}

function declaration(entry: unknown, at: string): AssetDeclaration {
  const fix = `Correct ${at} in ${assetListFile}.`;
  if (!record(entry)) throw new AssetListError(`${at} must be an object.`, fix, at);
  const { name, type, file } = entry;
  if (typeof name !== "string" || name.length > assetLimits.nameLength || !namePattern.test(name)) {
    throw new AssetListError(
      `${at}.name must have 1 to ${assetLimits.nameLength} letters, digits, underscores or hyphens and start with a letter or digit.`,
      "Choose a short name such as hero or jump-sound.",
      at + ".name",
    );
  }
  if (typeof type !== "string" || !Object.hasOwn(formats, type)) {
    throw new AssetListError(
      `Asset "${name}" has an unknown type.`,
      'Use "image", "sheet", "font" or "audio".',
      at + ".type",
    );
  }
  const kind = type as AssetDeclaration["type"];
  for (const key of Object.keys(entry)) {
    if (!fields[kind].includes(key)) {
      throw new AssetListError(
        `Asset "${name}" has an unknown field ${key}.`,
        `Use only ${fields[kind].join(", ")} for the ${kind} type.`,
        `${at}.${key}`,
      );
    }
  }
  if (typeof file !== "string" || file.length > 256 || !filePattern.test(file)) {
    throw new AssetListError(
      `Asset "${name}" needs a relative file path inside the project.`,
      'Use up to 256 characters: ASCII letters, digits, dots, hyphens and underscores between forward slashes. Start each segment with a letter, digit or underscore, for example "assets/hero.png".',
      at + ".file",
    );
  }
  if (!Object.hasOwn(formats[kind], extensionOf(file))) {
    throw new AssetListError(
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
    // An absent family defaults to the name. A present family, including null, must be a valid string.
    const family = Object.hasOwn(entry, "family") ? entry.family : name;
    if (typeof family !== "string" || !familyPattern.test(family) || !family.trim()) {
      throw new AssetListError(
        `Asset "${name}" has an invalid font family.`,
        "Use 1 to 64 letters, digits, spaces, underscores or hyphens, or omit family to use the name.",
        at + ".family",
      );
    }
    return { name, type: kind, file, family };
  }
  return { name, type: kind, file };
}

function errorCode(error: unknown) {
  return error instanceof Error && "code" in error ? String(error.code) : "unknown error";
}

// O_NOFOLLOW makes open fail on a link in the final segment. Windows has no such flag, so lstat checks first.
// O_NONBLOCK stops a named pipe from blocking the open. It has no effect on a regular file.
/** @internal Shared with the deploy stage. */
export const noFollow = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

/**
 * Open one declared file without following a final link and check that it is a regular file inside `base`.
 * A hard link to another file is not detected: it is a regular file with the same content as its target.
 */
function openAsset(root: string, base: string, asset: AssetDeclaration, at: string) {
  const file = join(root, asset.file);
  const outside = () =>
    new AssetListError(
      `Asset "${asset.name}" must use a regular file inside the project: ${asset.file}.`,
      "Copy the file into the project instead of a link.",
      at,
    );
  let fd: number;
  try {
    if (!lstatSync(file).isFile() || !realpathSync(file).startsWith(base + sep)) throw outside();
    fd = openSync(file, noFollow);
  } catch (error) {
    if (error instanceof AssetListError) throw error;
    const code = errorCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") {
      throw new AssetListError(
        `Missing file ${asset.file} for asset "${asset.name}".`,
        `Add the file or correct its path in ${assetListFile}.`,
        at,
      );
    }
    if (code === "ELOOP" || code === "EMLINK") throw outside();
    throw new AssetListError(
      `Cannot read ${asset.file} for asset "${asset.name}": ${code}.`,
      "Check the file permissions.",
      at,
    );
  }
  try {
    const info = fstatSync(fd);
    if (!info.isFile()) throw outside();
    return { fd, size: info.size };
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

function tooLarge(asset: AssetDeclaration, at: string) {
  return new AssetListError(
    `Asset "${asset.name}" exceeds the size limit of 16 MiB per file or 64 MiB in total.`,
    "Compress or remove large assets.",
    at,
  );
}

/** Check the list and each file. With `read`, return the bytes of each file, read once from its open handle. */
function loadAssets(root: string, read: boolean) {
  const list = join(root, assetListFile);
  let data: unknown;
  try {
    const stat = lstatSync(list, { throwIfNoEntry: false });
    if (!stat) return { assets: Object.freeze([]) as readonly AssetDeclaration[], bytes: [] };
    if (!stat.isFile() || stat.size > 1024 * 1024) {
      throw new AssetListError(
        `${assetListFile} must be a regular file up to 1 MiB.`,
        "Replace a link or directory with the file itself.",
      );
    }
    const fd = openSync(list, noFollow);
    let text: string;
    try {
      text = readFileSync(fd, "utf8");
    } finally {
      closeSync(fd);
    }
    try {
      data = JSON.parse(text);
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : "unknown error";
      throw new AssetListError(`${assetListFile} is not valid JSON: ${detail}.`, "Correct the JSON syntax.");
    }
  } catch (error) {
    if (error instanceof AssetListError) throw error;
    const code = errorCode(error);
    if (code === "ELOOP" || code === "EMLINK") {
      throw new AssetListError(
        `${assetListFile} must be a regular file up to 1 MiB.`,
        "Replace a link or directory with the file itself.",
      );
    }
    throw new AssetListError(`Cannot read ${assetListFile}: ${code}.`, "Check the file permissions.");
  }
  if (!record(data) || data.version !== 1 || !Array.isArray(data.assets) || Object.keys(data).length !== 2) {
    throw new AssetListError(
      `${assetListFile} must contain only "version": 1 and an "assets" array.`,
      'Start from {"version":1,"assets":[]}.',
      "$",
    );
  }
  if (data.assets.length > assetLimits.assets) {
    throw new AssetListError(
      `${assetListFile} declares more than ${assetLimits.assets} assets.`,
      "Combine small images into sprite sheets or remove unused assets.",
      "$.assets",
    );
  }
  const seen = new Map<string, number>();
  const assets: AssetDeclaration[] = data.assets.map((entry: unknown, index: number) => {
    const at = `$.assets[${index}]`;
    const asset = declaration(entry, at);
    const first = seen.get(asset.name);
    if (first !== undefined) {
      throw new AssetListError(
        `Duplicate asset name "${asset.name}" at $.assets[${first}] and ${at}.`,
        "Give each asset a unique name.",
        at + ".name",
      );
    }
    seen.set(asset.name, index);
    return Object.freeze(asset);
  });

  let base: string;
  try {
    base = realpathSync(root);
  } catch (error) {
    throw new AssetListError(`Cannot resolve the project directory: ${errorCode(error)}.`, "Check the path.");
  }
  let total = 0;
  const bytes: Uint8Array[] = [];
  for (const [index, asset] of assets.entries()) {
    const at = `$.assets[${index}].file`;
    const { fd, size } = openAsset(root, base, asset, at);
    try {
      total += size;
      if (size > assetLimits.fileBytes || total > assetLimits.totalBytes) throw tooLarge(asset, at);
      if (!read) continue;
      let body: Uint8Array;
      try {
        body = readFileSync(fd);
      } catch (error) {
        throw new AssetListError(
          `Cannot read ${asset.file} for asset "${asset.name}": ${errorCode(error)}.`,
          "Check the file permissions.",
          at,
        );
      }
      // The file can grow between fstat and the read.
      total += body.byteLength - size;
      if (body.byteLength > assetLimits.fileBytes || total > assetLimits.totalBytes)
        throw tooLarge(asset, at);
      bytes.push(body);
    } finally {
      closeSync(fd);
    }
  }
  return { assets: Object.freeze(assets) as readonly AssetDeclaration[], bytes };
}

/**
 * Read and check assets.json in `root`. A project without the file has no assets.
 * Throws AssetListError for an invalid list, a duplicate name or a missing, linked, unreadable or oversized file.
 */
export function readAssetList(root = "."): readonly AssetDeclaration[] {
  return loadAssets(root, false).assets;
}

/**
 * Host routes for the asset list in `root`: the manifest at /simwren-assets.json and each file at /assets/NAME.
 * Spread the result into the files of createHost or createRoomHost. Undeclared paths stay unavailable.
 * The function reads each file once and returns its bytes. Reuse the result for a second host to share them.
 */
export function assetFiles(root = "."): Record<string, [mime: string, file: string | Uint8Array]> {
  const { assets, bytes } = loadAssets(root, true);
  const manifest = {
    version: 1,
    assets: assets.map(({ file: _file, ...asset }) => ({ ...asset, url: assetUrl(asset.name) })),
  };
  const files: Record<string, [string, string | Uint8Array]> = {
    [assetManifestPath]: ["application/json", Buffer.from(JSON.stringify(manifest))],
  };
  for (const [index, asset] of assets.entries()) {
    files[assetUrl(asset.name)] = [
      formats[asset.type][extensionOf(asset.file)] as string,
      bytes[index] as Uint8Array,
    ];
  }
  return files;
}
