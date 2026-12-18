import type { Level } from "../../src/level3d.ts";
import { analyseRoutes } from "./routes.ts";

self.onmessage = ({ data }: MessageEvent<Level>) => {
  self.postMessage(analyseRoutes(data, 1200));
};
