# Work on Simwren

- Use Node.js 24+ and npm. Run `npm ci` on a fresh checkout.
- Follow the [engineering standards and definition of done](CONTRIBUTING.md) and [test strategy](docs/testing.md).
- Keep each PR focused on one issue. Check its blockers and coordinate shared files before edits.
- Reuse the SDK from the CLI and examples. Keep public APIs small. Explain new runtime dependencies and compatibility changes.
- Read [the architecture guide](ARCHITECTURE.md) before changing module boundaries or the game contract.
- Start with `examples/seed-dash/game.ts` for gameplay changes. Keep the generic files in `src/` independent of the example.
- Keep state and inputs JSON-compatible. Return fresh state. Avoid clocks, I/O and unseeded randomness inside game rules.
- Validate all commands with the game predicate. The server owns slots and scores.
- Use explicit `.ts` import paths. Node executes the tests directly and TypeScript rewrites imports for the browser.
- Run `npm run --silent playtest` for a JSON result. Run `npm run check` before handoff. Test every behaviour change and add a regression test for each fix. Update affected docs and examples.
- Treat the upstream projects in `docs/references.md` as external references. Do not vendor their checkouts.
