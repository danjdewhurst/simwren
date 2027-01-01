# Studio project format

[Reference](reference.md) · [Install the SDK](reference.md#use-the-sdk) · [Examples by task](examples.md) · [Studio MCP](studio-mcp.md) · [Layout generation](layout.md)

[Studio projects](#studio-projects) · [Studio levels](#studio-levels) · [Studio NPCs](#studio-npcs) · [Studio quests](#studio-quests) · [Studio player panels](#studio-player-panels) · [Custom Studio rules](#custom-studio-rules)

For private multiplayer, choose **Export game** and [publish the original archive](deploy.md#publish-a-studio-game) with the matching SDK.

## Studio projects

`readProject(text)` from `simwren/project3d` validates a UTF-8 JSON string. `parseProject(value)` validates decoded data. Both return an independent project or throw on invalid input. The raw text and normalised project each have a 4 MiB limit. For decoded data only the normalised size can be checked.

A project has `projectVersion: 1`, a shared `assets` array, an ordered `levels` array of 1–16 entries and a `start` level ID. Each entry has the level fields below except `version` and `assets`, plus a unique `id` of 1–32 ASCII letters, digits, underscores or hyphens. Object references use asset IDs. Rename and reorder levels without changing their IDs. Revalidate all levels after a library edit.

Optional `prefabs` holds up to 128 flat templates. Each has a unique trimmed `name` (1–48 UTF-16 units) and 1–128 ordinary `objects` without groups. Coordinates use the original terrain grid. A level’s optional `instances` array associates each linked `group` with its template `name`. The optional flag `independent: true` requests local channel allocation for new circuit members. Group members in level order must match template order, assets, relative positions and rotations after translation and quarter turns. The first member defines the transform. Each instance has an `overrides` array with one list per member. Each list names the fields that use local values from the level object, even if the values match the template. Allowed keys are `scale`, `role`, `channel`, `shape`, `gravity`, `bounce`, `mass`, `friction`, `impulseX`, `impulseZ`, `joint`, `anchorX`, `anchorZ`, `limit`, `breakImpulse` and `elevation`. Other values must match the template. See the [prefab example](https://github.com/danjdewhurst/simwren/blob/main/examples/studio/README.md#reuse-a-prefab). The standalone result contains resolved objects and omits links.

A project level can declare up to 128 `exits`, for example `[{"x":10,"z":8,"condition":"complete","destination":"level-2","spawn":1}]`. Use distinct walkable interior cells away from spawn points. Each destination must name another level ID. Cycles are valid. The zero-based spawn index (0 or 1) selects the first player's start. Use `touch` for immediate travel or `complete` to require a level win first. The [Studio guide](https://github.com/danjdewhurst/simwren/blob/main/examples/studio/README.md#connect-levels) describes shared checkpoints. Standalone levels omit exits.

A standalone version 1 level becomes a project with start ID `level-1`. Mixed formats and broken references fail. Call `projectLevel(project, id)` on a validated project for a detached standalone level with the shared assets. Omit the ID to select the start. Save with `JSON.stringify(project)`.

## Studio levels

The optional `appearance` field uses the exported `Appearance` type. Supply all five fields. Defaults are `{ sun: "west", shadows: "standard", fog: "clear", particles: "none", reduced: false }`. Other choices are east, north or south for sun, low or off for shadows, mist or dusk for fog and snow or fireflies for particles. Reduced effects disable shadows and particles. Studio checks the browser motion preference at scene load. The simulation ignores these settings. Older editors drop them on save.

The optional `environment` field adds a calendar with days, seasons, weather and wind. It holds the six integers of the [environment module](sdk-rules.md#environment): `ticksPerDay`, `daysPerSeason`, `weatherTicks`, `seed`, `westWind` and `eastWind`.

The optional `npc` field adds one [computer-controlled explorer](#studio-npcs).

The optional `simwren/level3d` module works in Node.js and the browser without Three.js. For example, load a Studio export in Node.js and inspect the player starts.

<!-- guide: sdk -->
```ts
import { readFileSync } from "node:fs";
import { compileLevel, parseLevel } from "simwren/level3d";
import { enterWorld } from "simwren/world3d";

const level = parseLevel(JSON.parse(readFileSync("level.json", "utf8")));
const world = compileLevel(level);
console.log(enterWorld(world));
```

`parseLevel(input)` accepts a decoded JSON value and returns an independent, editable `Level`. `compileLevel(level)` repeats validation and returns a detached, frozen [World](sdk-3d.md#terrain-and-scene-entry). The level name becomes the world ID. Each box has its asset ID as its kind and rises from the terrain at its centre. Keep the level for visuals and gem positions. Both functions throw `TypeError` or `RangeError` on invalid data.

| Version 1 field | Required data |
| --- | --- |
| `version`, `name` | The number `1` and a nonblank name of at most 64 characters. |
| `heights` | 17 rows of 21 heights from 0 to 3 m in 0.25 m steps. Use `heights[z][x]` with origin (0, 0) and 1 m spacing. |
| `assets` | Up to 16 reusable `Asset` records. Each has a unique `id` of 1–32 ASCII letters, digits, underscores or hyphens, a `#rrggbb` string in `color`, full `width` and `depth` of 0.1–8 m, `height` of 0.5–8 m and a `vertices` array. |
| `objects` | Up to 128 `Placement` records. Each adds an `asset` ID to a `Cell`. The axis-aligned footprints must fit the terrain and may touch but cannot overlap. A rounding error of up to 1e-9 m counts as contact. |
| `spawns`, `gems` | Exactly two player starts in slot order and 1–32 gems (0–32 with custom rules). Use distinct cells with a slope at most 0.75 and space for the player footprint. |

A `Cell` has integer `x` from 1 to 19 and integer `z` from 1 to 15. Validation checks each marker locally. Test the paths between them in play.

The built-in IDs `pine`, `oak`, `rock` and `crate` require empty vertex arrays. OBJ models store a flat list of XYZ triples, three per nondegenerate triangle. X and Z run from −0.5 to 0.5 and Y from 0 to 1. Multiply each axis by its model dimension. OBJ limits are 2,048 triangles per asset and 8,192 across the library. A glTF asset uses an empty vertex array plus `gltf`, the base64 encoding of a complete GLB or JSON glTF file. Allow 32,768 triangles across the glTF library. All placed copies together may use up to 32,768 imported triangles. See the [Studio guide](https://github.com/danjdewhurst/simwren/blob/main/examples/studio/README.md) for format limits.

Optional placement properties extend version 1. Existing levels default to static objects with unit scale and no rotation. Older editors may discard these properties. Use the new host for interactive exports.

| Field | Meaning |
| --- | --- |
| `rotation`, `scale`, `group` | Y rotation in degrees (0, 90, 180 or 270), uniform multiplier 0.25–4, optional editor group ID (1–24 ASCII letters, digits, underscores or hyphens). |
| `role`, `channel` | Omit role for static scenery or choose `switch`, `trigger`, `door`, `lift`, `objective` or `dynamic`. Signals use integer channels 1–8 (default 1). |
| `shape`, `gravity`, `bounce` | Dynamic body footprint (`box` or `ball`), gravity 1–30 m/s² and restitution 0–1. Defaults are box, 10 and 0. |
| `mass`, `friction` | Dynamic body mass 0.25–100 kg and friction coefficient 0–1. Defaults after opt-in are 1 and 0.4. |
| `impulseX`, `impulseZ` | Initial world-axis impulses, −20 to 20 N·s each. Both default to zero. |
| `joint`, `anchorX`, `anchorZ` | Optional `hinge` or `suspension` on a dynamic box. Supply both integer offsets in metres (−18 to 18) from the body to a static object's centre, before quarter turns and independent of scale. The target must exist in the same scene or template. |
| `limit` | Required with a joint only. Hinge angle on each side of rest (0.05–180 degrees) or maximum deck descent (0.05–5 m). Suspension requires a higher anchor top and zero horizontal impulses. |
| `breakImpulse` | Optional threshold on a dynamic body (0.1–1000 N·s, inclusive). Omit for no break. A joint releases its body. A free body disappears. |
| `elevation` | Rest height above terrain for a joint, initial drop for a dynamic body or vertical travel for a lift, 0–5 m. Defaults are 0 and 2 respectively. |

Any of the four momentum fields enables [momentum and stacking](https://github.com/danjdewhurst/simwren/blob/main/examples/studio/README.md#momentum-yard) on a dynamic body. Omit all four and the joint for direct pushes. Opted-in snapshots add `vx` and `vz` in m/s. Balls record rotation in radians. Travel along X changes `rollZ` and travel along Z changes `rollX`.

[Joint physics](https://github.com/danjdewhurst/simwren/blob/main/examples/studio/README.md#joints-and-breaks) uses the same 50 ms steps. Hinge snapshots can add `yaw` relative to the authored angle (radians) and `omega` (radians per second). The first break sets `broken: true` on the object for this attempt. Optional scene `debris` records up to eight burst origins with tick age 0–14. Debris has no contacts.

`compileLevel` returns transformed static boxes in placement order. Studio uses the placement metadata to replace these boxes with gameplay contacts at runtime. Its snapshots include player participation and per-object positions, vertical speeds and activation flags. Use matching Studio client and host versions.

`importOBJ(text, id, color)` returns one `Asset` for the library. Supply at most 524,288 characters of OBJ text with Y up. Use three coordinates per `v` and convex `f` faces with positive or relative negative position indices. The importer splits each face into a fan of triangles and skips empty ones, so a face can have a vertex on a straight edge. A face with no area throws. The importer ignores materials, UVs and normals, and fetches no files. It scales the longest horizontal side to 1 m and clamps each dimension to the allowed range. Invalid geometry or metadata throws `TypeError` or `RangeError`.

## Studio NPCs

A level can have one `npc`. The match host moves it. This example patrols between its start and two waypoints, and follows a red player that it sees or remembers.

<!-- guide: data -->
```json
{
  "x": 8, "z": 10, "behaviour": "tree",
  "waypoints": [{ "x": 5, "z": 5 }, { "x": 12, "z": 5 }],
  "tree": {
    "sight": 8, "hearing": 4, "memory": 30, "budget": 4,
    "factions": ["red", "blue"], "red": -2, "blue": 2,
    "branches": [
      { "sense": "sight", "attitude": "hostile", "action": "follow", "change": 0 },
      { "sense": "memory", "attitude": "hostile", "action": "follow", "change": 0 }
    ]
  }
}
```

| Field | Value |
| --- | --- |
| `x`, `z` | Start cell. X is 1–19 and Z is 1–15. Use a slope of at most 0.75 outside every object. |
| `behaviour` | `idle` stays at the start. `patrol` walks through the waypoints and back to the start. `chase` follows the nearest player. `tree` uses the behaviour tree. |
| `waypoints` | 0–16 cells in patrol order. The array is required, also when it is empty. |
| `tree` | Required for `tree`. Other behaviours keep it but do not use it. |

For a level that ends when the NPC catches a player, set `"behaviour": "chase"` and add a `{"caught": true}` [rule](#custom-studio-rules). An idle NPC also catches a player who walks into it.

All numbers in a tree are integers. Supply every field.

| Tree field | Value |
| --- | --- |
| `sight`, `hearing` | Range of each sense in metres, 0–25. Zero turns the sense off. Obstacles block sight. The NPC hears only players that move, also through obstacles. |
| `memory` | Further ticks to remember the last position of a player, 0–200. |
| `budget` | Branch checks for each tick, 1–8. The NPC waits if the checks run out before the last branch. |
| `factions` | Two values, `red` or `blue`: one for player 1, then one for player 2. |
| `red`, `blue` | First score of a player of that faction, −10 to 10. A negative score is hostile, zero is neutral and a positive score is friendly. |
| `branches` | 1–8 branches in order of priority. Each tick runs the first one that matches. If none matches, the NPC patrols. |

| Branch field | Value |
| --- | --- |
| `sense` | `sight`, `hearing` or `memory`. A `memory` branch matches only a player that the NPC no longer sees or hears. |
| `attitude` | `any`, `hostile`, `neutral` or `friendly`. The score of the player must match. |
| `action` | `follow` the nearest matching player, `wait` or `patrol`. |
| `change` | Added to the score of that player after each match, −10 to 10. Scores stay from −10 to 10. |

A new match, a retry or a return to the level resets the NPC, its memory and the scores. See the [Studio guide](https://github.com/danjdewhurst/simwren/blob/main/examples/studio/README.md#npc-routes) for routes, doors and the editor.

## Studio quests

A level may include one `quest` with `scope` (`shared` or `individual`), an opening `objective` and 1–32 `branches`. Each branch requires all six string fields below. Text has no outer spaces.

| Field | Value |
| --- | --- |
| `id`, `from` | Unique branch ID and parent ID, each 1–32 characters. Only the root uses the reserved ID `start`. |
| `choice` | Button label, 1–48 characters, unique among siblings. |
| `objective` | Next objective or final text. All objectives have 1–160 characters. |
| `when` | Empty or a rule variable name. The host checks for true or nonzero before the frame. |
| `reward` | Empty or a collectible name of up to 48 characters. Names identify rewards within a quest. |

The host reserves panel index 12 for quests. The button index identifies the branch in declaration order. The host checks the visit, level, current parent and prerequisite. A level transition or reset takes priority over choices. A new match clears the journal. Retry, Restart and return visits preserve paths and rewards. The level definition lists all possible branches and rewards publicly. A snapshot exposes only the current shared or own card.

The optional host-only `journal` array stores level ID, owner (slot or −1 for shared), ordered branch IDs and unique rewards. Use the same project revision and seat identities to restore it. The [quest tests](https://github.com/danjdewhurst/simwren/blob/main/test/studio-quest.test.ts) round-trip the journal with the version 1 save codec and `playerGame(project).acceptsJournal`, then compare each frame with replay. Keep this whole-match data private. Never put it in a player's profile or accept it from a client. Studio holds live progress in memory and does not write it to disk.

Private room resume restores the same seat. Studio and standalone local sockets lack identity proof. They keep shared progress but retire a departed seat's started individual quests for the rest of the match. A replacement cannot inspect those paths or claim those rewards again. The absent card reveals that the former player started the quest. If the first choice was unique, its reward is therefore inferable. Use private rooms when this matters.

## Studio player panels

An optional level field `panels` contains 1–12 panels in display and keyboard order. Each panel has five required fields. The [sample](https://github.com/danjdewhurst/simwren/blob/main/examples/studio/sample.ts) includes a ranger who offers two items.

| Field | Value |
| --- | --- |
| `layout` | `Menu`, `HUD`, `Inventory` or `Dialogue` |
| `text` | 1–180 characters of plain text. Insert `{page}`, `{item}`, `{gems}` or `{rule.NAME}`. Braces mark bindings only. |
| `page` | Up to 32 characters. Empty matches all pages. Players start on `start`. |
| `when` | Empty or one binding name without braces. Empty means no extra condition. Zero, false and empty values hide the panel. |
| `buttons` | Up to four objects with `label` (1–48 characters), `page` (1–32 characters, a defined page or `start`) and `item` (up to 32 characters). Empty item retains the current item. |

Use exact case and omit outer spaces. Gems count team pickups. Rule names refer to public level variables. Players send only `{scene, visit, panel, button}` with the current scene ID, host visit token and zero-based indices. The host rejects stale choices and choices after a win or loss. The server resolves the visible action for the sender before movement. A choice takes one input tick. It can change only the sender's page and single inventory slot. A transition, retry or restart takes precedence and resets both interfaces.

Panel definitions, item options and rule values are public. Only the recipient's snapshot includes their current `personal: {page, item}` when panels exist. A seat change clears that seat's private values in linked games and games with a calendar or quest on the start level. Other single-level matches reset for everyone on roster changes. Private Docker rooms preserve the choice on a valid seat resume. Local hosts do not authenticate players or save choices. Older editors drop panels on save. Update both editor and host.

## Custom Studio rules

Add an optional `rules` object to a level. Its TypeScript type is `Rules` from `simwren/level3d`. With rules, only an explicit outcome ends play. Without rules, collect every gem and reach every objective as before. Use a current host and editor together. Older versions can discard rules.

For a trigger at (4, 4), this example awards a win on the second activation.

<!-- guide: fragment -->
```json
{
  "variables": [{ "name": "visits", "initial": 0 }],
  "handlers": [
    {
      "on": { "role": "trigger", "x": 4, "z": 4, "active": true },
      "conditions": [],
      "actions": [{ "add": "visits", "amount": 1 }]
    },
    {
      "on": { "role": "trigger", "x": 4, "z": 4, "active": true },
      "conditions": [{ "variable": "visits", "equals": 2 }],
      "actions": [{ "outcome": "win" }]
    }
  ]
}
```

- Declare 0–32 variables. Each unique, case-sensitive name starts with an ASCII letter and has up to 31 more ASCII letters, digits or underscores. The initial value fixes the type to boolean or safe integer. Use 0 instead of -0 in rule values for JSON replay. Both players share variables and channel overrides for one level. Each game reset restores initial values, clears overrides and clears the outcome.
- Give `on` one of four forms: a cell as above, `{"gems":3}`, `{"caught":true}` or `{"seconds":60}`. The last three have no cell and no `active` field. See the table below.
- After movement and physics, sample all switch toggles, trigger presses and releases, and first objective contacts. Match a change to the specified `active` value at the exact role and cell. Objectives only activate. Update references in the file if a source moves. If an object is missing, the error names the first rule that needs it and the cell.
- Check 1–64 handlers once each in file order, even for simultaneous contacts. All 0–8 conditions must pass. Compare a variable to a same-type literal as above, or check a channel with `{"channel":2,"active":true}`. Channels 1–8 start each tick with the combined switch and trigger signals unless an override exists.
- Apply 1–8 actions in order. Later handlers see earlier writes. Use `{"set":"visits","value":0}` for assignment, or add a signed integer as above. Addition clamps to the safe integer range. A channel action such as `{"channel":2,"active":false}` overrides that channel until another write or reset. Doors and lifts use the result this tick, with the usual door clearance check.
- The first `win` or `loss` outcome stops dispatch. The tick finishes and subsequent steps freeze the snapshot. Inspect `state.won` or `state.custom.lost`. Panel actions cannot alter rule variables or the outcome. Actions cannot emit events, invoke code or start handlers. Each tick has at most 512 condition checks and 512 actions. Imports reject unknown rule fields, invalid references and type mismatches.

| `on` | Fires |
| --- | --- |
| `{"gems": n}` | Once, in the tick when the team total reaches `n`. Use a whole number from 1 to the number of gems in the level. |
| `{"caught": true}` | When the NPC comes within 0.75 m of a player who has joined. It fires again only after all joined players have been farther away. The level needs an NPC. |
| `{"seconds": n}` | Once, `n` seconds after the first player joins the level. Use a whole number from 1 to 3600. |

These events run in a second pass, after the NPC moves and the team collects gems. The second pass keeps the file order. A win or loss in the first pass stops it, so a switch, trigger or objective wins a tie. A channel write in the second pass moves doors and lifts from the next tick. After a win opens an exit, both passes and the timer stop. The timer starts at zero on each level entry and reset. **Retry** in a project with exits keeps the joined players, so the timer starts at once, even on a level that has no exits itself. So does **Play again** after a loss there. **Restart**, **Play again** after a win and every reset of a project whose start level has no exits wait for a player to join again.

`state.custom` holds `ticks` only if a rule has a timer and `caught` only if a rule needs the NPC. Other levels keep the same state and traces. In TypeScript, check `"x" in handler.on` before you read the cell. An older host refuses a level with these events.
