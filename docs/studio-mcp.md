# Local Studio MCP server

Use the optional `simwren-studio-mcp` command with Node 24+ on a POSIX host. It accepts one existing Studio export and speaks newline-delimited MCP JSON-RPC over stdin and stdout. It opens no port, registers no service and runs no project code. The regular CLI handles one-shot game tests and trace inspection. It lacks Studio project operations and cannot retain a preview and undo record between calls.

<!-- x-release-please-start-version -->

Install Simwren 0.3.1 in your project or use the [local archive procedure](reference.md#use-the-sdk).

<!-- guide: install -->
```sh
npm install --save-exact simwren@0.3.1
```
<!-- x-release-please-end -->

Give the MCP client the executable and the real path of a trusted Studio export. From the install directory, replace the example path below with that file.

<!-- guide: mcp -->
```sh
./node_modules/.bin/simwren-studio-mcp /path/to/project.json
```

From a fresh checkout, run `npm ci` and `npm run build`, then use `node dist/examples/studio/mcp.js /path/to/project.json`. Only append `--write` if the client may change that file. This grants commit authority without a separate human prompt. Use a private directory with no other writers. Trust all parent directories. Supply a real path without symbolic links or `..` components. A client can read project content, so check its data policy first.

## Session

Initialize with MCP 2025-11-25, 2025-06-18 or 2024-11-05, then send `notifications/initialized`. Use `tools/list` for schemas. Requests have a 64 KiB line limit. A longer line gets JSON-RPC error `-32600` with a null `id`, and the session continues. Close stdin to exit. Each successful tool result includes a SHA-256 revision of the source bytes, in structured content and as JSON text. Unknown tools return JSON-RPC error `-32602`. Tool execution failures set `isError`. Reinspect after any conflict.

- `list_scenes` returns the start ID and scene IDs, names and object counts. A standalone level uses `level-1`.
- `list_assets` returns the shared library with colours and dimensions in metres. It omits model data.
- `inspect_entity` takes a scene ID and zero-based object index. Indices apply only to that revision.
- `validate_project` checks every level, asset, rule and prefab with the Studio parser. Startup and every call except `reject` require valid UTF-8 Studio JSON up to 4 MiB. The server rejects links and nonregular files. Tools accept no paths.
- `playtest` takes a scene ID, integer x and z directions from −1 to 1 and 1–100 ticks. It holds that input for the first player in Studio solo mode until the limit, victory or loss. It follows linked exits and returns the final scene ID, elapsed ticks, position, outcome and gem count.
- `inspect_scene` takes a scene ID and returns every field of that level: terrain, objects, gems, starts, exits, NPC, rules, quest, panels and look. It also returns the project start. It omits model data.
- `playtest_moves` takes a scene ID and 1–64 moves for both players. Use up to 2000 ticks in total. See [Build a level](#build-a-level).

## Write session example

1. Call `list_scenes` and `inspect_entity` to confirm the target.
2. Call `preview_move` with `{"revision":"<current hash>","scene":"level-1","index":0,"x":4,"z":3}`. Coordinates are absolute grid cells. Review the validated before and after values. A grouped object moves its whole group, including linked prefab members. The `changes` array lists each affected object. The latest successful preview replaces the previous one.
3. Call `commit` with the same revision and the returned `preview` token. Inspect the entity again and run a playtest.
4. To reverse that commit, call `undo` with the revision returned by commit. Undo restores the original bytes once. A new commit replaces the undo record. All tokens and history expire at exit.

Commits retain extra JSON fields and the input format version, compact whitespace and normalize string escapes. The server refuses edits if a JSON round trip could change keys or number representations. An exclusive sibling `.simwren-studio.lock` serializes server writes across the entire directory. The server flushes and closes this file before replacement. Each write checks the revision again before atomic replacement with a private file (mode 0600 subject to umask). Other programs can still race the final rename. File ownership follows the writer and filesystem metadata does not transfer. After a crash, check for active sessions and recover or remove the leftover lock before further edits.

## Build a level

In a write session, `preview_scene` replaces whole fields of one level. This example starts from a `level-1` with flat ground and a `crate` model. It makes a level with two plates that the players must hold at the same time, within 60 seconds.

1. Call `list_assets` for the model IDs. Call `inspect_scene` for the current fields and the revision.
2. Call `preview_scene`. The heights are not in `set`, so the terrain stays.

<!-- guide: data -->
```json
{
  "revision": "<current hash>",
  "scene": "level-1",
  "set": {
    "name": "Two plates",
    "spawns": [{ "x": 2, "z": 4 }, { "x": 2, "z": 12 }],
    "gems": [],
    "objects": [
      { "asset": "crate", "x": 5, "z": 4, "role": "trigger", "channel": 1 },
      { "asset": "crate", "x": 5, "z": 12, "role": "trigger", "channel": 2 }
    ],
    "rules": {
      "variables": [],
      "handlers": [
        {
          "on": { "role": "trigger", "x": 5, "z": 4, "active": true },
          "conditions": [{ "channel": 2, "active": true }],
          "actions": [{ "outcome": "win" }]
        },
        {
          "on": { "role": "trigger", "x": 5, "z": 12, "active": true },
          "conditions": [{ "channel": 1, "active": true }],
          "actions": [{ "outcome": "win" }]
        },
        { "on": { "seconds": 60 }, "conditions": [], "actions": [{ "outcome": "loss" }] }
      ]
    }
  }
}
```

3. Review `changed` (the field names) and the counts in `before` and `after`. Then call `commit` with the revision and the `preview` token.
4. Call `playtest_moves`. Here the first player goes to a plate, then the second player goes to the other plate.

<!-- guide: data -->
```json
{
  "scene": "level-1",
  "moves": [
    { "first": { "x": 1, "z": 0 }, "second": null, "ticks": 12 },
    { "first": null, "second": { "x": 1, "z": 0 }, "ticks": 12 }
  ]
}
```

5. Check `won` and `fired`. If the level is wrong, call `undo` with the new revision to restore the whole level.

`set` takes `name`, `heights`, `objects`, `gems`, `spawns`, `exits`, `npc`, `rules`, `quest`, `panels`, `appearance` and `environment`. The [level](sdk-studio.md#studio-levels), [NPC](sdk-studio.md#studio-npcs) and [rule](sdk-studio.md#custom-studio-rules) formats give their contents. The optional `remove` array deletes optional fields: `exits`, `npc`, `rules`, `quest`, `panels`, `appearance` and `environment`. An empty `exits` list also clears the exits. The server refuses other fields by name, at each depth. Fields that you do not name stay as they are. A new value replaces the whole field, with any extra JSON fields inside it.

A new scene ID adds a level at the end of the project. Then `set` needs at least `name`, `heights`, `spawns`, `gems` and `objects`, and `before` is null. Commit a new level before you preview an exit to it. A file with a standalone level cannot take another. Export a project from Studio for that. The tool cannot delete a level, change the start or edit models.

Objects of a linked prefab must still match their template. Send them back unchanged or move all of them together. Use `preview_request` to change the role or channel of one. A line has a limit of 64 KiB, so set the fields of a very large level in more than one call and commit each.

`playtest_moves` tests the committed file as a two-player match and stops at a win or a loss. Each move holds one input for `first` and `second`. Null gives no input. A player joins at their first move that is not null, and `{"x":0,"z":0}` joins without a step. A tick is 50 ms. On flat ground a player walks 0.25 m in a tick, so four ticks cross one cell. The result has these fields.

| Field | Value |
| --- | --- |
| `ticks` | Elapsed ticks. After a win or a loss, this is its tick. |
| `scene`, `players`, `collected` | The last level, both positions and the number of gems in that level. |
| `won`, `lost` | The outcome. In a level with exits, a win opens its `complete` exits and play continues. Then `won` stays false and `unlocked` is true. |
| `fired` | One entry for each rule that ran: `scene`, zero-based `rule` index, first `tick` and `count`. |

## Preview a natural-language edit

In a write session, use the revision from `list_scenes` and the exact model IDs from `list_assets`. Call `preview_request` with arguments like these for the Sunrise Grove sample.

<!-- guide: data -->
```json
{"revision":"<current hash>","request":"Move the pine at 2,3 to 4,3 in Sunrise Grove"}
```

The deterministic local provider accepts one English instruction per call (up to 512 characters). It recognizes these forms.

| Request | Effect |
| --- | --- |
| `Place a pine at 4,3` or `Add an oak at 4,3` | Append a copy of a library model at grid cell x,z. |
| `Move the pine at 2,3 to 4,3` | Move the object and its whole group by the same offset. |
| `Make the pine at 2,3 a switch on channel 2` | Set the object's role and channel. Roles include switch, trigger, door and lift. Objectives have no channel. Channels range from 1 to 8. |

New lifts use two metres of travel. Channel changes preserve existing lift travel. Role changes remove obsolete body settings, including joints. A linked prefab member gets local overrides only. Review `prefabOverride` for its group, member index and new override keys.

Append `in Sunrise Grove` for a unique scene name or `in #level-1` for an exact scene ID. Omit the scene only for a single scene. Omit the source cell only for a unique object. If the tool lists several matches, choose a scene ID or source cell and resubmit. Unknown models, unsupported instructions and invalid drafts such as collisions return a tool error without a new token.

Review `scene`, `affectedAssets` (distinct model IDs) and every entry in `changes`. For the move above, object 0 changes from `{"asset":"pine","x":2,"z":3}` to `{"asset":"pine","x":4,"z":3}`. A new object has a null `before`. The server returns `valid: true` only after the entire proposed project passes Studio validation. This does not guarantee that a player can win.

Accept with `commit` or discard with `reject`. Both take `{"revision":"<original hash>","preview":"<returned token>"}`. All preview tools share one pending draft. A failed request leaves the last successful draft intact. Reject consumes its token even if the file has changed. It returns the draft revision without a file read or write. After a commit, use `undo` with the new revision. If the file changes, inspect it and request a fresh preview.

The provider runs inside the server and makes no network calls. No prompt, project data or telemetry leaves the machine through this server. The MCP client receives results over stdout, including object details, candidate cells and asset IDs. A client may record or forward requests and results to a remote service. Use a local client with remote features disabled for private work.
