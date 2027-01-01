# Contribute to Simwren

For a game of your own, follow the [game author guide](docs/agent-guide.md). For engine work, check the [roadmap](ROADMAP.md) for scope and the [architecture](ARCHITECTURE.md) for module boundaries.

## Set up a checkout

Use a [supported Node.js version](docs/release.md#supported-nodejs-versions) and npm. In an existing checkout, start at the repository root and skip the first two commands.

<!-- guide: privileged -->
```sh
git clone https://github.com/danjdewhurst/simwren.git
cd simwren
npm ci
npm run build
```

Run `npm run --silent playtest` for a Seed Dash bot match. Choose a [checkout example](docs/examples.md#checkout-only-examples) to exercise another part of the engine.

## Test and release

The [evidence archive](docs/archive/README.md) indexes past trials, benchmark results and screenshots. Keep new results separate from the current procedures. Attach review screenshots to the pull request. Commit an image only when a guide, report or the archive links to it in the same change.

- Between edits, use [the fast local check](docs/testing.md#fast-local-check) with the default tests or your own selection.
- Before a PR, [choose coverage for your change](docs/testing.md#choose-coverage-by-change) and run `npm run check`. See [local checks and CI jobs](docs/testing.md#current-checks) for coverage and [optional browser checks](docs/testing.md#optional-browser-checks) for visual changes.
- Before a release, check the [version policy](docs/release.md#version-policy) and [trace and save compatibility](docs/release.md#trace-and-save-compatibility). Run the [release check](docs/testing.md#release-check) in a clean environment.
- Release maintainers follow the [publication procedure](docs/release.md#publish-a-release) and [rollback procedure](docs/release.md#roll-back-a-release).

## Work from an issue

1. Choose an unassigned issue with no open blockers. Check for an active branch or pull request before you start. Coordinate ownership when two tasks touch the same files.
2. Use a separate branch or worktree for each concurrent task. Keep each pull request focused on one issue. Record new dependencies on GitHub if the order changes.
3. Start from the acceptance criteria. For a defect, reproduce the failure with a test before the fix. Keep unrelated cleanup out of the diff.

## Engineering standards

- Use strict TypeScript, ESM, explicit `.ts` paths and `import type` for types. Keep syntax compatible with Node's type stripping. Remove unused locals and imports, because the build refuses them. Narrow unknown inputs at runtime before use.
- Keep game state and commands JSON-compatible. Return fresh state and preserve prior frames. Keep clocks, I/O and unseeded randomness out of game rules.
- The server assigns slots and owns scores. Validate incoming commands before use. Keep game-specific rules in the example. Extract a shared helper when a second use demonstrates the need.
- Keep the engine independent of example code. Reuse engine operations in examples. Keep transport, file access and process control outside the simulation.
- Keep errors actionable. Identify the failed operation, relevant input or tick and a next step. Preserve the original cause when wrapping an error. Keep secrets and private player state out of diagnostics.
- Prefer built-in APIs when they meet the requirement. Explain new runtime dependencies, alternatives, licence and browser or server impact in the PR. Keep tools in dev dependencies. Commit the npm lockfile with package changes.
- Run `npm run format` to apply Biome formatting to TypeScript and JSON. Review the diff. Use `npm run lint` and `npm run format:check` for read-only checks.

## Public API principles

The SDK, CLI, wire messages and saved traces each have consumers. Treat their documented behaviour as a contract.

| Decision | Rule |
| --- | --- |
| What to expose | For a shared abstraction, [show two consumers](#shared-sdk-proposals). Expose only the small typed operation they both need. Keep helpers internal. Add an example that uses the public entry point. |
| Where logic lives | Put reusable behaviour in the SDK. A CLI command parses arguments, calls the SDK and translates its result into output and an exit code. SDK code must work without a terminal. |
| How to represent data | Name units and indexing conventions. Document defaults, bounds, nulls, ownership and error cases. Keep machine-readable field names stable. |
| How to handle failure | Give callers a structured result or typed error they can distinguish without parsing prose. With `--json`, keep stdout parseable on success and failure. Send human diagnostics to stderr. |
| How to evolve a contract | Prefer compatible additions. Document breaking changes and migration steps. Version saved formats, validate on read and test unsupported versions. Never silently reinterpret old data. |

Document checkout commands in the [local CLI reference](docs/sdk-cli.md#local-cli). Keep standalone commands and `defineProject` options in the [project reference](docs/sdk-projects.md#run-a-trusted-game-project), file requirements in the [development guide](docs/dev.md#project-files-and-trust) and compatibility rules in the [release guide](docs/release.md). Link to these sections from tutorials.

### Shared SDK proposals

Use this checklist in the issue before you extract a shared operation. Link the decision from the PR.

- [ ] Name two consumers. Link each call site, test or trial and describe the same task in each. For game helpers, show the need in two different games.
- [ ] Show what the existing API can do. Identify the smallest common operation and the rules, UI or storage that each caller should keep. If only one consumer needs the workaround, keep it local.
- [ ] Explain the effect on existing imports, defaults, errors, wire messages and saved data. Include migration steps for any break. List new runtime dependencies, alternatives and licences, or state that none change.

**Worked example — replay and resume.** [Emberstead](docs/trials/emberstead.md) replayed an 18-tick bot match through the CLI. [Switchback Race](docs/trials/race.md) used `replayTrace` to verify both live races after a JSON round trip. Both need to check recorded frames against game rules. The existing replay tools cover that task. Camp survival and race standings stay in their games.

[Rye & Hearth](docs/trials/bakery.md) had a different need. It had to advance one frame from a restored bakery save. Its [local `advance` helper](docs/trials/bakery.patch) supplies the restored state through `initial()` and calls [`simulate`](src/game.ts) with one frame. This retains input validation. Neither replay consumer needed that adapter. Keep it and the save format in the bakery until a second game demonstrates the same need. The public API, defaults, errors, save format and wire protocol stay unchanged. It requires no migration or new dependency.

## Definition of done

- [ ] Each issue criterion has evidence. The diff stays within scope.
- [ ] Tests cover the changed behaviour, a relevant failure path and any regression. Follow the [test strategy](docs/testing.md).
- [ ] `npm run check` passes. Review the diff for unrelated edits, generated files, secrets and private traces.
- [ ] Update affected documentation, examples and contract tests. Explain any dependency or compatibility changes.
- [ ] Use [Conventional Commits](docs/release.md#release-notes) for each commit. Rebase merges preserve individual subjects. Before 1.0, `fix:` and `feat:` trigger a patch. Mark each [breaking change](docs/release.md#version-policy) with `!` for a minor release and include upgrade steps in a `BREAKING CHANGE:` footer. Release Please maintains the changelog and version in a separate release PR.
- [ ] Link the issue in the PR. List checks, results, untested cases and remaining risks. All CI jobs must pass before merge.
