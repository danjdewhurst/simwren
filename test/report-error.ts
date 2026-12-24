import type { TestContext } from "node:test";

/** Collect errors passed to the browser's reportError, or remove it to test the console fallback. */
export function stubReportError(t: TestContext, available = true, then?: () => void) {
  const reported: unknown[] = [];
  const previous = Object.getOwnPropertyDescriptor(globalThis, "reportError");
  Object.defineProperty(globalThis, "reportError", {
    configurable: true,
    value: available
      ? (error: unknown) => {
          reported.push(error);
          then?.();
        }
      : undefined,
  });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "reportError", previous);
    else Reflect.deleteProperty(globalThis, "reportError");
  });
  return reported;
}
