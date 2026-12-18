/** One explicit host grant. Versions are exact, with no fallback to newer rules. */
export interface PluginRequest {
  readonly id: string;
  readonly version: string;
  readonly capability: "studio.inspect" | "game.step";
}

export interface Plugin<Input, Output> {
  readonly manifest: PluginRequest & { readonly api: 1 };
  activate(): {
    run: (input: Input) => Output;
    dispose?(): undefined;
  };
}

export class PluginError extends Error {
  readonly code:
    | "invalid"
    | "unavailable"
    | "ambiguous"
    | "incompatible"
    | "denied"
    | "activation"
    | "unloaded"
    | "execution"
    | "disposal";

  constructor(code: PluginError["code"], message: string, cause?: unknown) {
    super(message, { cause });
    this.name = "PluginError";
    this.code = code;
  }
}

// JavaScript extensions can bypass the synchronous TypeScript contract.
function synchronous<T>(value: T, onLate?: (result: T) => void): T {
  if (typeof (value as { then?: unknown } | null)?.then === "function") {
    void Promise.resolve(value)
      .then(onLate)
      .catch(() => {});
    throw new TypeError("Plugin hooks must complete synchronously.");
  }
  return value;
}

/** Activate one trusted, locally supplied definition. The host chooses the input projection. */
export function enablePlugin<Input, Output>(
  request: PluginRequest,
  available: readonly Plugin<Input, Output>[],
) {
  if (
    !request ||
    typeof request.id !== "string" ||
    !/^[a-z][a-z0-9.-]*$/.test(request.id) ||
    typeof request.version !== "string" ||
    !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(request.version) ||
    (request.capability !== "studio.inspect" && request.capability !== "game.step")
  ) {
    throw new PluginError("invalid", "Specify a plugin ID, numeric x.y.z version and supported capability.");
  }
  const { id, version, capability } = request;
  const named = available.filter(p => p?.manifest?.id === id);
  if (!named.length) throw new PluginError("unavailable", `Supply the trusted plugin ${id}.`);
  const matches = named.filter(p => p.manifest.version === version);
  if (matches.length > 1) throw new PluginError("ambiguous", `Supply only one copy of ${id}@${version}.`);
  const plugin = matches[0];
  if (plugin?.manifest.api !== 1)
    throw new PluginError("incompatible", `Use ${id}@${version} for plugin API 1.`);
  if (plugin.manifest.capability !== capability)
    throw new PluginError("denied", `${id} does not declare ${capability}. Check the host grant.`);

  let instance: ReturnType<typeof plugin.activate> | undefined;
  try {
    instance = synchronous(plugin.activate(), late => late?.dispose?.());
    if (
      typeof instance?.run !== "function" ||
      (instance.dispose !== undefined && typeof instance.dispose !== "function")
    ) {
      throw new TypeError("Expected run and an optional dispose function.");
    }
  } catch (cause) {
    try {
      if (typeof instance?.dispose === "function") synchronous(instance.dispose());
    } catch {
      // Keep the original validation error even when cleanup also fails.
    }
    throw new PluginError("activation", `Cannot activate ${id}. Check its factory.`, cause);
  }
  return {
    run: (input: Input): Output => {
      if (!instance) throw new PluginError("unloaded", `Enable ${id} before use.`);
      try {
        return synchronous(instance.run(input));
      } catch (cause) {
        throw new PluginError("execution", `Check the ${id} handler and its input.`, cause);
      }
    },
    unload(): void {
      const active = instance;
      instance = undefined;
      try {
        synchronous(active?.dispose?.());
      } catch (cause) {
        throw new PluginError("disposal", `Check cleanup for ${id}.`, cause);
      }
    },
  };
}
