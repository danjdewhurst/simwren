# Releases

Simwren is published to npm as [`simwren`](https://www.npmjs.com/package/simwren). The package contains the SDK, the `simwren` command, the starter templates and the user guides. The [changelog](../CHANGELOG.md) lists the changes in each version.

[Versions](#version-policy) · [SDK inventory](#sdk-inventory) · [Node.js](#supported-nodejs-versions) · [Upgrade](#upgrade-a-game) · [Traces and saves](#trace-and-save-compatibility) · [Release notes](#release-notes) · [Publish](#publish-a-release) · [Roll back](#roll-back-a-release) · [Recover](#recover-from-a-failed-publication)

## Version policy

Simwren uses [semantic versioning](https://semver.org/). Before 1.0.0, the minor number marks a breaking change.

| Release | Example | Contents |
| --- | --- | --- |
| Patch | 0.1.0 → 0.1.1 | Fixes and compatible additions. A game that worked keeps working, and its traces replay with the same results. |
| Minor | 0.1.1 → 0.2.0 | Any breaking change, with upgrade steps in the changelog. It can also contain new features. |
| Major | 0.x → 1.0.0 | The first stable contract. After 1.0.0, only a major release can break it. |

Only the latest 0.x minor line gets fixes. For example, after 0.2.0 a fix goes into 0.2.1, not 0.1.x. Report security problems as the [security policy](../SECURITY.md) describes.

These changes are breaking:

- **Public exports.** Removing or renaming an entry point in `package.json` `exports`, an exported name, a type parameter or a required option. A narrower parameter type, a wider return type or a changed default also counts. Deep imports such as `simwren/dist/src/game.js` are not public and the package blocks them.
- **CLI.** Removing or renaming a command or flag, a different exit code, or a changed or removed field in `--json` output. New commands, new optional flags and new JSON fields are compatible.
- **Wire format.** Any change to a room message, including a new field. The `simwren/rooms` client rejects a `seat` or frame message with a field that it does not know, and hosts accept only the exact admission shapes. A changed close code is also breaking. See the [room guide](rooms.md#wire-messages).
- **Trace and save formats.** A new `version` of the trace or save file, or a read that rejects a file that the previous version accepted.
- **Project files.** A change to the shape of `simwren.ts` that the CLI loads, or to the `assets.json` format, that makes a valid project fail or behave differently.
- **Deterministic results.** A change to `simulate`, `simwren/physics`, `simwren/level` or replay that gives a different state for the same rules and inputs. A recorded trace would then fail to replay.
- **Runtime support.** Dropping a supported Node.js version.

Self-hosting is an alpha. `simwren deploy`, `simwren host` and `simwren verify`, the Docker image, the control protocol between the CLI and the container, and the health and HTTP routes other than the room messages on `/play` have no 0.x compatibility promise. Any minor release can change them, and the changelog then says how. Use the CLI and the container from the same package version.

The starter that `simwren create` writes depends on `^VERSION` of the installed SDK when the SDK came from the npm registry. For 0.x, npm then installs patch releases only.

## Supported Node.js versions

Simwren supports Node.js 24 and 26 with npm. CI runs `npm run check` on both versions, and each release is verified on both. `engines` accepts Node.js 24 or later. Other versions can work, but they are not tested. A release that drops a version is a breaking release.

## Upgrade a game

1. Read the changelog entries between your version and the new version. Follow each **Upgrade** section.
2. Record a reference trace with the current version: `npm run --silent playtest -- --record before.json`.
3. Install the new version: `npm install simwren@^0.2.0` for a minor release or `npm update simwren` for a patch.
4. Run `npm run --silent check`. Then run `./node_modules/.bin/simwren replay before.json --json`.
5. If you also changed the rules, change `rulesRevision` in `simwren.ts` and record a new trace.

A browser client and its host must come from the same package version. Restart the host and reload the open tabs after an upgrade.

## Trace and save compatibility

A trace has a format `version`, a `gameId`, a `rulesRevision`, the initial state and every input frame with its expected state.

- **Trace format.** Every 0.x and 1.x release reads trace format version 1. A new format comes only in a minor or major release. The changelog then says which versions read it. A reader rejects a version it does not know with `TraceValidationError`. It never guesses. A trace reader ignores top-level fields that it does not know.
- **Rules.** `rulesRevision` is the game author's label for the rules. Simwren does not interpret it. `replay` reports the recorded and the current revision. A different revision alone is not an error. Replay compares each state and reports the first difference.
- **Across SDK versions.** A trace from any 0.1.x release replays on every later 0.1.x release with the same game rules. A minor release can change deterministic results only with a note in **Upgrade**.
- **Saves.** The [room host](rooms.md#save-format-and-storage) reads strict `simwren-save` versions 1 and 2. Each new field requires a new version.

Keep traces and saves private. They contain game state.

### Upgrade a player save

Version 2 is an opt-in **breaking format addition**. Release it in a new 0.x minor or, after 1.0, a major. A patch must not introduce it or change the default writer. Upgrade every reader before the first conversion.

| Host | New profile | v1 on disk | v2 on disk | Future version |
| --- | --- | --- | --- | --- |
| v1 only | Writes v1 | Reads and writes v1 | Refuses | Refuses |
| v1 and v2 | Writes v1 | Reads and writes v1 | Reads and writes v2 | Refuses |

Both versions require a UTF-8 JSON object of at most 1 MiB with exactly the specified fields. Version 1 has `format` (`"simwren-save"`), numeric `version` (1), `gameId` (1–64 ASCII letters, digits, dots, underscores or hyphens, first character alphanumeric), `profile` (64 lowercase hex digits) and `progress` (game-approved JSON). Version 2 changes `version` to 2 and adds `sha256`, the lowercase hex SHA-256 digest of the UTF-8 bytes of `JSON.stringify([gameId, profile, progress])` after parsing. Preserve object key order in progress. The checksum detects accidental changes. Anyone who can rewrite the file can recompute it.

Call `await upgradeSave({ store, gameId, accepts }, profile, 2)` from `simwren/server` with exclusive store access and the public profile ID from the filename. The caller closes the store. The SDK checks the source and encoded result against the expected game, profile, format, size and pure game predicate before one atomic write. It returns `"upgraded"` or, for valid v2, `"unchanged"` without a write. Missing or invalid saves and unsupported targets (including downgrades) reject with `SaveError`. Invalid ID arguments throw `RangeError`. Storage failures propagate. Custom stores must guarantee atomic replacement. The SDK preserves progress. For game schema changes, accept old progress in `accepts` and convert it in `restore` separately.

Disable automatic restarts and stop every host that uses the directory. Keep a private backup outside the save root. Try this example from a built checkout in one shell. For a real game use its store, ID, profile and predicate in place of Tally's.

<!-- guide: upgrade -->
```sh
set -eu
umask 077
work=$(mktemp -d)
mkdir -p "$work/saves/tally"
id=$(node -p 'require("./test/fixtures/save-v1.json").profile')
file="$work/saves/tally/$id.json"
cp test/fixtures/save-v1.json "$file"
cp -p "$file" "$work/original.json"
cmp "$file" "$work/original.json"

node --input-type=module - "$work/saves" "$id" <<'JS'
import { createLocalSaveStore, SaveError, upgradeSave } from "simwren/server"
import { tallySaves } from "./test/save-game.ts"
async function convert() {
  const store = createLocalSaveStore(process.argv[2])
  try {
    const saves = tallySaves(store)
    console.log(await upgradeSave(saves, process.argv[3], 2)) // upgraded
    console.log(await upgradeSave(saves, process.argv[3], 2)) // unchanged
  } finally {
    await store.close()
  }
}
convert().catch(error => {
  console.error("Save upgrade failed", error instanceof SaveError ? error.code : "storage or game error")
  process.exitCode = 1
})
JS
```

After interruption the local store retains the last complete file and ignores temporary files. Retry the Node command to validate or finish the upgrade. If validation fails, inspect the cause before restart. To restore v1 for rollback, keep hosts stopped and use the verified backup. This discards later progress, so retain the current file too.

<!-- guide: recover -->
```sh
backup=$(mktemp "$work/before-recovery.XXXXXX")
cp "$file" "$backup"
cmp "$file" "$backup"
tmp=$(mktemp "$file.XXXXXX")
cp "$work/original.json" "$tmp"
cmp "$work/original.json" "$tmp"
mv "$tmp" "$file"
cmp "$work/original.json" "$file"
```

## Release notes

Each release has an entry in [CHANGELOG.md](../CHANGELOG.md) with the heading `## [VERSION] - YYYY-MM-DD`. Use the UTC day of publication. List the changes under **Added**, **Changed**, **Fixed** and **Removed**. Give each breaking change an **Upgrade** step. Link each issue. Move the finished items from **Unreleased** into the new entry. Each pull request with a user-visible change adds its line under **Unreleased**. The package test checks that the newest heading matches `package.json`. Use the same text for the GitHub release.

## Publish a release

Publish from an up-to-date `main` after all CI jobs pass. Use an npm account with write access to `simwren` and two-factor authentication. The package sets `publishConfig.access` to `public`.

Run third-party code only from the lockfile on the machine that holds the publish credentials. Do not run `npx node@VERSION` or other packages that npx downloads there.

Allow only one publisher at a time, including automation. Hold exclusive access from the first tag check through final verification for both publication and rollback. Stop if you cannot guarantee exclusive access.

Before you publish 0.2.0, run `npm dist-tag ls simwren` under exclusive access. Expect `latest` at `0.1.0` and `next` at `0.2.0-rc.1`. Stop and reassess if either differs. After publication, verify that only `latest` changed to `0.2.0`.

### Standalone trial candidate (historical)

For 0.2.0, skip this historical procedure and continue with step 1.

Use `0.2.0-rc.1` for Emberstead, the race and the management game. A `Pending` heading reserves a section in the changelog only. The publish guard rejects it. Replace it with the UTC date in the final release commit. Verify all Node jobs and Last Light (Chrome) on that commit before publication.

Record the current tags with `npm dist-tag ls simwren`. Confirm that `latest` is `0.1.0` and that `next` is absent. Stop and reassess if either changed. For this candidate use **`npm publish --tag next`** instead of the generic publish commands below. After the tag push in step 4, replace its GitHub command with `gh release create v0.2.0-rc.1 --verify-tag --prerelease --latest=false --title "simwren 0.2.0-rc.1" --notes-file NOTES.md`. Check that only `next` changed and run step 5 with the exact version. Record the merged commit, registry `gitHead`, `dist.integrity` and test results in [#208](https://github.com/danjdewhurst/simwren/issues/208). The local pack hash alone cannot verify a registry release.

In each trial run `npm install --save-exact simwren@0.2.0-rc.1` even after starter creation. Commit the lockfile and verify the exact version with `npm ls simwren`. Never substitute a local archive for the registry trial. To withdraw this candidate, record both npm tags again under exclusive access. Only if `next` still points to this version, run `npm dist-tag rm simwren next`. Verify with `npm dist-tag ls simwren` that `next` is absent and `latest` retains its previous value. See [rollback](#roll-back-a-release) for deprecation. Existing pins still install the withdrawn version.

### 1. Prepare the version and the changelog

<!-- guide: privileged -->
```sh
git switch main && git pull --ff-only
git status --short            # expect no output
npm view simwren versions --json   # E404 before the first release
node -p 'require("./package.json").version'
```

Choose the next version from the [policy](#version-policy). It must not exist on npm, because npm never accepts a version number twice. To change it, run `npm version VERSION --no-git-tag-version`. This updates `package.json` and `package-lock.json`. Add the changelog entry in the same pull request. Update the exact package pins in the SDK and Studio MCP install blocks. Check version labels in the README and example index. Before publication, verify these instructions with the local archive.

Compare the changelog with the changes since the last release. For the first release, compare it with the closed issues and merged pull requests instead.

<!-- guide: privileged -->
```sh
git log --oneline vPREVIOUS..HEAD
gh pr list --state merged --base main --limit 200   # first release only
gh issue list --state closed --limit 200            # first release only
```

The last commit before publication sets the release date. Use the UTC day of publication.

<!-- guide: manual -->
```sh
date -u +%F
```

Put that date in the `## [VERSION] - YYYY-MM-DD` heading, commit it and merge it into `main`. Then publish on the same UTC day. The `prepublishOnly` guard stops `npm publish` if the newest heading does not name this version and today's UTC date, or if `dist` is missing. The guard runs no tests and starts no npm process, so it adds no delay while a one-time code or a token is in use.

### 2. Check the package

<!-- guide: manual -->
```sh
npm ci
npm run check
npm pack --dry-run
```

`npm publish` does not run the checks, so run `npm run check` here. Use `npm pack --dry-run` for the file list. It lists every file. Expect only `LICENSE`, `README.md`, `CHANGELOG.md`, `SECURITY.md`, `package.json`, the listed `docs`, `docker/Dockerfile`, `deploy/health.json`, compiled `dist/src` and `dist/deploy` files, `templates/starter` and `templates/arcade`. The MCP executable also ships eight compiled modules in `dist/examples/studio` (`mcp.js`, `mcp-project.js`, `mcp-request.js`, `game.js`, `behaviour.js`, `navigation.js`, `simulation.js` and `transform.js`). There must be no tests, other examples, TypeScript sources outside the templates, `.env` files, traces or archives. Record the file count, the package size and the unpacked size.

### 3. Verify the tarball in a clean project

Run the release check on Node.js 24 and on Node.js 26.

<!-- guide: manual -->
```sh
npm run --silent test:release
```

The script runs on POSIX systems. It packs the checkout and installs the tarball in a new project outside the checkout. It checks that every child npm process runs on the same Node.js binary. It imports each public entry point and confirms that a deep import fails. It then runs `create`, `npm install`, `check`, `playtest`, `replay` and `inspect` in a new game. It prints one JSON result with the package name, version, Node.js and npm versions and archive size. It needs registry read access for the package dependencies. Add `--keep` to keep the temporary projects.

For the second Node.js version, use an official build. Install it with nvm, fnm or Volta, or download the archive from [nodejs.org](https://nodejs.org/en/download) and check it against `SHASUMS256.txt`. Then put its `bin` directory first in `PATH` for one run:

<!-- guide: manual -->
```sh
PATH="/path/to/node-v26/bin:$PATH" node test/release.ts
```

If no second official build is available on the publishing machine, rely on the CI result for that version and record that fact in the release issue.

### 4. Publish

Choose one way to authenticate. Prereleases such as `0.2.0-rc.1` need `--tag next`, so that `latest` stays on the last stable version.

**Interactive.** Log in with `npm login` and run the command below. When npm asks, enter a code from your authenticator or approve the request in the browser.

<!-- guide: privileged -->
```sh
npm publish
```

**Granular access token.** Use this path only when an interactive login is not possible. On npmjs.com, create a granular access token with read and write access to `simwren` only. Select **Bypass two-factor authentication** and the shortest expiry. Never put the token in a repository file or in your normal `~/.npmrc`. The commands below give it to the publish command only, through a temporary user configuration that refers to an environment variable.

<!-- guide: privileged -->
```sh
NPMRC="$(mktemp)"
printf '%s\n' '//registry.npmjs.org/:_authToken=${SIMWREN_NPM_TOKEN}' > "$NPMRC"
read -rs SIMWREN_NPM_TOKEN      # paste the token, then press Enter
SIMWREN_NPM_TOKEN="$SIMWREN_NPM_TOKEN" npm publish --userconfig "$NPMRC"
unset SIMWREN_NPM_TOKEN
rm -f "$NPMRC"
```

`prepublishOnly` runs the fast guard, and `prepack` builds again. Both run with the token in their environment. Revoke the token on npmjs.com right after step 5.

Then tag the published commit and create the GitHub release.

<!-- guide: privileged -->
```sh
git tag -a vVERSION -m "simwren VERSION"
git push origin vVERSION
gh release create vVERSION --title "simwren VERSION" --notes-file NOTES.md
```

Put the changelog entry for that version in `NOTES.md`.

### 5. Verify the published version

The registry can take a few minutes to serve a new version.

<!-- guide: privileged -->
```sh
npm view simwren@VERSION name version dist.tarball dist.integrity gitHead
npm dist-tag ls simwren
npm run --silent test:release -- --registry-version VERSION
```

Repeat the last command with the other Node.js version, as in step 3. With `--registry-version`, the script installs that exact version from npm. It creates the game with `npx simwren@VERSION create`, so the game has no link to the checkout. For prereleases it checks the generated caret range, then pins the requested version before the first game install. Record the results in the release issue. Revoke a publish token now. Find its ID with `npm token list`, then run `npm token revoke ID`, or revoke it on npmjs.com. The revoke command needs two-factor authentication, as in step 6.

### 6. Protect the package after the first publication

Do this once, after the first version is public. Run the commands in a terminal after `npm login`. The second command needs two-factor authentication. npm asks for a code from your authenticator, or it shows a link to approve in the browser. If stdin or stdout is not a TTY, for example in a script or an agent shell, npm does not ask. It fails with `EOTP` and hides the link. Then add `--otp CODE`, or run the command again in an interactive terminal and approve the link. Use the terminal if your account has only a security key.

<!-- guide: privileged -->
```sh
npm owner ls simwren                 # expect only the maintainer account
npm access set mfa=publish simwren
```

npm has no command that shows this setting. To check it, open `https://www.npmjs.com/package/simwren/access` while you are logged in. Under **Publishing access**, expect the option that requires two-factor authentication and disallows tokens.

With `mfa=publish`, npm requires two-factor authentication for each publication and refuses tokens, including granular tokens that bypass two-factor authentication. Later releases therefore use an interactive login or GitHub Actions trusted publishing.

## Roll back a release

You cannot replace a published version. Prefer a fix and a deprecation.

1. Fix the defect on `main`. Publish the next patch version with the procedure above.
2. Deprecate the bad version, so that npm shows a warning on each install:

   <!-- guide: privileged -->
   ```sh
   npm deprecate simwren@VERSION "Defect DESCRIPTION. Use FIXED_VERSION."
   ```

3. Under exclusive access, run `npm dist-tag ls simwren`. If the bad version still has the `latest` tag and no fix is ready, move the tag to the last good version: `npm dist-tag add simwren@GOOD_VERSION latest`.
4. Add the defect and the fixed version to the changelog.

Unpublish only single versions, and only for a release that must not be available, such as one with a secret: `npm unpublish simwren@VERSION`. Keep at least one version. npm permits this within 72 hours of publication if no other public package depends on the version. After 72 hours, npm also requires fewer than 300 downloads in the last week and a single owner. npm never accepts that version number again. Rotate any exposed secret first. An unpublication does not remove copies in caches and mirrors.

The first release has only one version. Its options are a fast 0.1.1 with a deprecation of 0.1.0, or an unpublication of the whole package within 72 hours: `npm unpublish simwren --force`. After a whole-package unpublication, nobody can publish `simwren` for 24 hours. After that, another account can take the name.

## Recover from a failed publication

Run `npm view simwren@VERSION version` first. Wait a few minutes before you trust an E404.

| Symptom | Cause | Recovery |
| --- | --- | --- |
| `prepublishOnly` or `prepack` fails | The changelog date, the version heading or the build | Nothing was published. Fix the cause. If it needs a commit, merge it into `main` and start again at step 2. |
| EOTP | The one-time code is missing or expired | Nothing was published. Run only the publish command again with a new code. Do not run the checks again. |
| E401 | No login or an expired token | Nothing was published. Log in again, or create a new token, and run only the publish command again. |
| E403 "You do not have permission" | The account cannot publish `simwren` | Nothing was published. Stop. Run `npm owner ls simwren` and check the account. |
| E403 "Package name too similar to existing packages" | npm blocks the name | Nothing was published. Stop. The first release needs a different name or a scope, which changes every guide. |
| E403 about two-factor authentication with a token | The token does not bypass two-factor authentication, or the package has `mfa=publish` | Nothing was published. Revoke the token. Use an interactive login, or create a token with **Bypass two-factor authentication** before step 6. |
| E403 "cannot publish over" or E409 | The version exists | Do not retry. Use `npm view` to inspect the existing version. Choose the next version. |
| Network error or a timeout during upload | The upload may be partial | Run `npm view`. npm publishes a version completely or not at all. If the version exists, go to step 5. If not, run only the publish command again. |
| `npm view` shows the version, but step 5 fails | The package is defective | [Roll back](#roll-back-a-release) with a patch release. |
| The tag or GitHub release is absent | A step after `npm publish` failed | Tag the commit in `gitHead` from `npm view simwren@VERSION gitHead`. Then create the GitHub release. |

## SDK stability and the path to 1.0

This inventory describes the source revision that contains this guide. For an installed release, consult its own guide. The registry's original 0.1.0 lacks later additions.

- **Stable** identifies the core game, deterministic simulation, project, test and room contracts we plan to carry into 1.0.
- **Experimental** identifies optional systems that still need standalone use and compatibility evidence. Pin an exact release for trials.
- **Internal** identifies metadata intended for tools. Read the package version for diagnostics. Avoid dependencies on the build layout.

All three classes remain public under the [version policy](#version-policy). A label grants no exception for a patch. A row applies to every name in it, including types and re-exports. Overloads share one name. The JSON module has a default export. The CLI and wire protocols have separate rules above.

### Migration decisions

These proposals preserve current behaviour. The examples use today's API.

| Concern | Impact and plan | Migration example |
| --- | --- | --- |
| Names | Both balance and host export `Assignment` for different jobs. Add descriptive aliases in a patch if needed. Removal of either old name breaks imports. | Use `import type { Assignment as MatchAssignment } from "simwren/host"` beside `import type { Assignment as BalanceAssignment } from "simwren/balance"`. |
| Defaults | By default, an invite lasts up to five minutes and a disconnected player has up to one minute to return. The earliest active deadline ends the room. The invite deadline applies only until all seats have tokens. A common timeout would change admission behaviour and require a minor release. Keep distinct limits. | Pass `{ inviteMs: 300_000, reconnectMs: 60_000 }` in room options to retain these windows. |
| Errors | Asset failures expose `code` and `asset`. Trace validation exposes `path` and `reason`. An additive code on trace errors can ship in a patch. Replacing the old fields would break handlers. | Narrow with `error instanceof TraceValidationError` and read `error.path` and `error.reason`. Keep a separate `error instanceof AssetError` branch for `error.code`. |
| Overlap | The single-room and multi-room transports have different admission and close contracts. Keep both pairs. Substitution on just one side breaks the wire protocol. | Move from `createHost` and `connect(draw, closed)` to `createRoomHost` and `connectRoom(request, { seat, draw, closed })` together. Store the seat token synchronously and handle the wider close reasons. |

### Retirement and release gates

1. Before deprecation, ship a tested replacement or document why none is safe. Mark the declaration with `@deprecated` and publish the first affected version, replacement, example and earliest removal in the guide and changelog.
2. Keep the old API functional throughout at least one complete subsequent non-prerelease minor line. For example, a notice in 0.2.1 permits removal no earlier than 0.4.0. This window covers API availability in new releases. Only the latest minor receives fixes. After 1.0, removal also needs a new major.
3. Before removal, migrate the starter and examples, test old and new paths during the window and verify the documented migration in a clean consumer. Record the break and upgrade steps. Delay removal if evidence is missing.
4. Before 1.0, resolve each experimental and internal row by promotion with standalone evidence or completed retirement. Audit signatures, defaults, errors, CLI output, wire compatibility and deterministic results against the last published package. Test historical saves and traces, bot matches, replay and a two-client reconnect. Require a clean starter install, `npm run check` and `npm run test:release` on Node 24 and 26, published migration notes and a rollback rehearsal.

### SDK inventory

The SDK inventory test compares these rows with the package manifest and emitted declarations during `npm test`. Keep paths and names in lexical order. Review signature and behaviour changes separately.

| Import | Status | Public names |
| --- | --- | --- |
| `simwren` | stable | Game, PlayerInterest, PrivateGame, Rules, Snapshot, acceptsCommand, playerView, projectInterest, simulate |
| `simwren/assets` | experimental | AssetError, AssetErrorCode, AssetType, Assets, Frame, SpriteSheet, openAssets |
| `simwren/audio` | experimental | AudioChannel, AudioOptions, AudioProblem, AudioStatus, GameAudio, createAudio |
| `simwren/balance` | experimental | Assignment, BalanceConfig, BalanceMatch, runBalance |
| `simwren/camera3d` | experimental | CameraKey, CameraPose, CameraRig, createCameraDirector |
| `simwren/character` | experimental | Character, CharacterInput, Surface, createCharacter, stepCharacter |
| `simwren/client` | stable | connect |
| `simwren/combat` | experimental | Collider, CombatState, Fighter, Fire, Weapon, createCombat |
| `simwren/construction` | experimental | Build, Cell, Edit, Part, Structure, construction, footprint, isEdit |
| `simwren/dynamics3d` | experimental | carry, pushOnTrack, shuttle, triggered |
| `simwren/environment` | experimental | Calendar, Environment, environmentAt, parseCalendar |
| `simwren/fair-play` | experimental | FairPlayEvidence, FairPlayLimits, FairPlaySample, createFairPlay |
| `simwren/follow3d` | experimental | createFollowCamera |
| `simwren/host` | experimental | AllocationError, Assignment, MatchInstance, createMatchHost |
| `simwren/inventory` | experimental | Catalogue, InventoryCommand, InventoryState, InventoryView, Stack, createInventory |
| `simwren/layout` | experimental | LayoutPlan, LayoutResult, generateLayout |
| `simwren/level` | stable | EnterOptions, Entity, JsonValue, Level, LevelError, LevelErrorCode, Spawn, Tile, World, addEntity, distanceFields, enterLevel, levelFormat, levelVersion, parseLevel, parseLevels, sceneTracker, solid, spawnedId, tileAt |
| `simwren/level3d` | experimental | Appearance, Asset, BehaviourTree, Cell, Level, Placement, Rules, compileLevel, importOBJ, parseLevel |
| `simwren/matchmaking` | experimental | PublicLobby, RatedPlayer, createMatchmaker |
| `simwren/model3d` | experimental | animateCharacter, loadModel |
| `simwren/package.json` | internal | default |
| `simwren/physics` | stable | Body, BodyContact, Box, PhysicsOptions, PhysicsStep, Sides, firstHit, overlaps, physicsLimit, physicsUnit, slide, snap, spatial, stepBodies |
| `simwren/plugins` | experimental | Plugin, PluginError, PluginRequest, enablePlugin |
| `simwren/predict` | experimental | PredictionOptions, PredictionStats, createPredictor |
| `simwren/project` | stable | Project, defineProject |
| `simwren/project3d` | experimental | Project, parseProject, projectLevel, readProject |
| `simwren/rooms` | stable | Admission, RoomClose, RoomEvents, RoomSnapshot, Seat, connectRoom, partialDecoder |
| `simwren/rpg` | experimental | Character, RpgInput, RpgRules, createRpg |
| `simwren/server` | stable | AssetDeclaration, AssetListError, ChatPolicy, RoomCapture, RoomEvent, RoomInfo, RoomOptions, RoomRecovery, SaveError, SaveOptions, SaveStore, WorldConflict, WorldRules, assetFiles, attachRoom, attachRooms, createHost, createLocalSaveStore, createPersistentRoomHost, createPostgresSaveStore, createRoomHost, createSqliteSaveStore, openWorld, roomClientFiles, upgradeSave |
| `simwren/spatial3d` | experimental | spatialMix |
| `simwren/spectators` | experimental | SpectatorOptions, attachSpectators |
| `simwren/testing` | stable | Exploration, Trace, TraceStep, TraceValidationError, createTraceRecorder, explore, inspectTick, replayTrace, reviewReplayFix, runBots, validateTrace |
| `simwren/ui` | experimental | Box, Camera, Clip, Control, Layered, MatchDisplay, PlayerBinding, PlayerPreferences, Sheet, bindControls, bindReplay, canvas2d, createReplay, follow, frameAt, isometric, playerPreferences, preferenceProblem, scoreboard, subtitle |
| `simwren/vehicles` | experimental | VehicleConfig, VehicleInput, VehicleState, VehicleWorld, createVehicle |
| `simwren/voice` | experimental | createVoice |
| `simwren/world3d` | experimental | Box, Point, World, defineWorld, enterWorld, heightAt, overlaps, radius, travel |
