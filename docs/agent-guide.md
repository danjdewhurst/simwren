# Build a two-player game with Simwren

Start with the [Last Light quickstart](../README.md#make-your-first-game) to install the game and play in two tabs. Stop the server with Ctrl+C. Work inside the generated game directory from here on. Only run [trusted projects](dev.md#project-files-and-trust).

For a specific [SDK version](reference.md#use-the-sdk), local archive or minimal layout, see [create a standalone game](sdk-projects.md#create-a-standalone-game). See [project settings and commands](sdk-projects.md#run-a-trusted-game-project). For installed flags, run `./node_modules/.bin/simwren COMMAND --help` with the command name.

## Change the game

- In `game.ts`, declare JSON-compatible state and inputs. Use `Game<State, Move>` for shared state or `PrivateGame<State, Move, View>` for a per-slot view. Only the view reaches that player and their bot. It must be plain JSON data too. Never put private choices in another player's view.
- Define a repeatable `initial()`. Check each input's shape with `accepts`. A command can have at most 2048 bytes of JSON text. A live room disconnects a player who sends more. Check the slot, turn and stale moves with `legal`. Each server step receives one input per slot or `null`. By default only the latest accepted command per slot enters the next tick. Return fresh state and never edit the arguments in place. `check` reports the first changed field. Keep clocks, I/O and unseeded randomness outside the rules.
- In `simwren.ts`, set a new game ID, rules revision, one bot per slot, `done` and a tick budget. Return a small public result from `report`. Keep a deterministic setup for bots and replay. The default live room assigns slots and starts fresh after a join or departure. The starter uses a separate live match ID.
- In `client.ts`, render snapshots from `connect`. Each snapshot has `slot`, `connected`, `state`, `tick` and `ack`. `send` returns the command's sequence or `false`. See [prediction](prediction.md) for real-time movement. Send choices to the server. Treat every client as untrusted. Use type-only imports for types. To predict with the rules, import the [game module](dev.md#game-modules-in-the-browser) that holds them. Each player can read an imported module. Edit `index.html` for markup and styles. For the responsive layout, replace `draw`, keep the text in `#count` up to date and use the server snapshot for both scores. See [browser UI](sdk-ui.md#browser-ui) for controls, canvas and scoreboards.
- For images, sprite sheets, fonts and audio, declare each file in `assets.json` and load it by name with `openAssets()` from `simwren/assets`. Keep files out of the rules. See [game assets](sdk-media.md#game-assets).
- For music and sound effects, pass those assets to `createAudio()` from `simwren/audio`. Keep sound off until the player turns it on, then call `unlock()` from input handlers while `audio.status` is not `running`. Change the track when the scene changes and give mute and volume controls. Without sound files, use `bindSound()` from the same module for a sound button and tones. See [music and sound effects](sdk-media.md#music-and-sound-effects).

## Choose the live room rules

Check the installed `Rules` declaration for these optional fields. Older private builds can lack them. Both apply to the live server only.

- Set `requireFullRoom: true` beside `slots` to ignore commands and pause steps until all players connect. Test with one real socket before the second joins. A disabled button cannot enforce the rule on the server.
- Set `inputPolicy: "first"` to keep each player's first valid command for that tick. To lock a choice for longer, store it in state and reject later attempts in `legal` until the round ends. Keep the default for movement that allows a new destination.

For several independent matches, follow the [local room setup](rooms.md#play-locally). By default the private host waits for every slot. To start with one player and let others join later, pass an [open co-op roster](rooms.md#open-co-op-roster). If a player disconnects from the default host, it drops uncommitted moves and pauses the clock. Test a reload after a committed move. Draw the full state for that slot even if the player has no legal moves. Keep the two live host methods in sync if you customize the initial state. Forward the supplied options to `createRoomHost`.

### Give each live match a random start

Every live room starts from `initial()`. If `initial()` is repeatable, each room of every deployment deals the same cards, and a player can learn the hidden cards of the next match. A `start(seed)` setting changes only `sweep` and `--seed`. No check reports this, so replace `initial()` for both live host methods in `simwren.ts`:

<!-- guide: fragment -->
```ts
import { randomInt } from "node:crypto";
import { defineProject, type Project } from "simwren/project";
import { createHost, createRoomHost } from "simwren/server";
import { game, type Move, type State } from "./game.ts";

const start = (seed: number): State => ({ ...game.initial(), random: seed }); // Deal from the seed here.
const project = defineProject(game, {
  // ...the settings above
  start,
});

const live = { ...game, initial: () => start(randomInt(2 ** 32)) };
export default {
  ...project,
  createHost: files => createHost(live, files),
  createRoomHost: (files, options) => createRoomHost(live, files, options),
} satisfies Project<State, Move>;
```

Bots, replay and `check` still use the fixed start. In the starter, keep `match: randomUUID()` in the live state too. Keep the seed out of each player's view. The spread works only for a plain game object. For a class, pass an instance whose own `initial()` returns the random start.

If your rules start the next round themselves, deal it with [`createRandom(state.random)`](sdk-rules.md#repeatable-randomness). A call to `game.initial()` in the rules returns the fixed start again. Open two private rooms and check that the starts differ.

## Prove the result

Run these commands in order. Stop at the first error. Check that the playtest is repeatable and the replay agrees with the recorded match.

<!-- guide: starter -->
```sh
npm run --silent check
trace_dir=$(mktemp -d)
./node_modules/.bin/simwren playtest --record "$trace_dir/proof.json" --json
./node_modules/.bin/simwren replay "$trace_dir/proof.json" --json
./node_modules/.bin/simwren inspect "$trace_dir/proof.json" --tick 1 --json
npm run --silent dev -- --port 0 --json
```

Keep the temporary directory and inspection output private. Use a new file for each recording. Inspect tick 0 for the initial state. To find when a value changed, use `inspect FILE --path '$.lights'` with a [path from the state](sdk-cli.md#local-cli) instead of one tick at a time. Open `/simwren-dev/seats` on the reported port to [see and play every seat on one page](dev.md#show-every-seat-on-one-page), for example in one screenshot. If the client stores player values in the browser, open the root page in two separate browser contexts instead. Try a wrong move. Finish a match. For a quick look in one browser, add `--bots` and [the bots play the other seats](dev.md#play-against-the-projects-bots). Check agreement on the result and reset after a disconnect. Stop the server with Ctrl+C.

Then run `./node_modules/.bin/simwren fuzz --json` to send missed, repeated and altered commands to the rules. Add an `invariant` in `simwren.ts` for facts that must hold in every match. See [fuzz the rules](sdk-projects.md#fuzz-the-rules). If the start of a match is random, add `start(seed)` and [sweep many seeds](sdk-projects.md#sweep-many-seeds). Live rooms do not use `start`, so also [give each live match a random start](#give-each-live-match-a-random-start).

See [reload after an edit](dev.md#reload-after-an-edit) for build status and [capture a player's view](dev.md#capture-a-players-view) for screenshots, including any tick of a recorded match. Keep private traces and screenshots out of commits.

## Deploy a verified game

For two devices, choose your [private HTTPS origin](deploy.md#private-proxy-configuration) first. Include it with `--origin` in the standalone deploy command. Without it, the test stays local.

Follow [deploy a standalone game](deploy.md#deploy-a-standalone-game) on a local Linux Docker host. Keep the readiness result and full image ID for rollback. A restart loses active matches.

For a host without Docker, write a folder with `deploy --output DIRECTORY` and [run it with Node.js](deploy.md#run-without-docker). The `host` and `verify` commands need a container.

Set up a private HTTPS route and [verify a game on two devices](deploy.md#verify-a-game-on-two-devices) before you invite players. Keep the invitation private. Test a two-player turn and a reload.

## Publish to a prepared private host

For a [Studio game](deploy.md#publish-a-studio-game), use the original trusted **Export game** archive. Add `--studio game.tar` to both publish commands below. Confirm both browsers can join the same room before sharing the link more widely.

Get permission to deploy this game. Ask the operator for a [prepared target](deploy.md#check-a-publishing-target) with a pinned SSH alias, private DNS, trusted HTTPS and the matching helper and gate. Register it once. Keep the project ID and hostname across edits. Use a trusted standalone game. For [player saves](deploy.md#publish-with-player-saves), use the local store in `data`, test compatibility and agree on downtime. Unpublish retains progress. Obtain separate approval for deletion. Run the checks above before publishing.

With the project CLI and a target named `friends`, run the following commands in one shell. Stop on any failure. Record the printed directory path privately. In a later shell, restore `receipts` to that absolute path and run `umask 077` again. Use a private directory outside the game and retain the receipt for the life of the deployment.

<!-- guide: privileged -->
```sh
umask 077
receipts=$(mktemp -d "$HOME/simwren.XXXXXXXX")
printf '%s\n' "${receipts:?}"
./node_modules/.bin/simwren target doctor --name friends --json
./node_modules/.bin/simwren publish --target friends --json > "${receipts:?}/first.json"
./node_modules/.bin/simwren status --target friends --json
```

Require `ok` and `ready` in the receipt. Compare its release with the routed release in status. Deliver the full `url` only to the intended players through a private channel. Never include it in logs, commits or screenshots. Each player opens the link first. One creates a room and shares the invitation privately with the other. Play a turn, reload and check the seat and state. End the match for everyone before replacing it.

For a failed publish, keep the error code and next step. For a connection problem, compare status with [bounded game events](deploy.md#diagnose-a-private-game) from `simwren logs --target friends --limit 30 --json`. Check the digest before attributing a failure to a version. Keep raw logs private.

After an edit, repeat the local checks. Use a fresh output file for every attempt. Never redirect over the input receipt.

<!-- guide: privileged -->
```sh
./node_modules/.bin/simwren publish --target friends --update "${receipts:?}/first.json" --wait 60 --json > "${receipts:?}/second.json"
./node_modules/.bin/simwren status --target friends --json
```

Keep the new receipt on success. Reopen the same link to start a new match. If the command fails, check `code`, `nextStep` and status. A failed check before commit normally restores the old release. After a lost update response, retry with the same inputs and a fresh output path. Ask the operator for help if the route is missing, recovery fails or the first receipt was lost. See [update recovery](deploy.md#update-a-private-game). For a deliberate [rollback](deploy.md#roll-back-a-private-game), use `simwren releases` to select an available digest. Confirm the current receipt and keep the new result private. Check the restored game with the same link.

For [approved removal](deploy.md#remove-a-private-game), verify the hostname, current release and zero rooms. After the successful update above, run `./node_modules/.bin/simwren unpublish --target friends --confirm "${receipts:?}/second.json" --json`. Expect `removed` and then `missing` from status. Delete the obsolete private receipts.
