import type { PrivateGame } from "../../src/game.ts";
import {
  createInventory,
  type Catalogue,
  type InventoryCommand,
  type InventoryState,
  type InventoryView,
} from "../../src/inventory.ts";

export const workshop: Catalogue = {
  revision: "workshop-1",
  slots: 2,
  capacity: 2,
  equipment: ["hand"],
  items: [
    { id: "wood", limit: 2, slot: null },
    { id: "stone", limit: 2, slot: null },
    { id: "axe", limit: 1, slot: "hand" },
    { id: "pick", limit: 1, slot: "hand" },
  ],
  resources: [
    { id: "tree", yield: { item: "wood", count: 3 } },
    { id: "rock", yield: { item: "stone", count: 1 } },
  ],
  recipes: [
    {
      id: "axe",
      inputs: [
        { item: "wood", count: 1 },
        { item: "stone", count: 1 },
      ],
      output: { item: "axe", count: 1 },
    },
  ],
};
export const inventory = createInventory(workshop);
export const game: PrivateGame<InventoryState, InventoryCommand, InventoryView> = {
  ...inventory,
  tickMs: 100,
};
export const frames: InventoryCommandFrame[] = [
  [
    { type: "collect", resource: "tree" },
    { type: "collect", resource: "tree" },
  ],
  [null, { type: "collect", resource: "rock" }],
  [{ type: "transfer", item: "wood", count: 1, to: 1 }, null],
  [null, { type: "craft", recipe: "axe" }],
  [null, { type: "equip", item: "axe" }],
];
type InventoryCommandFrame = (InventoryCommand | null)[];
