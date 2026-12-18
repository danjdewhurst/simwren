import { enablePlugin, type Plugin } from "../../src/plugins.ts";

interface Usage {
  models: number;
  placements: string[];
}

const usage: Plugin<Usage, string> = {
  manifest: { id: "model-usage", version: "1.0.0", api: 1, capability: "studio.inspect" },
  activate() {
    return {
      run({ models, placements }) {
        const used = new Set(placements).size;
        return `${used} of ${models} models in this level · ${placements.length} placements`;
      },
    };
  },
};

export function enableUsage() {
  return enablePlugin({ id: "model-usage", version: "1.0.0", capability: "studio.inspect" }, [usage]);
}
