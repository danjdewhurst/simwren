<p align="center">
  <img src="docs/assets/simwren.svg" width="100%" alt="Simwren">
</p>

<p align="center">
  <strong>A TypeScript engine for multiplayer browser games.</strong><br>
  Write the rules once for live play, bot matches and deterministic replay.
</p>

<p align="center">
  <a href="https://github.com/danjdewhurst/simwren/actions/workflows/ci.yml"><img src="https://github.com/danjdewhurst/simwren/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI on main"></a>
  <a href="https://www.npmjs.com/package/simwren"><img src="https://img.shields.io/npm/v/simwren?color=21193f&amp;logo=npm" alt="npm version"></a>
  <a href="docs/release.md#supported-nodejs-versions"><img src="https://img.shields.io/badge/Node.js-24%20%7C%2026-37795d?logo=nodedotjs&amp;logoColor=white" alt="Node.js 24 and 26"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/licence-MIT-6454a4" alt="MIT licence"></a>
</p>

<p align="center">
  <a href="docs/reference.md#create-a-standalone-game"><strong>Build a game</strong></a> ·
  <a href="docs/agent-guide.md">Agent guide</a> ·
  <a href="docs/reference.md">SDK &amp; CLI</a>
</p>

## Create a game

Use **Node.js 24 or 26** and **npm**. No checkout is necessary.

```sh
npx simwren create my-game
cd my-game
npm install
npm run --silent playtest
npm run dev
```

For a solo game, use `npx simwren create my-game --template pick`. Choose a platformer, RPG, shooter or survival game. Each includes pixel art, a bot and a [single-file offline export](docs/reference.md#solo-game-templates).

The default starter is a two-player game with bots, a replayable trace and a browser client on port 3177. To add Simwren to an existing ESM project, run `npm install simwren`. See the [release notes](CHANGELOG.md) and the [release guide](docs/release.md) for versions, upgrades and trace compatibility.

## Built with Simwren

[Emberstead](https://github.com/danjdewhurst/emberstead) is a standalone game for two players. Gather food, build a shelter and defend your camp against wolves for three nights.

[![Two scouts guard a cabin and campfire as a wolf approaches on the first night](https://raw.githubusercontent.com/danjdewhurst/emberstead/9ffbce1ae2c2465b3b012ef1296fe1095ca338fe/docs/night.png)](https://github.com/danjdewhurst/emberstead)

[Run the game](https://github.com/danjdewhurst/emberstead#play) from its own repository or [see how it connects bots, private rooms and saved wins](https://github.com/danjdewhurst/emberstead/blob/main/simwren.ts).

## Run your first match

Clone the repository to run two [Seed Dash](https://github.com/danjdewhurst/simwren/blob/main/examples/seed-dash/game.ts) bots without a browser.

```sh
git clone https://github.com/danjdewhurst/simwren.git
cd simwren
npm ci
npm run --silent playtest
```

```json
{
  "ok": true,
  "repeatable": true,
  "ticks": 51,
  "winner": 0,
  "scores": [5, 1]
}
```

Coral wins 5–1. The playtest verifies the final state on replay and returns JSON for agents and CI.

## Catch a one-tick bug

In [this regression test](https://github.com/danjdewhurst/simwren/blob/main/test/cli.test.ts), Coral gets an extra point at tick 12 and loses it at tick 13. The final score hides the bug. The [replay command](docs/reference.md#local-cli) checks every tick and flags the first difference.

```diff
  tick 12 · $.birds[0].score
- expected 1
+ actual   2
```

In a standalone game, `simwren dev` rebuilds after each saved edit. Its [replay debugger](docs/dev.md#debug-a-replay) marks the same field at tick 12.

## Play in two tabs

Start any game, then open its local page in two browser tabs. The WebSocket server checks moves and keeps score.

- **[Seed Dash](docs/reference.md#try-seed-dash)** · `npm start` · port 3177<br>
  Tap a tile to move your wren. Race your rival to five seeds. Try [optional voice and text](docs/chat.md) with `npm run start:chat`.
- **[Tide Call](https://github.com/danjdewhurst/simwren/blob/main/examples/tide-call/README.md)** · `npm run start:tide-call` · port 3178<br>
  Choose a card in secret. High wins on the flood tide, low on the ebb.
- **[Burrow Run](docs/reference.md#try-burrow-run) · [Screenshot](https://github.com/danjdewhurst/simwren/blob/main/docs/assets/burrow-run.png)** · `npm run start:burrow` · port 3179<br>
  Gather seeds across two tilemaps. One wren on a door takes both to the other level. Animated sprites, and a camera follows your wren.
- **[Burrowbound](https://github.com/danjdewhurst/simwren/blob/main/examples/burrowbound/README.md)** · `npm run start:burrowbound` · port 3180<br>
  Guide Fox and Hare through five dungeon floors. Share a lantern, fight bats and escape before dark.
- **[Lantern Yard](https://github.com/danjdewhurst/simwren/blob/main/examples/lantern-yard/README.md)** · `npm run start:yard` · port 3181<br>
  Walk, jump, push crates and throw balls on a shared 3D pier. Requires WebGL 2.
- **[Wildwood](https://github.com/danjdewhurst/simwren/blob/main/examples/wildwood/README.md) · [Screenshot](https://github.com/danjdewhurst/simwren/blob/main/docs/assets/wildwood.png)** · `npm run start:wildwood` · port 3182<br>
  Guide a fox over the bridge and jump the gap. Collect five gems alone or with a friend. Requires WebGL 2.
- **[Echo Valley](https://github.com/danjdewhurst/simwren/blob/main/examples/echo-valley/README.md) · [Screenshot](https://github.com/danjdewhurst/simwren/blob/main/docs/assets/echo-valley.png)** · `npm run start:valley` · port 3183<br>
  Push a crate to open a gate, ride a lift and follow a bird’s call. Rescue both birds alone or with a friend. Requires WebGL 2.
- **[Studio](https://github.com/danjdewhurst/simwren/blob/main/examples/studio/README.md) · [Screenshot](https://github.com/danjdewhurst/simwren/blob/main/docs/assets/export-after.png)** · `npm run start:studio` · port 3184<br>
  Import glTF or OBJ models, arrange groups and connect switches, doors and lifts. Share assets across levels and export all levels reachable from the start with a standalone server. Requires WebGL 2.
- **[Lantern Crossing](https://github.com/danjdewhurst/lantern-crossing)** · [Download game](https://github.com/danjdewhurst/lantern-crossing/raw/main/lantern.tar.gz) · port 3185<br>
  Light the beacon together. Two keepers must hold three plates with one movable stone. Extract the archive and run `node start.mjs` in the game directory. Open two tabs in a WebGL 2 browser.

## Play by invite

Run `npm run build`, then `npm run --silent simwren -- rooms --game tide-call --port 0 --json`. Open the root page on the reported port in separate tabs. Create a room in one and enter the invite code in the other. Reload a tab to recover the same hand. Use `--game seed-dash` to play Seed Dash instead.

The [private room guide](docs/rooms.md) covers independent matches, reconnects and the browser SDK. In a generated game, use `npm run rooms`.

For a private Docker host, the [self-hosted alpha guide](docs/deploy.md) covers both examples, generated games, health checks and rollback. Use [`simwren verify`](docs/deploy.md#verify-a-game-on-two-devices) to check a live match with two players.

---

Simwren keeps matches in memory. Install the [SDK](docs/reference.md#use-the-sdk) from npm with `npm install simwren`.

[Architecture](https://github.com/danjdewhurst/simwren/blob/main/ARCHITECTURE.md) · [Roadmap](https://github.com/danjdewhurst/simwren/blob/main/ROADMAP.md) · [Contributing](https://github.com/danjdewhurst/simwren/blob/main/CONTRIBUTING.md) · [Brand kit](https://github.com/danjdewhurst/simwren/blob/main/docs/assets/README.md) · [MIT licence](LICENSE)
