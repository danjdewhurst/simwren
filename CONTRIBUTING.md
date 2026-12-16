# Contribute to Simwren

Start with the [roadmap](ROADMAP.md) for scope and the [architecture](ARCHITECTURE.md) for module boundaries. Use Node.js 24 or 26 and npm. Run `npm ci` in a fresh checkout.

## Work from an issue

1. Choose an unassigned issue with no open blockers. Check for an active branch or pull request before you start. Coordinate ownership when two tasks touch the same files.
2. Use a separate branch or worktree for each concurrent task. Keep each pull request focused on one issue. Record new dependencies on GitHub if the order changes.
3. Start from the acceptance criteria. For a defect, reproduce the failure with a test before the fix. Keep unrelated cleanup out of the diff.

## Engineering standards

- Use strict TypeScript, ESM, explicit `.ts` paths and `import type` for types. Keep syntax compatible with Node's type stripping. Narrow unknown inputs at runtime before use.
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
| What to expose | Start with a caller and a small typed operation. Keep helpers internal. Add an example that uses the public entry point. |
| Where logic lives | Put reusable behaviour in the SDK. A CLI command parses arguments, calls the SDK and translates its result into output and an exit code. SDK code must work without a terminal. |
| How to represent data | Name units and indexing conventions. Document defaults, bounds, nulls, ownership and error cases. Keep machine-readable field names stable. |
| How to handle failure | Give callers a structured result or typed error they can distinguish without parsing prose. With `--json`, keep stdout parseable on success and failure. Send human diagnostics to stderr. |
| How to evolve a contract | Prefer compatible additions. Document breaking changes and migration steps. Version saved formats, validate on read and test unsupported versions. Never silently reinterpret old data. |

The [roadmap](ROADMAP.md#cli-first) describes the planned CLI. The current entry points are the [npm scripts](docs/reference.md#agent-workflow).

## Definition of done

- [ ] Each issue criterion has evidence. The diff stays within scope.
- [ ] Tests cover the changed behaviour, a relevant failure path and any regression. Follow the [test strategy](docs/testing.md).
- [ ] `npm run check` passes. Review the diff for unrelated edits, generated files, secrets and private traces.
- [ ] Update affected documentation, examples and contract tests. Explain any dependency or compatibility changes.
- [ ] Add a line under **Unreleased** in [CHANGELOG.md](CHANGELOG.md) for each user-visible change. Link the issue. Mark a breaking change and give its upgrade step. The [release guide](docs/release.md#version-policy) defines a breaking change.
- [ ] Link the issue in the PR. List checks, results, untested cases and remaining risks. Both CI jobs must pass before merge.
