/**
 * Version 1 records one match. gameId and rulesRevision are nonblank strings.
 * Tick 0 is initialState and has no input frame. For ticks 1 through steps.length,
 * steps[tick - 1] holds the frame and the state returned by that call to game.step.
 * A round reset does not restart trace ticks. Start a new trace on a roster reset.
 * States and input frames support up to 128 nested JSON containers. Use plain data
 * properties, dense arrays and finite numbers. Use 0 for zero because JSON loses
 * the sign of -0. Keep full traces private to the developer.
 * `restored: true` marks a match that started from restored saved progress. Replay then
 * starts from the recorded initial state instead of game.initial(). Older readers ignore it.
 */
export interface Trace<State = unknown, Input = unknown> {
  readonly version: 1;
  readonly gameId: string;
  readonly rulesRevision: string;
  readonly restored?: true;
  readonly initialState: State;
  readonly steps: readonly TraceStep<State, Input>[];
}

export interface TraceStep<State, Input> {
  /** One command per slot, starting at slot 0. null means no new command. */
  readonly inputs: readonly (Input | null)[];
  readonly expectedState: State;
}

export class TraceValidationError extends Error {
  readonly path: string;
  readonly reason: string;

  constructor(path: string, reason: string, ruleTick?: number, options?: ErrorOptions) {
    const source = ruleTick === undefined ? "trace" : `rule output at tick ${ruleTick}`;
    super(`Invalid ${source} at ${path}: ${reason}`, options);
    this.name = "TraceValidationError";
    this.path = path;
    this.reason = reason;
  }
}

/** @internal Extend a state path in the replay format, for example `$.birds[0].score` or `$["odd key"]`. */
export function fieldPath(path: string, key: string, array: boolean) {
  if (array) return `${path}[${key}]`;
  return /^[A-Za-z_$][\w$]*$/.test(key) ? `${path}.${key}` : `${path}[${JSON.stringify(key)}]`;
}

function isObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object") return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** @internal Check a trace value or a state returned by the selected rules. */
export function validateJson(value: unknown, path: string, ancestors = new Set<object>()): void {
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (Object.is(value, -0)) throw new TraceValidationError(path, "use 0 because JSON loses the sign of -0");
  if (Number.isFinite(value)) return;
  if (!Array.isArray(value) && !isObject(value)) {
    throw new TraceValidationError(path, "expected a JSON value with finite numbers");
  }
  if (Array.isArray(value) && Object.getPrototypeOf(value) !== Array.prototype) {
    throw new TraceValidationError(path, "use a plain array");
  }
  const hook = Object.getOwnPropertyDescriptor(value, "toJSON");
  if (hook && (!("value" in hook) || typeof hook.value === "function")) {
    throw new TraceValidationError(path + ".toJSON", "remove the custom JSON hook");
  }
  if (ancestors.size >= 128) throw new TraceValidationError(path, "limit nesting to 128 containers");
  if (ancestors.has(value)) throw new TraceValidationError(path, "remove the circular reference");
  ancestors.add(value);
  const keys = Object.keys(value);
  const array = Array.isArray(value);
  if (array && keys.length !== value.length) {
    throw new TraceValidationError(path, "use a dense array without extra fields");
  }
  for (const [index, key] of keys.entries()) {
    if (array && key !== String(index)) {
      throw new TraceValidationError(path, "use a dense array without extra fields");
    }
    const child = fieldPath(path, key, array);
    const property = Object.getOwnPropertyDescriptor(value, key);
    if (!property || !("value" in property)) {
      throw new TraceValidationError(child, "use a data property instead of an accessor");
    }
    validateJson(property.value, child, ancestors);
  }
  ancestors.delete(value);
}

function dataField(object: object, key: string | number, path: string): unknown {
  const property = Object.getOwnPropertyDescriptor(object, key);
  if (!property) return undefined;
  if (!property.enumerable || !("value" in property)) {
    throw new TraceValidationError(path, "expected an own enumerable data property");
  }
  return property.value;
}

function validateStep(step: unknown, index: number): void {
  const path = `$.steps[${index}]`;
  if (!isObject(step)) throw new TraceValidationError(path, "expected a step object");
  const inputs = dataField(step, "inputs", `${path}.inputs`);
  if (!Array.isArray(inputs)) {
    throw new TraceValidationError(`${path}.inputs`, "expected an array in slot order");
  }
  validateJson(inputs, `${path}.inputs`);
  validateJson(dataField(step, "expectedState", `${path}.expectedState`), `${path}.expectedState`);
}

/**
 * Check a decoded JSON value without copying it. Throws TraceValidationError
 * at the first invalid field. The game-aware caller checks frame width and
 * passes each non-null command to game.accepts before replay.
 */
export function validateTrace(value: unknown): asserts value is Trace {
  if (!isObject(value)) throw new TraceValidationError("$", "expected a trace object");
  const version = dataField(value, "version", "$.version");
  if (typeof version !== "number" || !Number.isInteger(version)) {
    throw new TraceValidationError("$.version", "expected integer version 1");
  }
  if (version !== 1) {
    throw new TraceValidationError("$.version", `unsupported version ${version}, expected 1`);
  }
  for (const key of ["gameId", "rulesRevision"]) {
    const field = dataField(value, key, `$.${key}`);
    if (typeof field !== "string" || field.trim() === "") {
      throw new TraceValidationError(`$.${key}`, "expected a nonblank string");
    }
  }
  const restored = dataField(value, "restored", "$.restored");
  if (restored !== undefined && restored !== true) {
    throw new TraceValidationError("$.restored", "use true or omit the field");
  }
  validateJson(dataField(value, "initialState", "$.initialState"), "$.initialState");
  const steps = dataField(value, "steps", "$.steps");
  if (!Array.isArray(steps)) throw new TraceValidationError("$.steps", "expected an array");
  for (let index = 0; index < steps.length; index++) {
    validateStep(dataField(steps, index, `$.steps[${index}]`), index);
  }
}

/**
 * Capture the initial state now and each accepted frame and result at record().
 * Invalid data throws TraceValidationError without appending a step. Each
 * snapshot() returns an independent copy of the trace so far. Pass
 * `{ restored: true }` when the initial state holds restored saved progress.
 *
 * @example
 * const recorder = createTraceRecorder("counter", "v1", 0);
 * recorder.record([1, null], 1);
 * const trace = recorder.snapshot();
 */
export function createTraceRecorder<State, Input = unknown>(
  gameId: string,
  rulesRevision: string,
  initialState: State,
  options: { restored?: boolean } = {},
) {
  const start = {
    version: 1 as const,
    gameId,
    rulesRevision,
    ...(options.restored ? { restored: true as const } : {}),
    initialState,
    steps: [] as TraceStep<State, Input>[],
  };
  validateTrace(start);
  const trace = structuredClone(start);

  return {
    record(inputs: readonly (Input | null)[], expectedState: State) {
      const step = { inputs, expectedState };
      validateStep(step, trace.steps.length);
      trace.steps.push(structuredClone(step));
    },
    snapshot(): Trace<State, Input> {
      return structuredClone(trace);
    },
  };
}
