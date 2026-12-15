import { linkSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Trace } from "./testing/trace.ts";

export const maxTraceBytes = 16 * 1024 * 1024;

/** Publish a complete private trace, without replacing an existing destination. */
export function publishTrace(destination: string, trace: Trace) {
  const data = JSON.stringify(trace) + "\n";
  if (Buffer.byteLength(data) > maxTraceBytes) throw new RangeError("Trace exceeds 16 MiB.");
  const directory = realpathSync.native(dirname(destination));
  const temporary = mkdtempSync(join(directory, ".capture-"));
  try {
    const file = join(temporary, "trace");
    writeFileSync(file, data, { flag: "wx", mode: 0o600 });
    linkSync(file, destination);
  } finally {
    try {
      rmSync(temporary, { recursive: true, force: true });
    } catch {
      console.error("Could not remove trace temporary data. Check .capture-* directories.");
    }
  }
}
