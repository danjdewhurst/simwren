import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
export function readExport(path: string): unknown {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 4 * 1024 * 1024)
      throw new RangeError("Choose a regular Studio export file of at most 4 MiB.");
    const bytes = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, null);
      if (!count) break;
      offset += count;
    }
    if (offset !== stat.size) throw new Error("File size changed. Save the file and retry.");
    try {
      return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, offset)));
    } catch {
      throw new Error("Invalid UTF-8 or JSON. Choose a Studio project or level export.");
    }
  } finally {
    closeSync(fd);
  }
}
