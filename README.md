# Simwren

Simwren is a TypeScript prototype for multiplayer browser games. An agent can edit the rules, run two bots, replay their inputs and check the result without a browser. The server uses the same rules.

Read the [architecture guide](ARCHITECTURE.md) for the simulation, server and CLI boundaries. See the [roadmap](ROADMAP.md) for milestones and acceptance tests.

See [Contributing](CONTRIBUTING.md) for engineering standards, API principles and the definition of done. The [test strategy](docs/testing.md) covers automated checks and browser verification.

## Try Seed Dash

Use Node.js 24 or later and npm. From the repository root, run:

```sh
npm ci
npm run check
npm start
```

The example listens on the loopback interface on port 3177. Set `PORT` to change the port. Open the root page in one tab for practice or two tabs for a match. Tap a tile to send your wren there. Reach five seeds with a clear lead to win. A tie extends the round. Each join or departure resets the field.

## Agent workflow

1. Edit [the rules](examples/seed-dash/game.ts). The browser only submits a target tile. The server assigns the slot and calculates movement and scores.
2. Run `npm run --silent playtest`. The command emits one JSON object and exits with a failure code if the match stalls or the replay differs.
3. Run `npm run check` to check lint and formatting, compile, test the simulation and WebSocket room, and repeat the bot match. Restart the example after edits.

The default bots produce this result. Slots start at zero.

```json
{"ok":true,"repeatable":true,"ticks":51,"winner":0,"scores":[5,1]}
```

## Local CLI

After `npm ci`, run `npm run --silent simwren -- --help` from the repository root. Append `--json` for one JSON object on stdout. The npm separator passes arguments to Simwren. No global installation or build is necessary.

Help lists registered commands. Use `COMMAND --help` for command syntax. The current entry point provides root help. Use the existing npm playtest script for Seed Dash.

| Exit | Meaning | JSON fields |
| --- | --- | --- |
| 0 | Success | `ok: true` and the result, such as `help` |
| 1 | Operation failed | `ok: false`, a stable `code`, `reason` and `nextStep` |
| 2 | Invalid usage | The same error fields with `code: "usage"` |

Errors also produce a human diagnostic on stderr. Without `--json`, failures leave stdout empty. Use `./` before a filename that starts with a dash.

## Structure

| File | Role |
| --- | --- |
| [src/game.ts](src/game.ts) | Defines the game contract and replays input frames. |
| [src/server.ts](src/server.ts) | Attaches one authoritative WebSocket room to an HTTP server. |
| [examples/seed-dash/game.ts](examples/seed-dash/game.ts) | Defines the field, legal targets, movement, scores and round reset. |
| [examples/seed-dash/playtest.ts](examples/seed-dash/playtest.ts) | Runs the bots and checks the replay. |
| [examples/seed-dash/client.ts](examples/seed-dash/client.ts) | Draws server snapshots and maps taps to tiles. |
| [examples/seed-dash/serve.ts](examples/seed-dash/serve.ts) | Serves the demo and attaches the room. |
| [test](test) | Checks game rules, replay and real WebSocket clients. |

A game supplies `slots`, `tickMs`, `initial()`, `accepts(value)` and `step(state, inputs)`. Each frame holds one command or `null` per slot. The last valid command before a tick wins. A null command leaves the prior destination in effect in Seed Dash.

## Scope

This local prototype has a single in-memory room. Each client sees the entire field. Public deployment, private player state, accounts, persistent storage, reconnect tokens and matchmaking remain outside this prototype. The bot replay checks the simulation only. It does not capture live network sessions.

See [reference projects](docs/references.md) for upstream designs, exact revisions and licence links. Simwren has no release licence yet.
