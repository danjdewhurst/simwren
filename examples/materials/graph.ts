export const ports = ["texture", "colour", "normal", "roughness", "metalness"] as const;
export type Port = (typeof ports)[number];
export const types = {
  texture: "texture",
  colour: "RGB",
  normal: "normal",
  roughness: "scalar",
  metalness: "scalar",
};
export type Graph = {
  version: 1;
  texture: "checker" | "grain";
  colour: string;
  normal: number;
  roughness: number;
  metalness: number;
  links: Record<Port, Port | "">;
};

export const mirror: Graph = {
  version: 1,
  texture: "grain",
  colour: "#41d5c4",
  normal: 0.35,
  roughness: 0.08,
  metalness: 0.86,
  links: { texture: "texture", colour: "colour", normal: "", roughness: "roughness", metalness: "metalness" },
};
export const water: Graph = {
  ...mirror,
  colour: "#197ba6",
  metalness: 0.48,
  normal: 0.6,
  links: { ...mirror.links, texture: "", normal: "normal" },
};

export class GraphError extends Error {
  readonly node: string;
  constructor(node: string, message: string) {
    super(node + " · " + message);
    this.node = node;
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function parseGraph(value: unknown): Graph {
  if (!record(value) || value.version !== 1) throw new GraphError("Graph", "Expected version 1");
  if (!record(value.links)) throw new GraphError("Surface", "Missing connections");
  for (const key of Object.keys(value.links))
    if (!ports.some(port => port === key)) throw new GraphError("Surface", "Unknown input " + key);
  const graph = structuredClone(mirror);
  for (const port of ports) {
    const source: unknown = value.links[port];
    if (source === "") graph.links[port] = "";
    else {
      const output = ports.find(key => key === source);
      if (!output || types[port] !== types[output])
        throw new GraphError("Surface." + port, "Connect a " + types[port] + " output");
      graph.links[port] = output;
    }
    const data = value[port];
    if (port === "texture") {
      if (data !== "grain" && data !== "checker") throw new GraphError(port, "Choose grain or checker");
      graph.texture = data;
    } else if (port === "colour") {
      if (typeof data !== "string" || !/^#[a-f0-9]{6}$/i.test(data))
        throw new GraphError(port, "Expected #rrggbb");
      graph.colour = data;
    } else {
      if (typeof data !== "number" || !Number.isFinite(data) || data < 0 || data > 1)
        throw new GraphError(port, "Expected 0 to 1");
      graph[port] = data;
    }
  }
  return graph;
}
