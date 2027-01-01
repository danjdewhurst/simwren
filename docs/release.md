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
- **Deterministic results.** A change to `simulate`, `simwren/physics`, `simwren/level` or replay that gives a different state for the same rules and inputs. A recorded trace would then fail to replay. The [physics tests](https://github.com/danjdewhurst/simwren/blob/main/test/physics.test.ts), the [grid tests](https://github.com/danjdewhurst/simwren/blob/main/test/grid.test.ts) and the [maths tests](https://github.com/danjdewhurst/simwren/blob/main/test/trig.test.ts) pin hashes of seeded results. A changed hash there is a breaking change.
- **Runtime support.** Dropping a supported Node.js version.

Self-hosting is an alpha. `simwren deploy`, `simwren host` and `simwren verify`, the Docker image, the control protocol between the CLI and the container, and the health and HTTP routes other than the room messages on `/play` have no 0.x compatibility promise. Any minor release can change them, and the changelog then says how. Use the CLI and the container from the same package version.

The starter that `simwren create` writes depends on `^VERSION` of the installed SDK when the SDK came from the npm registry. For 0.x, npm then installs patch releases only.

## Supported Node.js versions

Simwren supports Node.js 24 and 26 with npm. CI runs the full test suite on both versions, and each release is verified on both. `engines` accepts Node.js 24 or later. Other versions can work, but they are not tested. A release that drops a version is a breaking release.

## Upgrade a game

1. Read the changelog entries between your version and the new version. Follow each **Upgrade** and **Breaking Changes** section.
2. Record a reference trace with the current version: `npm run --silent playtest -- --record before.json`.
3. Install the new version: `npm install simwren@^VERSION` with the new version for a minor release or `npm update simwren` for a patch.
4. Run `npm run --silent check`. Then run `./node_modules/.bin/simwren replay before.json --json`.
5. If you also changed the rules, change `rulesRevision` in `simwren.ts` and record a new trace.

A browser client and its host must come from the same package version. Restart the host and reload the open tabs after an upgrade.

## Trace and save compatibility

A trace has a format `version`, a `gameId`, a `rulesRevision`, the initial state and every input frame with its expected state.

- **Trace format.** Every 0.x and 1.x release reads trace format version 1. A new format comes only in a minor or major release. The changelog then says which versions read it. A reader rejects a version it does not know with `TraceValidationError`. It never guesses. A trace reader ignores top-level fields that it does not know.
- **Rules.** `rulesRevision` is the game author's label for the rules. Simwren does not interpret it. `replay` reports the recorded and the current revision. A different revision alone is not an error. Replay compares each state and reports the first difference.
- **Across SDK versions.** A trace from any 0.1.x release replays on every later 0.1.x release with the same game rules. A minor release can change deterministic results only with upgrade instructions in the changelog.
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

[Release Please](https://github.com/googleapis/release-please) reads the commits on `main` and updates a release pull request. This repository uses rebase merges. Write each commit as a [Conventional Commit](https://www.conventionalcommits.org/en/v1.0.0/). A PR title alone does not reach the release notes.

| Commit subject | Effect before 1.0 |
| --- | --- |
| `fix: preserve the initial replay frame` | Patch |
| `feat(rooms): add an optional lobby filter` | Patch |
| `feat(rooms)!: change the seat message` | Minor |
| `docs: clarify the replay example` or `ci: update the test matrix` | No release on its own |

Use `!` for every [breaking change](#version-policy), even a fix. Explain the migration in the commit body. Include the steps in a `BREAKING CHANGE:` footer so they reach the generated notes. Link the issue as in this example.

<!-- guide: fragment -->
```text
fix(rooms)!: reject the old seat message

Refs #123

BREAKING CHANGE: Upgrade the host and browser together. Stop the old
host, deploy both packages at the same version and reload open tabs.
```

Leave the package version, lockfile version and [changelog](../CHANGELOG.md) to the release PR. Review its generated notes against the commits since the last stable tag. Check each upgrade step and issue link after every update.

## Publish a release

### One-time setup

1. Under GitHub **Settings → Actions → General → Workflow permissions**, enable **Allow GitHub Actions to create and approve pull requests**. Keep the default token read-only. The release workflow requests its own write permissions. Require human review of release PRs and changes to the workflow or publish scripts.
2. Once `.github/workflows/release.yml` exists on `main`, add a [trusted publisher](https://docs.npmjs.com/trusted-publishers/) in the npm settings for `simwren`. Select GitHub Actions, owner `danjdewhurst`, repository `simwren` and workflow filename `release.yml`. Set **Environment name** to `npm`. In GitHub, restrict the `npm` environment to the selected branch `main` with no tag rules. Allow direct `npm publish`. Separate permission to manage dist-tags is unnecessary.
3. Require two-factor authentication and disallow traditional tokens in [npm publishing access](https://www.npmjs.com/package/simwren/access). The GitHub-hosted publish job uses `id-token: write` for a short-lived OIDC identity. Do not add an npm token to Actions.

### Approve a release

After successful push CI on `main`, Release Please opens or updates a release PR for releasable commits. Review the version, upgrade notes and changed files. If GitHub holds CI for approval, review the bot diff before you approve the run. If no checks appear, dispatch CI on the release branch. Wait until every CI job passes.

**Merge the release PR to authorize publication.** The rest runs automatically.

1. After push CI passes, the workflow creates the tag at the approved merge commit and copies the changelog entry to the GitHub release. The workflow checks the tagged commit against successful push CI on `main`.
2. The workflow tests the [package](#check-the-package) on Node.js 24 and 26. It checks the tag, manifest and registry before publication.
3. Only the publish job can request an npm identity. It uses the tested Node 26 archive with lifecycle scripts disabled. It checks the merged release PR, tag, current main commit and latest GitHub release again before upload. The publish job updates `latest`, checks the registry commit and archive integrity and confirms that other tags such as `next` did not change.
4. Both Node versions install the exact registry release and test a new game. Check the Actions run for the result. A GitHub release alone does not prove npm publication.

The commands below reproduce checks locally for diagnosis. See [recovery](#recover-from-a-failed-publication) if a job fails.

Allow only one publisher at a time. Avoid further merges until verification finishes. The expected non-stable tags in `test/publish.ts` apply to both initial uploads and retries. Update that baseline in a reviewed commit for any intentional tag change. Reserve prereleases for a separate review and use `next` for them. Never dispatch the stable workflow for a candidate.

### Check the package

<!-- guide: manual -->
```sh
npm ci
npm run check
npm pack --dry-run
```

`npm publish` does not run the checks, so run `npm run check` here. Use `npm pack --dry-run` for the file list. Expect only `LICENSE`, `README.md`, `CHANGELOG.md`, `SECURITY.md`, `package.json`, the listed `docs`, `docker/Dockerfile`, `deploy/health.json`, `dist/studio-runtime.json`, the compiled `dist/src` and `dist/deploy` directories, `templates/starter`, `templates/arcade` and `templates/host`. `files` in `package.json` leaves out two parts of these directories: the `dist/src/client/ui/*.js` modules, which `ui.js` already bundles, and the checkout host `dist/deploy/serve.*`. The MCP executable also ships eight compiled modules in `dist/examples/studio` (`mcp.js`, `mcp-project.js`, `mcp-request.js`, `game.js`, `behaviour.js`, `navigation.js`, `simulation.js` and `transform.js`). There must be no tests, other examples, TypeScript sources outside the templates, `.env` files, traces or archives. Record the file count, the package size and the unpacked size.

### Verify the tarball in a clean project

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

If no second official build is available locally, rely on the CI result for that version and record that fact in the release issue.

### Verify the published version

Allow a few minutes for registry propagation. Replace `VERSION` with the exact version without the leading `v`.

<!-- guide: privileged -->
```sh
gh release view vVERSION
npm view simwren@VERSION name version dist.tarball dist.integrity gitHead
npm dist-tag ls simwren
npm run --silent test:release -- --registry-version VERSION
```

Compare the registry `gitHead` with the tagged commit and verify `latest`. Check the workflow results for both Node.js versions. To repeat the test locally, run the last command with each Node.js version. It installs the exact release from npm and creates a game outside the checkout.

## Roll back a release

A published version is immutable. Prefer a fix and a deprecation. For manual registry changes, coordinate exclusive access with other maintainers and pause publication. Use an interactive owner login with two-factor authentication on a trusted machine. Keep credentials out of scripts and logs.

1. Inspect `npm dist-tag ls simwren`. If `latest` still points to the defective version and no fix is ready, run `npm dist-tag add simwren@GOOD_VERSION latest`. Check all tags again. Existing installs and exact pins still need a fix.
2. Run `npm deprecate simwren@VERSION "Defect DESCRIPTION. Use GOOD_VERSION."` with the actual version, defect and safe alternative. Document the defect in the GitHub release. Preserve the original tag.
3. Resume automation and merge a `fix:` commit. Check that the new release exceeds every affected published version. Verify it through the normal procedure.

If a release exposes a secret, rotate it immediately. Consult the [npm unpublish policy](https://docs.npmjs.com/policies/unpublish/) before removal. Limit removal to the affected version. Caches and mirrors can retain copies.

## Recover from a failed publication

First check the Actions logs, GitHub release, tag, `npm view simwren@VERSION version gitHead dist.integrity` and `npm dist-tag ls simwren`. Wait for registry propagation after a timeout. Stop if the commit differs or another release has overtaken the intended version. Never move a release tag or reuse a version.

| Failure | Recovery |
| --- | --- |
| No release PR | Check the commit subjects, push CI and repository permission for Actions to open PRs. If the Release workflow names a merged release PR, [recover it](#recover-an-untagged-release-merge). Retry the failed workflow once the cause is clear. |
| Push CI failed | Rerun transient failures on the same commit. If a release merge needs a fix commit, first [recover the untagged merge](#recover-an-untagged-release-merge). Manual CI does not replace successful push CI for publication. |
| Missing GitHub release or tag | Inspect the Release workflow logs and permissions. Resolve any partial release before retry. Manual npm recovery needs both the tag and GitHub release. |
| Publish guard or build failed | The newest changelog heading must match the package version and contain a real date on or before today in UTC. The guard also checks built files. A delayed merge needs no date edit. If the tagged source needs a correction, release a new version. |
| npm rejected authentication | Check the owner, repository, workflow filename, environment, direct publish permission and OIDC access. Correct the configuration before retry. |
| Upload timeout or version conflict | If the version exists, verify it before any further action. Never upload it again. If it remains absent, use manual recovery below. |
| Registry tests failed | Repeat verification after propagation. If the package is defective, [roll back](#roll-back-a-release). |

Only retry while the release PR merge commit is still the tip of `main`. The workflow identity and npm provenance must refer to that commit. If main has advanced and the release has no tag, [recover the untagged merge](#recover-an-untagged-release-merge). If it has a tag, prepare a new release. For the latest stable GitHub release created by this workflow with successful push CI on the tagged `main` commit, use **Actions → `release.yml` → Run workflow** on `main`. Enter the exact tag including `v`. The equivalent CLI command requires the real tag in place of `vVERSION`.

<!-- guide: privileged -->
```sh
gh workflow run release.yml --ref main -f tag=vVERSION
```

This dispatch can publish to `latest`. If the same version, commit, integrity and latest tag already match, it skips the upload and repeats verification. Monitor it through [registry verification](#verify-the-published-version). Keep the normal workflow as the only publisher.

### Recover an untagged release merge

A release merge gets no tag if its push CI fails or if another commit reaches `main` before the Release workflow runs. The release PR then keeps the label `autorelease: pending`. Release Please opens no new release PR while a merged PR has that label. The Release workflow fails on later commits and names the PR.

First check that the version has no tag, GitHub release or npm version. If the tag exists, do not revert. Replace the label `autorelease: pending` with `autorelease: tagged` and prepare a new release.

1. Revert the release merge commit in a new PR. Use a subject such as `chore: revert the untagged release X.Y.Z`. This restores the last published version in the package files, the changelog and `.release-please-manifest.json`. Without this step, Release Please finds no tag for the version in the manifest and collects commits from earlier releases again.
2. Merge the revert PR. Then remove the label `autorelease: pending` from the old release PR.
3. If the Release workflow for the revert commit failed before you removed the label, rerun it.

Release Please then opens a new release PR with all commits since the last tag. It can use the same version again, because that version was never tagged or published. Add any fix before you merge the new release PR.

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
| Defaults | By default, an invite lasts up to five minutes and a disconnected player has up to one minute to return. After the start, the earliest active deadline ends the room. The invite deadline applies only until all seats are connected together. [Before that](rooms.md#before-the-match-starts), an absent guest loses only the seat. A common timeout would change admission behaviour and require a minor release. Keep distinct limits. | Pass `{ inviteMs: 300_000, reconnectMs: 60_000 }` in room options to retain these windows. |
| Errors | Asset failures expose `code` and `asset`. Trace validation exposes `path` and `reason`. An additive code on trace errors can ship in a patch. Replacing the old fields would break handlers. | Narrow with `error instanceof TraceValidationError` and read `error.path` and `error.reason`. Keep a separate `error instanceof AssetError` branch for `error.code`. |
| Overlap | The single-room and multi-room transports have different admission and close contracts. Keep both pairs. Substitution on just one side breaks the wire protocol. | Move from `createHost` and `connect(draw, closed)` to `createRoomHost` and `connectRoom(request, { seat, draw, closed })` together. Store the seat token synchronously and handle the wider close reasons. |

### Retirement and release gates

1. Before deprecation, ship a tested replacement or document why none is safe. Mark the declaration with `@deprecated` and publish the first affected version, replacement, example and earliest removal in the guide and changelog.
2. Keep the old API functional throughout at least one complete subsequent non-prerelease minor line. For example, a notice in 0.2.1 permits removal no earlier than 0.4.0. This window covers API availability in new releases. Only the latest minor receives fixes. After 1.0, removal also needs a new major.
3. Before removal, migrate the starter and examples, test old and new paths during the window and verify the documented migration in a clean consumer. Record the break and upgrade steps. Delay removal if evidence is missing.
4. Before 1.0, resolve each experimental and internal row by promotion with standalone evidence or completed retirement. Audit signatures, defaults, errors, CLI output, wire compatibility and deterministic results against the last published package. Test historical saves and traces, bot matches, replay and a two-client reconnect. Require a clean starter install, `npm run check` and `npm run test:release` on Node 24 and 26, published migration notes and a rollback rehearsal.

### Deprecated modules

Only demos use these modules. No game needed them, so the SDK will stop shipping them. They are deprecated from 0.4.3 and keep working in every 0.4 and 0.5 release. Version 0.6.0 is the earliest release that can remove them.

| Module in `simwren/` | Replacement |
| --- | --- |
| `combat` | Copy [`combat.ts`](https://github.com/danjdewhurst/simwren/blob/v0.4.2/src/combat.ts). Change the import of `./game.ts` to `simwren` and the import of `./world3d.ts` to `simwren/world3d`. |
| `fair-play` | Copy [`fair-play.ts`](https://github.com/danjdewhurst/simwren/blob/v0.4.2/src/fair-play.ts). It imports nothing. |
| `host` | Copy [`host.ts`](https://github.com/danjdewhurst/simwren/blob/v0.4.2/src/host.ts). It imports nothing. |
| `inventory` | Copy [`inventory.ts`](https://github.com/danjdewhurst/simwren/blob/v0.4.2/src/inventory.ts). It imports nothing. |
| `matchmaking` | Copy [`matchmaking.ts`](https://github.com/danjdewhurst/simwren/blob/v0.4.2/src/matchmaking.ts). It imports nothing. |
| `rpg` | Copy [`rpg.ts`](https://github.com/danjdewhurst/simwren/blob/v0.4.2/src/rpg.ts). It imports nothing. |
| `spectators` | None is safe to copy, because the module uses internal socket checks. Record the match with `createTraceRecorder` and review it with [`replay` and `inspect`](sdk-cli.md#local-cli). For live viewers, stay on 0.5 until your host has its own read-only endpoint. |

The [MIT licence](../LICENSE) lets you change a copied module. Keep its notice with the copy. For example, save `inventory.ts` beside `game.ts`, then change one import:

<!-- guide: output -->
```diff
-import { createInventory } from "simwren/inventory";
+import { createInventory } from "./inventory.ts";
```

If your game uses one of these modules, [open an issue](https://github.com/danjdewhurst/simwren/issues) before 0.6.0. A real game is a reason to keep it.

### SDK inventory

The SDK inventory test compares these rows with the package manifest and emitted declarations during `npm test`. Keep paths and names in lexical order. Review signature and behaviour changes separately.

| Import | Status | Public names |
| --- | --- | --- |
| `simwren` | stable | Game, PlayerInterest, PrivateGame, Rules, Snapshot, acceptsCommand, playerView, projectInterest, simulate |
| `simwren/assets` | experimental | AssetError, AssetErrorCode, AssetType, Assets, Frame, SpriteSheet, openAssets |
| `simwren/audio` | experimental | AudioChannel, AudioOptions, AudioProblem, AudioStatus, GameAudio, bindSound, createAudio, tone |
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
| `simwren/input` | experimental | CommandOf, anyOf, command, flag, integer, oneOf, text |
| `simwren/inventory` | experimental | Catalogue, InventoryCommand, InventoryState, InventoryView, Stack, createInventory |
| `simwren/layout` | experimental | LayoutPlan, LayoutResult, generateLayout |
| `simwren/level` | stable | EnterOptions, Entity, JsonValue, Level, LevelError, LevelErrorCode, Spawn, Tile, World, addEntity, distanceFields, enterLevel, findRoute, levelFormat, levelVersion, parseLevel, parseLevels, sceneTracker, solid, spawnedId, tileAt |
| `simwren/level3d` | experimental | Appearance, Asset, BehaviourTree, Cell, Level, Placement, Rules, compileLevel, importOBJ, parseLevel |
| `simwren/matchmaking` | experimental | PublicLobby, RatedPlayer, createMatchmaker |
| `simwren/model3d` | experimental | animateCharacter, loadModel |
| `simwren/package.json` | internal | default |
| `simwren/physics` | stable | Body, BodyContact, Box, PhysicsOptions, PhysicsStep, Sides, atan2, cos, firstHit, overlaps, physicsLimit, physicsUnit, sin, slide, snap, spatial, stepBodies |
| `simwren/plugins` | experimental | Plugin, PluginError, PluginRequest, enablePlugin |
| `simwren/predict` | experimental | PredictionOptions, PredictionStats, createPredictor |
| `simwren/project` | stable | Project, defineProject |
| `simwren/project3d` | experimental | Project, parseProject, projectLevel, readProject |
| `simwren/random` | experimental | createRandom |
| `simwren/rooms` | stable | Admission, RoomClose, RoomEvents, RoomSnapshot, Seat, connectRoom, partialDecoder |
| `simwren/rpg` | experimental | Character, RpgInput, RpgRules, createRpg |
| `simwren/server` | stable | AssetDeclaration, AssetListError, ChatPolicy, RoomCapture, RoomEvent, RoomInfo, RoomOptions, RoomRecovery, SaveError, SaveOptions, SaveStore, WorldConflict, WorldRules, assetFiles, attachRoom, attachRooms, createHost, createLocalSaveStore, createPersistentRoomHost, createPostgresSaveStore, createRoomHost, createSqliteSaveStore, openWorld, roomClientFiles, upgradeSave |
| `simwren/spatial3d` | experimental | spatialMix |
| `simwren/spectators` | experimental | SpectatorOptions, attachSpectators |
| `simwren/testing` | stable | Exploration, Trace, TraceStep, TraceValidationError, createTraceRecorder, explore, inspectTick, replayTrace, reviewReplayFix, runBots, traceTimeline, validateTrace |
| `simwren/ui` | experimental | Box, Camera, Clip, Control, Layered, MatchDisplay, PlayerBinding, PlayerPreferences, Sheet, Tile, bindControls, bindLook, bindMovement, bindReplay, bindTiles, canvas2d, createReplay, follow, frameAt, isometric, observeCanvas, playerPreferences, preferenceProblem, scoreboard, subtitle |
| `simwren/vehicles` | experimental | VehicleConfig, VehicleInput, VehicleState, VehicleWorld, createVehicle |
| `simwren/voice` | experimental | createVoice |
| `simwren/world3d` | experimental | Box, Point, World, defineWorld, enterWorld, heightAt, overlaps, radius, travel |
