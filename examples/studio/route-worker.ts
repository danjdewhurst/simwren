import type { Project } from "../../src/project3d.ts";
import { analyseProjectRoutes } from "./routes.ts";

self.onmessage = ({ data }: MessageEvent<Project>) => {
  self.postMessage(analyseProjectRoutes(data, 1200));
};
