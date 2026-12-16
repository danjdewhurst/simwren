/** The kind of a declared asset. A sheet is an image divided into equal frames. */
export type AssetType = "image" | "sheet" | "font" | "audio";

/** A source rectangle in image pixels. */
export interface Frame {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A decoded sprite sheet. Frames use zero-based indices in row order from the top left. */
export interface SpriteSheet {
  readonly image: ImageBitmap;
  readonly frameWidth: number;
  readonly frameHeight: number;
  readonly columns: number;
  readonly rows: number;
  readonly count: number;
  frame(index: number): Frame;
}

export type AssetErrorCode = "manifest" | "missing" | "type" | "load" | "format" | "released";

/** A failed asset operation. `asset` is null when the asset list itself failed. */
export class AssetError extends Error {
  readonly code: AssetErrorCode;
  readonly asset: string | null;
  constructor(code: AssetErrorCode, asset: string | null, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "AssetError";
    this.code = code;
    this.asset = asset;
  }
}

/** Load declared assets by name. Each asset loads once until you release it. */
export interface Assets {
  /** Declared names in assets.json order. */
  readonly names: readonly string[];
  image(name: string): Promise<ImageBitmap>;
  sheet(name: string): Promise<SpriteSheet>;
  /** Load a font and add it to document.fonts under its declared family. */
  font(name: string): Promise<FontFace>;
  /** Decode audio with the context of the first call, or a 48 kHz offline context. */
  audio(name: string, context?: BaseAudioContext): Promise<AudioBuffer>;
  /**
   * Release one loaded asset, or all of them without a name. Release closes images, removes fonts from
   * document.fonts and drops audio. A pending load rejects with code "released". A later call loads again.
   */
  release(name?: string): void;
}

interface Entry {
  name: string;
  type: AssetType;
  url: string;
  frameWidth?: number;
  frameHeight?: number;
  family?: string;
}

interface Loaded {
  promise: Promise<unknown>;
  dispose?: () => void;
  released: boolean;
}

const manifestUrl = "/simwren-assets.json";
const types: readonly string[] = ["image", "sheet", "font", "audio"];
const positive = (value: unknown) => Number.isSafeInteger(value) && (value as number) > 0;

function parse(data: unknown) {
  const entries = new Map<string, Entry>();
  const valid =
    typeof data === "object" &&
    data !== null &&
    (data as { version?: unknown }).version === 1 &&
    Array.isArray((data as { assets?: unknown }).assets);
  for (const entry of valid ? (data as { assets: unknown[] }).assets : [null]) {
    const item = entry as Partial<Entry> | null;
    if (
      !item ||
      typeof item.name !== "string" ||
      entries.has(item.name) ||
      typeof item.type !== "string" ||
      !types.includes(item.type) ||
      typeof item.url !== "string" ||
      !item.url.startsWith("/assets/") ||
      (item.type === "sheet" && !(positive(item.frameWidth) && positive(item.frameHeight))) ||
      (item.type === "font" && typeof item.family !== "string")
    ) {
      throw new AssetError(
        "manifest",
        null,
        `The asset list at ${manifestUrl} is invalid. Use the host from the same Simwren version as the browser modules.`,
      );
    }
    entries.set(item.name, item as Entry);
  }
  return entries;
}

/**
 * Fetch the asset list that the Simwren host derives from assets.json. The host serves each declared file at
 * /assets/NAME and nothing else. Load an asset by name with the method for its declared type.
 */
export async function openAssets(options: { signal?: AbortSignal } = {}): Promise<Assets> {
  let data: unknown;
  try {
    const response = await fetch(manifestUrl, { signal: options.signal ?? null });
    if (!response.ok) {
      throw new AssetError(
        "manifest",
        null,
        `The host returned HTTP ${response.status} for ${manifestUrl}. Run the game with simwren dev, rooms or deploy, or add assetFiles() to a custom host.`,
      );
    }
    data = await response.json();
  } catch (error) {
    if (error instanceof AssetError || options.signal?.aborted) throw error;
    throw new AssetError("manifest", null, "Cannot read the asset list. Check the connection and reload.", {
      cause: error,
    });
  }
  const entries = parse(data);
  const loaded = new Map<string, Loaded>();
  let offline: OfflineAudioContext | undefined;

  function find(name: string, type?: AssetType) {
    const entry = typeof name === "string" ? entries.get(name) : undefined;
    if (!entry) {
      const declared = entries.size ? [...entries.keys()].join(", ") : "none";
      throw new AssetError(
        "missing",
        String(name),
        `Asset "${String(name)}" is not declared. Add it to assets.json and restart the host. Declared: ${declared}.`,
      );
    }
    if (type && entry.type !== type) {
      throw new AssetError(
        "type",
        name,
        `Asset "${name}" is declared as ${entry.type}. Load it with assets.${entry.type}("${name}").`,
      );
    }
    return entry;
  }

  async function bytes(entry: Entry) {
    let response: Response;
    try {
      response = await fetch(entry.url);
    } catch (cause) {
      throw new AssetError("load", entry.name, `Cannot fetch asset "${entry.name}". Check the connection.`, {
        cause,
      });
    }
    if (!response.ok) {
      throw new AssetError(
        "load",
        entry.name,
        `The host returned HTTP ${response.status} for asset "${entry.name}" at ${entry.url}. Restart the host after you change assets.json.`,
      );
    }
    return response.blob();
  }

  async function decode<T>(entry: Entry, what: string, run: () => Promise<T>) {
    try {
      return await run();
    } catch (cause) {
      throw new AssetError(
        "format",
        entry.name,
        `Cannot decode asset "${entry.name}" as ${what}. Check the file format.`,
        { cause },
      );
    }
  }

  function load<T>(
    name: string,
    type: AssetType,
    open: (entry: Entry) => Promise<{ value: T; dispose?: () => void }>,
  ): Promise<T> {
    let entry: Entry;
    try {
      entry = find(name, type);
    } catch (error) {
      return Promise.reject(error);
    }
    const cached = loaded.get(name);
    if (cached) return cached.promise as Promise<T>;
    const state: Loaded = { promise: Promise.resolve(), released: false };
    const promise = (async () => {
      const { value, dispose } = await open(entry);
      if (state.released) {
        dispose?.();
        throw new AssetError(
          "released",
          name,
          `Asset "${name}" was released before it loaded. Load it again if you still need it.`,
        );
      }
      state.dispose = dispose;
      return value;
    })();
    state.promise = promise;
    loaded.set(name, state);
    // A failed load can be retried.
    promise.catch(() => {
      if (loaded.get(name) === state) loaded.delete(name);
    });
    return promise;
  }

  async function bitmap(entry: Entry) {
    const blob = await bytes(entry);
    return decode(entry, "an image", () => createImageBitmap(blob));
  }

  function forget(name: string) {
    const state = loaded.get(name);
    if (!state) return;
    loaded.delete(name);
    state.released = true;
    state.dispose?.();
  }

  return Object.freeze<Assets>({
    names: Object.freeze([...entries.keys()]),
    image: name =>
      load(name, "image", async entry => {
        const image = await bitmap(entry);
        return { value: image, dispose: () => image.close() };
      }),
    sheet: name =>
      load(name, "sheet", async entry => {
        const image = await bitmap(entry);
        const frameWidth = entry.frameWidth as number;
        const frameHeight = entry.frameHeight as number;
        const columns = Math.floor(image.width / frameWidth);
        const rows = Math.floor(image.height / frameHeight);
        if (!columns || !rows || image.width % frameWidth || image.height % frameHeight) {
          const size = `${image.width}×${image.height}`;
          image.close();
          throw new AssetError(
            "format",
            name,
            `Sprite sheet "${name}" is ${size} pixels and does not divide into ${frameWidth}×${frameHeight} frames. Correct frameWidth and frameHeight in assets.json or resize the image.`,
          );
        }
        const count = columns * rows;
        const sheet: SpriteSheet = Object.freeze({
          image,
          frameWidth,
          frameHeight,
          columns,
          rows,
          count,
          frame(index: number) {
            if (!Number.isSafeInteger(index) || index < 0 || index >= count) {
              throw new RangeError(`Use a frame index from 0 to ${count - 1} for sprite sheet "${name}".`);
            }
            return {
              x: (index % columns) * frameWidth,
              y: Math.floor(index / columns) * frameHeight,
              width: frameWidth,
              height: frameHeight,
            };
          },
        });
        return { value: sheet, dispose: () => image.close() };
      }),
    font: name =>
      load(name, "font", async entry => {
        const data = await (await bytes(entry)).arrayBuffer();
        const face = await decode(entry, "a font", () => new FontFace(entry.family as string, data).load());
        document.fonts.add(face);
        return { value: face, dispose: () => document.fonts.delete(face) };
      }),
    audio: (name, context) =>
      load(name, "audio", async entry => {
        const data = await (await bytes(entry)).arrayBuffer();
        if (!context) offline ??= new OfflineAudioContext(1, 1, 48_000);
        const target = context ?? (offline as OfflineAudioContext);
        return { value: await decode(entry, "audio", () => target.decodeAudioData(data)) };
      }),
    release(name) {
      if (name === undefined) {
        for (const loadedName of [...loaded.keys()]) forget(loadedName);
        return;
      }
      find(name);
      forget(name);
    },
  });
}
