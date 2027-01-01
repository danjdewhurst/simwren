function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((accept, fail) => {
    resolve = accept;
    reject = fail;
  });
  return { promise, resolve, reject };
}

/**
 * Return ownership synchronously, before any asynchronous startup work.
 * @deprecated Since 0.4.3. See docs/release.md#deprecated-modules.
 */
export interface MatchInstance<T> {
  /** Resolve only after the endpoint passes its readiness probe. */
  ready: Promise<T>;
  /** Resolve on confirmed termination, including a crash or failed spawn. */
  exited: Promise<void>;
  /** Request termination. Capacity stays reserved until exited resolves. */
  stop(): void;
}

/** @deprecated Since 0.4.3. Copy this module into your game. See docs/release.md#deprecated-modules. */
export class AllocationError extends Error {
  readonly code: "capacity" | "draining" | "launch" | "timeout" | "stopping";
  constructor(code: AllocationError["code"], cause?: unknown) {
    super(`Match allocation failed (${code}). Check host status before retry.`, { cause });
    this.code = code;
  }
}

/** @deprecated Since 0.4.3. See docs/release.md#deprecated-modules. */
export interface Assignment<T> {
  readonly endpoint: T;
  readonly exited: Promise<void>;
  /** Call only after match completion. Safe to repeat after reassignment. */
  release(): Promise<void>;
}

/**
 * One authority per match namespace. Instances own idle expiry and notify us via exited.
 * @deprecated Since 0.4.3. Copy this module into your game. See docs/release.md#deprecated-modules.
 */
export function createMatchHost<T>(options: {
  capacity: number;
  timeoutMs: number;
  launch(match: string): MatchInstance<T>;
}) {
  const { capacity, timeoutMs, launch } = options;
  if (!Number.isSafeInteger(capacity) || capacity < 1)
    throw new RangeError("Use a positive integer capacity.");
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2147483647)
    throw new RangeError("Use a timeout from 1 to 2147483647 ms.");

  interface Entry {
    result: Promise<Assignment<T>>;
    done: Promise<void>;
    stopping: boolean;
  }
  const entries = new Map<string, Entry>();
  let draining = false;

  function allocate(match: string): Promise<Assignment<T>> {
    if (typeof match !== "string" || !match.trim() || match.length > 128)
      return Promise.reject(new RangeError("Use a nonblank match ID of at most 128 characters."));
    const current = entries.get(match);
    if (current?.stopping) return Promise.reject(new AllocationError("stopping"));
    if (current) return current.result;
    if (draining) return Promise.reject(new AllocationError("draining"));
    if (entries.size >= capacity) return Promise.reject(new AllocationError("capacity"));

    // Reserve before calling user code, even for a synchronous or reentrant launcher.
    const result = deferred<Assignment<T>>();
    const done = deferred<void>();
    const entry = { result: result.promise, done: done.promise, stopping: false };
    entries.set(match, entry);
    function remove() {
      entries.delete(match);
      done.resolve();
    }

    const deadline = performance.now() + timeoutMs;
    let worker: MatchInstance<T>;
    try {
      worker = launch(match);
    } catch (cause) {
      remove();
      result.reject(new AllocationError("launch", cause));
      return entry.result;
    }

    function release() {
      if (!entry.stopping) {
        entry.stopping = true;
        worker.stop();
      }
      return entry.done;
    }
    function fail(error: AllocationError) {
      clearTimeout(timer);
      result.reject(error);
      release();
    }
    function expire() {
      const remaining = deadline - performance.now();
      if (remaining > 0) timer = setTimeout(expire, Math.ceil(remaining));
      else fail(new AllocationError("timeout"));
    }
    let timer = setTimeout(expire, Math.max(1, Math.ceil(deadline - performance.now())));
    void worker.exited.then(() => {
      clearTimeout(timer);
      entry.stopping = true;
      remove();
      result.reject(new AllocationError("launch"));
    });
    void worker.ready.then(
      endpoint => {
        if (performance.now() >= deadline) return fail(new AllocationError("timeout"));
        clearTimeout(timer);
        result.resolve(Object.freeze({ endpoint, exited: entry.done, release }));
      },
      cause => fail(new AllocationError("launch", cause)),
    );
    return entry.result;
  }

  return {
    allocate,
    get size() {
      return entries.size;
    },
    /** Close admission permanently. Already accepted matches retain their leases. */
    async drain() {
      draining = true;
      await Promise.all(Array.from(entries.values(), entry => entry.done));
    },
  };
}
