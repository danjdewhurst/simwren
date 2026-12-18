import assert from "node:assert/strict";
import { test } from "node:test";
import { GraphError, mirror, water, parseGraph } from "../examples/materials/graph.ts";
import { createMaterial } from "../examples/materials/material.ts";

test("versioned materials reject malformed values and incompatible ports by node", () => {
  for (const [node, input] of Object.entries({
    Graph: { ...mirror, version: 2 },
    texture: { ...mirror, texture: "url" },
    normal: { ...water, normal: NaN },
    roughness: { ...mirror, roughness: 1.1 },
    colour: { ...water, colour: "blue" },
    "Surface.normal": { ...water, links: { ...water.links, normal: "texture" } },
    "Surface.texture": { ...water, links: { ...water.links, texture: "missing" } },
    Surface: { ...mirror, links: { ...mirror.links, extra: "colour" } },
  }))
    assert.throws(
      () => parseGraph(input),
      error => error instanceof GraphError && error.node === node,
    );
});
test("one scalar can drive two inputs without aliasing the saved material", () => {
  const graph = parseGraph(JSON.parse(JSON.stringify(mirror)));
  graph.links.metalness = "roughness";
  const instance = createMaterial(graph);
  assert.equal(instance.material.metalness, mirror.roughness);
  assert.equal(instance.material.roughness, mirror.roughness);
  assert.equal(instance.material.color.getHexString(), mirror.colour.slice(1));
  assert(instance.material.map);
  assert.equal(instance.material.normalMap, null);
  assert.equal(mirror.links.metalness, "metalness");
  instance.dispose();
});
test("water scrolls the normal texture on the display clock", () => {
  const instance = createMaterial(water);
  assert.equal(instance.material.map, null);
  instance.update(2);
  assert.deepEqual(instance.material.normalMap?.offset.toArray(), [0.11, 0.18]);
  instance.update(0);
  assert.deepEqual(instance.material.normalMap?.offset.toArray(), [0, 0]);
  instance.dispose();
});
