# Local Studio MCP server

Use the optional `simwren-studio-mcp` command with Node 24+ on a POSIX host. It accepts one existing Studio export and speaks newline-delimited MCP JSON-RPC over stdin and stdout. It opens no port, registers no service and runs no project code. The regular CLI handles one-shot game tests and trace inspection. It lacks Studio project operations and cannot retain a preview and undo record between calls.

After `npm install simwren`, give a local MCP client this executable and the real path of a trusted project. For example, from the install directory:

```sh
./node_modules/.bin/simwren-studio-mcp /path/to/project.json
```

From a checkout, run `npm run build`, then use `node dist/examples/studio/mcp.js /path/to/project.json`. Only append `--write` if the client may change that file. This grants commit authority without a separate human prompt. Use a private directory with no other writers. Trust all parent directories. Supply a real path without symbolic links or `..` components. A client can read project content, so check its data policy first.

## Session

Initialize with MCP 2025-11-25, 2025-06-18 or 2024-11-05, then send `notifications/initialized`. Use `tools/list` for schemas. Requests have a 64 KiB line limit. Close stdin to exit. Each successful tool result includes a SHA-256 revision of the source bytes, in structured content and as JSON text. Unknown tools return JSON-RPC error `-32602`. Tool execution failures set `isError`. Reinspect after any conflict.

- `list_scenes` returns the start ID and scene IDs, names and object counts. A standalone level uses `level-1`.
- `list_assets` returns the shared library with colours and dimensions in metres. It omits model data.
- `inspect_entity` takes a scene ID and zero-based object index. Indices apply only to that revision.
- `validate_project` checks every level, asset, rule and prefab with the Studio parser. Startup and every call require valid UTF-8 Studio JSON up to 4 MiB. The server rejects links and nonregular files. Tools accept no paths.
- `playtest` takes a scene ID, integer x and z directions from −1 to 1 and 1–100 ticks. It holds that input for the first player in Studio solo mode until the limit, victory or loss. It follows linked exits and returns the final scene ID, elapsed ticks, position, outcome and gem count.

## Write session example

1. Call `list_scenes` and `inspect_entity` to confirm the target.
2. Call `preview_move` with `{"revision":"<current hash>","scene":"level-1","index":0,"x":4,"z":3}`. Coordinates are absolute grid cells. Review the validated before and after values. A grouped object moves its whole group, including linked prefab members. The `changes` array lists each affected object. The latest successful preview replaces the previous one.
3. Call `commit` with the same revision and the returned `preview` token. Inspect the entity again and run a playtest.
4. To reverse that commit, call `undo` with the revision returned by commit. Undo restores the original bytes once. A new commit replaces the undo record. All tokens and history expire at exit.

Commits retain extra JSON fields and the input format version, compact whitespace and normalize string escapes. The server refuses edits if a JSON round trip could change keys or number representations. An exclusive sibling `.simwren-studio.lock` serializes server writes across the entire directory. The server flushes and closes this file before replacement. Each write checks the revision again before atomic replacement with a private file (mode 0600 subject to umask). Other programs can still race the final rename. File ownership follows the writer and filesystem metadata does not transfer. After a crash, check for active sessions and recover or remove the leftover lock before further edits.
