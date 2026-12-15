# Check and run a local game

Use Node.js 24 or 26 and npm. Run these commands from the root of a [standalone game project](../README.md#run-a-trusted-game-project) with Simwren installed locally.

```sh
./node_modules/.bin/simwren check --json
./node_modules/.bin/simwren dev --port 0 --json
```

Both commands accept `--help` and need no input. Help does not load the game.

## Project files and trust

Use a private directory and trusted code. Both commands run the project's local TypeScript compiler and import `simwren.ts` with your user permissions. The server runs the source rules directly with Node's type stripping. Use erasable syntax and explicit relative `.ts` imports. Keep stdout for the CLI. The installed CLI sends project console messages and compiler errors to stderr. Direct writes to stdout can break the JSON contract. Keep logs, reports and traces private.

- Set `"type": "module"` in `package.json`. Install the compiler with `npm install --save-dev typescript@7 @types/node`.
- Put rules in `game.ts`. In `simwren.ts`, export the result of `defineProject(game, settings)` as the default.
- Put all browser runtime code in `client.ts`. Use `import type` for shared game types. Import `connect` from `"simwren/client"`. There is no bundler.
- Include the import map before the module script in `index.html`.

```html
<script type="importmap">
  { "imports": { "simwren/client": "/simwren-client.js" } }
</script>
<script type="module" src="/client.js"></script>
```

Use this `tsconfig.json` for a full build.

```json
{
  "compilerOptions": {
    "target": "ES2023",
    "module": "NodeNext",
    "types": ["node"],
    "strict": true,
    "rewriteRelativeImportExtensions": true,
    "outDir": "dist"
  },
  "include": ["*.ts"]
}
```

Both commands compile in strict mode before they import the project. They require fresh output for `client.ts`, `game.ts` and `simwren.ts` in `dist`. A failed or incomplete build stops the command even if old files remain. Avoid incremental builds that skip unchanged files. Run one build at a time per game directory. Keep project sources fixed until the command finishes or reports readiness. The host imports live source from disk after compilation. A stop signal during compilation cancels the direct compiler process and returns a build failure. On Windows or if a compiler wrapper starts a separate process, that process can survive. Wait for its exit before a new build.

## Check without a browser

`check` runs the project's bots up to `maxTicks` and compares the initial state and every tick on replay. The tick limit does not bound execution time for trusted code. A successful check exits 0 with the same summary as `playtest`, including an optional project report. It saves no trace.

```json
{"ok":true,"gameId":"consumer","ticks":1,"repeatable":true,"report":{"complete":true}}
```

## Start and stop a match

`dev` binds only to IPv4 loopback. The SDK host accepts only the loopback IPv4 address or localhost with the selected port in the Host header. For HTTP port 80 the port suffix is optional. Keep the server private. Any local process can connect. The default port is 3177. Choose a decimal port from 1 to 65535 or use `--port 0` for an available port. With `--json` the CLI writes one line to stdout after the host starts. For example, the system could assign port 49152.

```json
{"ok":true,"ready":true,"port":49152}
```

Open the root page on that port in two tabs. The server owns the slots and the game state. The shared player connection uses the WebSocket endpoint `/play`. HTTP serves only these exact paths.

| Request | Source |
| --- | --- |
| `/` | `index.html` |
| `/client.js` | `dist/client.js` |
| `/simwren-client.js` | The installed SDK's `simwren/client` entry |

The host reads these files once. Stop it with Ctrl+C or SIGTERM after edits, then run `dev` again and reload each tab. The host closes the room, releases the port and exits 0. It gives connections one second to close before it forces a disconnect. There is no file watcher or persistent match state.

## Failures

With `--json`, a startup or check failure writes one object with `ok: false`, `code`, `reason` and `nextStep`. Human diagnostics go to stderr. Without `--json`, failures leave stdout empty.

| Exit | Code | Action |
| --- | --- | --- |
| 2 | `usage` | Check the arguments with `--help`. |
| 1 | `build` | Check the project files, compiler diagnostics, dependencies and output paths. |
| 1 | `game` | Check the default export, rules and bot callbacks. |
| 1 | `config`, `input`, `assertion`, `budget` | Check the bot setup and rules at the reported `tick`. |
| 1 | `repeatability` | Check for changes in the initial state or rule results on replay. |
| 1 | `listen`, `host` | Try `--port 0` or check game initialization and public assets. |
