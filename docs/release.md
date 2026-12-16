# Releases

Simwren is published to npm as [`simwren`](https://www.npmjs.com/package/simwren). The package contains the SDK, the `simwren` command, the starter templates and the user guides. The [changelog](../CHANGELOG.md) lists the changes in each version.

[Versions](#version-policy) · [Node.js](#supported-nodejs-versions) · [Upgrade](#upgrade-a-game) · [Traces and saves](#trace-and-save-compatibility) · [Release notes](#release-notes) · [Publish](#publish-a-release) · [Roll back](#roll-back-a-release) · [Recover](#recover-from-a-failed-publication)

## Version policy

Simwren uses [semantic versioning](https://semver.org/). Before 1.0.0, the minor number marks a breaking change.

| Release | Example | Contents |
| --- | --- | --- |
| Patch | 0.1.0 → 0.1.1 | Fixes and compatible additions. A game that worked keeps working, and its traces replay with the same results. |
| Minor | 0.1.1 → 0.2.0 | Any breaking change, with upgrade steps in the changelog. It can also contain new features. |
| Major | 0.x → 1.0.0 | The first stable contract. After 1.0.0, only a major release can break it. |

These changes are breaking:

- **Public exports.** Removing or renaming an entry point in `package.json` `exports`, an exported name, a type parameter or a required option. A narrower parameter type, a wider return type or a changed default also counts. Deep imports such as `simwren/dist/src/game.js` are not public and the package blocks them.
- **CLI.** Removing or renaming a command or flag, a different exit code, or a changed or removed field in `--json` output. New commands, new optional flags and new JSON fields are compatible.
- **Wire format.** A room message, field or close code that a client or host from the previous version rejects or reads differently. See the [room guide](rooms.md#wire-messages).
- **Trace and save formats.** A new `version` of the trace or save file, or a read that rejects a file that the previous version accepted.
- **Deterministic results.** A change to `simulate`, `simwren/physics`, `simwren/level` or replay that gives a different state for the same rules and inputs. A recorded trace would then fail to replay.
- **Runtime support.** Dropping a supported Node.js version.

The starter that `simwren create` writes depends on `^VERSION` of the installed SDK. For 0.x, npm then installs patch releases only.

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

- **Format.** Every release reads trace format version 1. A new format comes only in a minor release. The changelog then says which versions read it. A reader rejects a version it does not know with `TraceValidationError`. It never guesses. Older readers ignore the optional `restored` field.
- **Rules.** `rulesRevision` is the game author's label for the rules. Simwren does not interpret it. `replay` reports the recorded and the current revision. A different revision alone is not an error. Replay compares each state and reports the first difference.
- **Across SDK versions.** A trace from any 0.1.x release replays on every later 0.1.x release with the same game rules. A minor release can change deterministic results only with a note in **Upgrade**.
- **Saves.** Save files use format `simwren-save` version 1. The [room guide](rooms.md#save-format-and-storage) lists the checks on load. The same rules apply as for traces.

Keep traces and saves private. They contain game state.

## Release notes

Each release has an entry in [CHANGELOG.md](../CHANGELOG.md) with the heading `## [VERSION] - YYYY-MM-DD`. Use the UTC day of publication. List the changes under **Added**, **Changed**, **Fixed** and **Removed**. Give each breaking change an **Upgrade** step. Link each issue. Move the finished items from **Unreleased** into the new entry. The package test checks that the newest heading matches `package.json`. Use the same text for the GitHub release.

## Publish a release

Publish from an up-to-date `main` after both CI jobs pass. Use an npm account with write access to `simwren` and two-factor authentication. The package sets `publishConfig.access` to `public`. It sets `provenance` to `false` because provenance needs a CI publisher with an identity token.

### 1. Check the version

```sh
git switch main && git pull --ff-only
git status --short            # expect no output
npm whoami                    # the publishing account
npm view simwren versions --json   # E404 before the first release
node -p 'require("./package.json").version'
```

Choose the next version from the [policy](#version-policy). It must not exist on npm, because npm never accepts a version number twice. To change it, run `npm version VERSION --no-git-tag-version`. This updates `package.json` and `package-lock.json`. Add the changelog entry in the same pull request.

### 2. Review the package contents

```sh
npm ci
npm run check
npm pack --dry-run
```

The dry run lists every file. Expect only `LICENSE`, `README.md`, `CHANGELOG.md`, `package.json`, the listed `docs`, `docker/Dockerfile`, `deploy/health.json`, compiled `dist/src` and `dist/deploy` files and `templates/starter`. There must be no tests, examples, TypeScript sources outside the templates, `.env` files, traces or archives. Record the file count, the package size and the unpacked size.

### 3. Verify the tarball in a clean project

Run the release check once on each supported Node.js version.

```sh
npm run --silent test:release
npx -y node@24 test/release.ts
npx -y node@26 test/release.ts
```

The script packs the checkout and installs the tarball in a new project outside the checkout. It imports each public entry point and confirms that a deep import fails. It then runs `create`, `npm install`, `check`, `playtest`, `replay` and `inspect` in a new game. It prints one JSON result with the package name, version, Node.js and npm versions and archive size. It needs registry read access for the package dependencies. Add `--keep` to keep the temporary projects.

### 4. Publish

```sh
npm publish --otp CODE
```

Use a current one-time code from your authenticator for `CODE`. `prepublishOnly` runs `npm run check` and `prepack` builds again, so a broken build stops the publication. Then tag the published commit and create the GitHub release.

```sh
git tag -a vVERSION -m "simwren VERSION"
git push origin vVERSION
gh release create vVERSION --title "simwren VERSION" --notes-file NOTES.md
```

Put the changelog entry for that version in `NOTES.md`.

### 5. Verify the published version

The registry can take a few minutes to serve a new version.

```sh
npm view simwren@VERSION name version dist.tarball dist.integrity
npm dist-tag ls simwren
npm run --silent test:release -- --registry-version VERSION
npx -y node@24 test/release.ts --registry-version VERSION
npx -y node@26 test/release.ts --registry-version VERSION
```

With `--registry-version`, the script installs that exact version from npm. It creates the game with `npx simwren@VERSION create`, so the game has no link to the checkout. Record the results in the release issue.

## Roll back a release

You cannot replace a published version. Publish a fix instead.

1. Fix the defect on `main`. Publish the next patch version with the procedure above.
2. Deprecate the bad version, so that npm shows a warning on each install:

   ```sh
   npm deprecate simwren@VERSION "Defect DESCRIPTION. Use FIXED_VERSION." --otp CODE
   ```

3. If the bad version has the `latest` tag and no fix is ready, move the tag to the last good version: `npm dist-tag add simwren@GOOD_VERSION latest --otp CODE`.
4. Add the defect and the fixed version to the changelog.

Use `npm unpublish simwren@VERSION --otp CODE` only for a release that must not be available, such as one with a secret. npm permits this within 72 hours of publication if no other public package depends on the version. After 72 hours, npm also requires fewer than 300 downloads in the last week and a single owner. npm never accepts that version number again. If you unpublish every version, nobody can publish `simwren` again for 24 hours. Rotate any exposed secret first. An unpublication does not remove copies in caches and mirrors.

## Recover from a failed publication

Run `npm view simwren@VERSION version` first. Wait a few minutes before you trust an E404.

| Symptom | Cause | Recovery |
| --- | --- | --- |
| `prepublishOnly` or `prepack` fails | The build or a check fails | Nothing was published. Fix the cause on `main`, then start again at step 1. |
| E401, EOTP or E403 | Login, one-time code or permission | Nothing was published. Run `npm login` or use a new code, then run `npm publish` again. |
| E403 "cannot publish over" or E409 | The version exists | Do not retry. Use `npm view` to inspect the existing version. Choose the next version. |
| Network error during upload | The upload may be incomplete | Run `npm view`. If the version exists, go to step 5. If not, run `npm publish` again. |
| `npm view` shows the version, but step 5 fails | The package is defective | [Roll back](#roll-back-a-release) with a patch release. |
| The tag or GitHub release is absent | A step after `npm publish` failed | Tag the commit in `gitHead` from `npm view simwren@VERSION gitHead`. Then create the GitHub release. |
