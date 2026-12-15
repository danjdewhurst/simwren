# Reference projects

The local research checkouts live in a sibling directory named `simwren-ref`. Neither checkout is a build dependency. Each is a shallow, sparse clone. Both retain their upstream licence files. Simwren contains no copied source or assets from either project.

## Net Forge

[MIT licence](https://github.com/netnetdev/net-forge/blob/243b7cd59852a70725d7393c2864e59e657a927c/LICENSE) · revision `243b7cd59852a70725d7393c2864e59e657a927c`

- [Headless checks](https://github.com/netnetdev/net-forge/blob/243b7cd59852a70725d7393c2864e59e657a927c/packages/kit-play/src/check.ts) show how an agent can assess progress from a structured result. Seed Dash reports a winner, scores, elapsed ticks and replay agreement.
- [Local room](https://github.com/netnetdev/net-forge/blob/243b7cd59852a70725d7393c2864e59e657a927c/packages/kit-play/src/host/room.ts) uses Colyseus. The [deployment guide](https://forge.netnet.capital/docs/guides/deploy-and-host) describes a separate hosted production service. Its server code is outside the public repository.

## Colyseus

[MIT licence](https://github.com/colyseus/colyseus/blob/f165c5ef59504f3cf2e6deed57ea61b3510d3cea/LICENSE) · revision `f165c5ef59504f3cf2e6deed57ea61b3510d3cea`

- [Room lifecycle](https://github.com/colyseus/colyseus/blob/f165c5ef59504f3cf2e6deed57ea61b3510d3cea/packages/core/src/Room.ts) separates player admission, simulation and cleanup. Simwren resets one room when the roster changes.
- [Room integration tests](https://github.com/colyseus/colyseus/blob/f165c5ef59504f3cf2e6deed57ea61b3510d3cea/bundles/colyseus/test/RoomIntegration.test.ts) provide a reference for future multi-room tests.

## Decision

Use the small WebSocket adapter to test the agent workflow. Evaluate Colyseus before adding matchmaking or reconnection. Keep game rules independent of the transport so a second adapter can run the same replay tests.

For any future source reuse, check the licence of the specific files and retain the applicable copyright and permission notices.
