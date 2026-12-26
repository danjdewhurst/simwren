# Simwren

Simwren is an open-source TypeScript game engine designed to make building, testing and sharing browser games with AI agents as easy as possible.

Our ambition is to take someone from an idea to a playable game they can share with friends in a single conversation.

## What makes Simwren special?

### 1. Agent-first

AI agents are first-class users of Simwren. They should be able to create, run, test, debug and deploy a game independently. Make every core capability accessible programmatically, with clear documentation, predictable outputs and actionable errors.

### 2. Just share a link

Games run in a web browser. Whether you're on a phone, tablet or desktop, joining a game should be as simple as opening a link. Players should never need to install an app. Native packaging and app stores are outside the project's scope.

### 3. Games that agents can playtest

An agent should be able to verify that a game works without asking a human to play it. Deterministic simulation, bots, reproducible matches and replay debugging are fundamental to the engine.

### 4. Multiplayer from the beginning

Building a multiplayer game should be almost as straightforward as building a single-player game. Simwren should handle networking, synchronisation, rooms and reconnection so authors can concentrate on gameplay.

### 5. Performance matters

Games should load quickly and run smoothly, including on modest hardware and mobile connections. Keep runtime overhead, bundle sizes, memory consumption and network traffic under control. Measure performance before making assumptions.

### 6. Open and independent

Authors own their games. They should be able to inspect, modify, export and self-host them without depending on a proprietary service, subscription or Simwren infrastructure.

### 7. Simplicity over feature count

A good engine makes the author's job easier. Every abstraction, dependency and public API must justify its existence. Prove features through real games before generalising them into the engine.

## How we make decisions

Before adding a feature, consider these questions.

- Does this make it easier for an agent to build a good game?
- Does this improve the experience for someone playing that game?
- Can we demonstrate the benefit with a real example?
- Is there a simpler way to achieve the same result?

We are happy to remove features, simplify APIs and reconsider earlier decisions when doing so improves the engine.

## Work on Simwren

- Use Node.js 24+ and npm. Run `npm ci` on a fresh checkout.
- Follow the [engineering standards and definition of done](CONTRIBUTING.md) and [test strategy](docs/testing.md).
- Keep each PR focused on one issue. Check its blockers and coordinate shared files before edits.
- Reuse the SDK from the CLI and examples. Keep public APIs small. Explain new runtime dependencies and compatibility changes.
- Read [the architecture guide](ARCHITECTURE.md) before changing module boundaries or the game contract.
- Start with `examples/seed-dash/game.ts` for gameplay changes. Keep the generic files in `src/` independent of the example.
- Keep state and inputs JSON-compatible. Return fresh state. Avoid clocks, I/O and unseeded randomness inside game rules.
- Validate all commands with the game predicate. The server owns slots and scores.
- Use explicit `.ts` import paths. Node executes the tests directly and TypeScript rewrites imports for the browser.
- Find tests and CI shards with `node test/ci-shard.ts --list replay`. Replace `replay` with a path fragment. After `npm run build`, use `node test/ci-shard.ts --match replay` to run that selection. For exact files plus lint and build, use `npm run check:fast -- test/replay.test.ts`.
- Run `npm run --silent playtest` for a JSON result. Run `npm run check` before handoff. Test every behaviour change and add a regression test for each fix. Update affected docs and examples.
- Treat the upstream projects in `docs/references.md` as external references. Do not vendor their checkouts.
