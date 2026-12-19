<p align="center">
  <img src="docs/assets/simwren.svg" width="100%" alt="Simwren">
</p>

<h1 align="center">Build browser games with your AI coding agent</h1>

Simwren is an open-source **TypeScript game engine** for solo and multiplayer games. Start with a playable game. Give your agent a rule to change. It can play both sides, replay every move and show you what changed before you open a browser.

<p align="center">
  <a href="#make-your-first-game"><strong>Make your first game</strong></a> ·
  <a href="docs/examples.md">Examples by task</a> ·
  <a href="docs/agent-guide.md">Agent guide</a> ·
  <a href="docs/reference.md">SDK &amp; CLI</a> ·
  <a href="https://www.npmjs.com/package/simwren">npm</a> ·
  <a href="LICENSE">MIT licence</a>
</p>

<p align="center">
  <a href="https://github.com/danjdewhurst/simwren/tree/main/examples/burrowbound"><img src="https://raw.githubusercontent.com/danjdewhurst/simwren/main/docs/assets/burrowbound.png" width="32%" alt="Burrowbound, a co-op pixel art dungeon"></a>
  <a href="https://github.com/danjdewhurst/simwren/tree/main/examples/wildwood"><img src="https://raw.githubusercontent.com/danjdewhurst/simwren/main/docs/assets/wildwood.png" width="32%" alt="Wildwood, a fox on a 3D forest trail"></a>
  <a href="https://github.com/danjdewhurst/emberstead"><img src="https://raw.githubusercontent.com/danjdewhurst/emberstead/9ffbce1ae2c2465b3b012ef1296fe1095ca338fe/docs/night.png" width="32%" alt="Emberstead, a two-player survival game at night"></a><br>
  <a href="https://github.com/danjdewhurst/simwren/tree/main/examples/burrowbound">Burrowbound</a> ·
  <a href="https://github.com/danjdewhurst/simwren/tree/main/examples/wildwood">Wildwood</a> ·
  <a href="https://github.com/danjdewhurst/emberstead">Emberstead</a>
</p>

## Make your first game

With Node.js 24 or 26 and npm, create **Last Light**, a two-player game with touch controls, a WebSocket server and two bots.

<!-- guide: create -->
```sh
npx simwren create my-game --layout responsive
cd my-game
npm install
npm run dev
```

Open the local root page on port 3177 in two tabs. Take turns removing one or two lights. Whoever takes the last light wins. Save an edit and both tabs reload.

### Give your agent a design challenge

Open `my-game` in your editor and paste this into your agent.

> Turn Last Light into a game of chicken. Whoever takes the last light **loses**.
> Keep the choice of one or two lights. Make the final light pulse red.
> Update the rules, instructions and bots. Bump the rules revision.
> Test both possible last moves. Show me a replay where a player wins by leaving one light for their opponent.

The project is yours to edit. Change the rules in `game.ts`, the controls and visuals in `client.ts` and `index.html`, and the bots in `simwren.ts`. The [agent guide](docs/agent-guide.md) covers all four files.

### See what the bots played

Run these commands in a second terminal inside `my-game`. Use a fresh filename for each match and keep recordings private.

<!-- guide: starter -->
```sh
npm run --silent playtest -- --record match.json
npx simwren replay match.json --json
npx simwren inspect match.json --tick 1 --json
```

The original game returns this playtest result. Player 0 wins in seven ticks.

<!-- guide: output -->
```json
{"ok":true,"gameId":"last-light","ticks":7,"repeatable":true,"report":{"winner":0}}
```

**The bots and the live server run the same TypeScript rules.** Your agent can test a change without a browser. You can open the [replay debugger](docs/dev.md#debug-a-replay) and step through the match to decide how it feels.

## Ask harder questions about your game

**“Did that fix break another turn?”** In the [Seed Dash regression test](https://github.com/danjdewhurst/simwren/blob/main/test/cli.test.ts), a player gains an extra point at tick 12. It disappears at tick 13. The final score looks right. Replay checks every tick and pinpoints the first difference.

<!-- guide: output -->
```diff
  tick 12 · $.birds[0].score
- expected 1
+ actual   2
```

**“Does the first player have an advantage?”** The [balance example](docs/balance.md) runs 4,000 races. Two bots swap seats on the same courses. Give the first seat a four-unit head start and each bot still wins half its races. **The first seat wins all 2,000 races under that rule.** Your agent can compare both breakdowns before you ship the change.

## Build beyond the starter

- **Make a solo game.** [Build from source](#run-the-latest-engine-from-source) and pick a platformer, RPG, shooter or survival game. Each comes with pixel art and a bot that can finish it. Run `npm run export` in the generated project to share one offline HTML file.
- **Play with friends.** Stop `npm run dev` with Ctrl+C, then run `npm run rooms` in Last Light on the same port. Test [invite codes and reconnects](docs/rooms.md) in two local tabs. [Host a match](docs/deploy.md#verify-a-game-on-two-devices) for players on separate devices. Give each player a [private view](docs/agent-guide.md#change-the-game) for secret hands or hidden choices.
- **Design a 3D world.** Import models, wire switches to doors and test levels in [Studio](docs/sdk-demos.md#try-studio). Connect your agent through [MCP](docs/studio-mcp.md) to inspect scenes, preview edits and playtest a route.

[![Simwren Studio with a 3D island, an asset library and an object inspector](https://raw.githubusercontent.com/danjdewhurst/simwren/main/docs/assets/export-after.png)](docs/sdk-demos.md#try-studio)

### Run the latest engine from source

Stable Simwren 0.1.0 includes the two-player starter. The [0.2.0-rc.1 installation guide](docs/reference.md#use-the-sdk) covers the solo templates, balance SDK and Studio MCP executable. Use this checkout for the Studio editor, example games and benchmark drivers.

<!-- guide: privileged -->
```sh
git clone https://github.com/danjdewhurst/simwren.git
cd simwren
npm ci
npm run build
```

From the repository root, choose a command.

| Goal | Command |
| --- | --- |
| Create a [solo game](docs/sdk-projects.md#solo-game-templates) | `npm run simwren -- create ../my-solo --template pick` |
| Race two [Seed Dash](docs/sdk-demos.md#try-seed-dash) bots | `npm run --silent playtest` |
| Compare two sets of race rules | `npm run --silent balance` |
| Explore five dungeon floors in [Burrowbound](https://github.com/danjdewhurst/simwren/tree/main/examples/burrowbound) | `npm run start:burrowbound` |
| Jump the ravine in [Wildwood](docs/sdk-demos.md#try-wildwood) | `npm run start:wildwood` |
| Solve co-op puzzles in [Echo Valley](docs/sdk-demos.md#try-echo-valley) | `npm run start:valley` |
| Open the [Studio editor](docs/sdk-demos.md#try-studio) | `npm run start:studio` |

## Share your game

For a TypeScript ESM project without a Simwren dependency, use `npm install simwren` for the default npm release. [Choose the exact SDK version](docs/reference.md#use-the-sdk) before you use a candidate API. For a complete standalone game, see how [Emberstead](https://github.com/danjdewhurst/emberstead/blob/main/simwren.ts) connects bots, private rooms and saved wins.

[Host a multiplayer game with Docker](docs/deploy.md) and [verify a match on two devices](docs/deploy.md#verify-a-game-on-two-devices). Active matches live in memory and end when the server restarts.

[Release notes](CHANGELOG.md) · [Compatibility](docs/release.md) · [Architecture](https://github.com/danjdewhurst/simwren/blob/main/ARCHITECTURE.md) · [Roadmap](https://github.com/danjdewhurst/simwren/blob/main/ROADMAP.md) · [Contributing](https://github.com/danjdewhurst/simwren/blob/main/CONTRIBUTING.md)
