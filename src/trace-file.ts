import { linkSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Trace } from "./testing/trace.ts";

/** Publish a complete private trace, without replacing an existing destination. */
export function publishTrace(destination: string, trace: Trace) {
  const temporary = mkdtempSync(join(dirname(destination), ".capture-"));
  try {
    const file = join(temporary, "trace");
    writeFileSync(file, JSON.stringify(trace) + "\n", { flag: "wx", mode: 0o600 });
    linkSync(file, destination);
  } finally {
    try {
      rmSync(temporary, { recursive: true, force: true });
    } catch {
      console.error("Could not remove trace temporary data. Check .capture-* directories.");
    }
  }
}
