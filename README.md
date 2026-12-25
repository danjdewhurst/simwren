<p align="center">
  <img src="docs/assets/simwren.svg" width="100%" alt="Simwren">
</p>

<h1 align="center">Build games your AI agent can playtest</h1>

<p align="center">
  Simwren is an open-source TypeScript engine for solo and multiplayer browser games.<br>
  <strong>Write the rules once. Run them on the live server, in bot matches and in replays.</strong>
</p>

<p align="center">
  <a href="#make-your-first-game"><strong>Make your first game</strong></a> ·
  <a href="docs/agent-guide.md">Agent guide</a> ·
  <a href="docs/examples.md">Examples</a> ·
  <a href="docs/reference.md">SDK &amp; CLI</a>
</p>

<p align="center">
  <a href="https://github.com/danjdewhurst/simwren/tree/main/examples/burrowbound"><img src="https://raw.githubusercontent.com/danjdewhurst/simwren/main/docs/assets/burrowbound.png" width="49%" alt="Burrowbound — two players explore a pixel art dungeon"></a>
  <a href="https://github.com/danjdewhurst/simwren/tree/main/examples/wildwood"><img src="https://raw.githubusercontent.com/danjdewhurst/simwren/main/docs/assets/wildwood.png" width="49%" alt="Wildwood — a fox races down a 3D forest trail"></a><br>
  <a href="https://github.com/danjdewhurst/simwren/tree/main/examples/burrowbound">Burrowbound</a> ·
  <a href="https://github.com/danjdewhurst/simwren/tree/main/examples/wildwood">Wildwood</a>
</p>

## Each bot won half its races. Was the game fair?

**The first seat won all 2,000 races.** Each bot took that seat half the time.

In the [balance experiment](docs/balance.md), two bots race twice for each of 1,000 seeds and swap seats between races. With a four-unit head start, the first seat wins with either strategy. Your agent can run both versions without a browser and compare the results by seat.

| Result | Equal start | Head start |
| --- | ---: | ---: |
| First seat wins | 738 | 2,000 |
| Second seat wins | 738 | 0 |
| Draws | 524 | 0 |

A final score can hide a bug, too. In this [Seed Dash test](https://github.com/danjdewhurst/simwren/blob/main/test/cli.test.ts), an extra point disappears one tick later. Replay compares every tick and finds the first difference.

<!-- guide: output -->
```diff
  tick 12 · $.birds[0].score
- expected 1
+ actual   2
```

## Make your first game

Start with **Last Light**. Two players take turns removing one or two lights. Whoever takes the last light wins. You get touch controls, a WebSocket server and two bots.

Use [Node.js 24 or 26](docs/release.md#supported-nodejs-versions) and npm. Run these commands in the parent directory for your game.

<!-- guide: create -->
```sh
npx simwren create my-game --layout responsive
cd my-game
npm install
npm run --silent playtest
```

The bots play a complete match. Player 0 wins in seven ticks.

<!-- guide: output -->
```json
{"ok":true,"gameId":"last-light","ticks":7,"repeatable":true,"report":{"winner":0}}
```

Run `npm run dev` and open the printed `url` in two tabs. Play a round. Both tabs reload when you save a change.

### Give your agent a new win condition

Open `my-game` in your editor and give your agent this prompt.

> Change Last Light so whoever takes the last light **loses**. Keep the choice of one or two lights. Make the final light pulse red.
>
> Update the rules, instructions and bots. Bump the rules revision. Test both ways to take the last light. Show me a replay where the winner leaves one light for the other player.

The [agent guide](docs/agent-guide.md) maps each change to its file. Edit the rules in `game.ts`, the bots in `simwren.ts` and the interface in `client.ts` and `index.html`.

### Verify the new rule

In a second terminal inside `my-game`, check the project and record a new match. Use a fresh filename each time. Keep match files private.

<!-- guide: starter -->
```sh
npm run --silent check
npm run --silent playtest -- --record match.json
npx simwren replay match.json --json
npx simwren inspect match.json --tick 1 --json
```

Use the playtest’s `ticks` value in place of `1` to inspect the last turn. Confirm that the player who took the last light lost. Open the [replay debugger](docs/dev.md#debug-a-replay) to step through the match. Check the red pulse in the browser.

## Choose your next game

<p align="center">
  <a href="https://github.com/danjdewhurst/simwren/tree/main/examples/castle-crash"><img src="https://raw.githubusercontent.com/danjdewhurst/simwren/main/docs/assets/castle-crash.png" width="49%" alt="Castle Crash — a catapult aims across the sea at a rival castle"></a>
  <a href="https://github.com/danjdewhurst/emberstead"><img src="https://raw.githubusercontent.com/danjdewhurst/emberstead/9ffbce1ae2c2465b3b012ef1296fe1095ca338fe/docs/night.png" width="49%" alt="Emberstead — two players survive the night"></a><br>
  <a href="https://github.com/danjdewhurst/simwren/tree/main/examples/castle-crash">Castle Crash</a> ·
  <a href="https://github.com/danjdewhurst/emberstead">Emberstead</a>
</p>

- **Build a solo game.** Pick a [platformer, RPG, shooter or survival template](docs/sdk-projects.md#solo-game-templates). Each includes pixel art and a bot that can finish the game. Run `npm run export` to share one offline HTML file.
- **Host a private match.** Stop the Last Light dev server and run `npm run rooms`. Try [invite codes and reconnects](docs/rooms.md) in two tabs. Use [private views](docs/agent-guide.md#change-the-game) for hidden hands, then [play on a phone](docs/rooms.md#play-on-a-phone) in the same network or [check a deployed game on two devices](docs/deploy.md#verify-a-game-on-two-devices).
- **Create a 3D world.** Import models and connect switches to doors in [Simwren Studio](docs/sdk-demos.md#try-studio). Give your agent access through [MCP](docs/studio-mcp.md) to inspect the scene, preview edits and test a route.

[![Simwren Studio with a 3D island, an asset library and an object inspector](https://raw.githubusercontent.com/danjdewhurst/simwren/main/docs/assets/export-after.png)](docs/sdk-demos.md#try-studio)

## Use Simwren in your project

For an existing TypeScript ESM project, run `npm install simwren`. Check the [SDK version](docs/reference.md#use-the-sdk) for the APIs you need. For unreleased features and [source examples](docs/examples.md#checkout-only-examples), [set up a checkout](https://github.com/danjdewhurst/simwren/blob/main/CONTRIBUTING.md#set-up-a-checkout).

Before you [deploy with Docker](docs/agent-guide.md#deploy-a-verified-game), [verify a match](docs/agent-guide.md#prove-the-result). The starter keeps active matches in memory. A server restart ends them.

[MIT licence](LICENSE) · [npm](https://www.npmjs.com/package/simwren) · [Release notes](CHANGELOG.md) · [Compatibility](docs/release.md) · [Architecture](https://github.com/danjdewhurst/simwren/blob/main/ARCHITECTURE.md) · [Roadmap](https://github.com/danjdewhurst/simwren/blob/main/ROADMAP.md) · [Contributing](https://github.com/danjdewhurst/simwren/blob/main/CONTRIBUTING.md)
