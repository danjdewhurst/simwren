// Custom hosts map simwren/ui to one URL. Keep its private modules inside that file.
import { build } from "esbuild";

await build({
  entryPoints: ["src/client/ui.ts"],
  outfile: "dist/src/client/ui.js",
  bundle: true,
  format: "esm",
  target: "es2023",
});
