# Reference projects

The local research checkouts live in a sibling directory named `simwren-ref`. Neither checkout is a build dependency. Each is a shallow, sparse clone. Both retain their upstream licence files. Simwren contains no copied source or assets from either project.

## Net Forge

[MIT licence](https://github.com/netnetdev/net-forge/blob/243b7cd59852a70725d7393c2864e59e657a927c/LICENSE) · revision `243b7cd59852a70725d7393c2864e59e657a927c`

- [Headless checks](https://github.com/netnetdev/net-forge/blob/243b7cd59852a70725d7393c2864e59e657a927c/packages/kit-play/src/check.ts) show how an agent can assess progress from a structured result. Seed Dash reports a winner, scores, elapsed ticks and replay agreement.
- [Local room](https://github.com/netnetdev/net-forge/blob/243b7cd59852a70725d7393c2864e59e657a927c/packages/kit-play/src/host/room.ts) uses Colyseus. The [deployment guide](https://forge.netnet.capital/docs/guides/deploy-and-host) describes a separate hosted production service. Its server code is outside the public repository.

## Colyseus

[MIT licence](https://github.com/colyseus/colyseus/blob/f165c5ef59504f3cf2e6deed57ea61b3510d3cea/LICENSE) · revision `f165c5ef59504f3cf2e6deed57ea61b3510d3cea`

- [Room lifecycle](https://github.com/colyseus/colyseus/blob/f165c5ef59504f3cf2e6deed57ea61b3510d3cea/packages/core/src/Room.ts) separates player admission, simulation and cleanup. Its `onDrop`, `allowReconnection`, `onReconnect` and disposal hooks address the lifecycle that Simwren needs.
- [Room integration tests](https://github.com/colyseus/colyseus/blob/f165c5ef59504f3cf2e6deed57ea61b3510d3cea/bundles/colyseus/test/RoomIntegration.test.ts) provide a reference for future multi-room tests.

## Decision

Keep the existing `ws` transport for the first [private host](rooms.md). Both approaches can reserve a seat and stop a simulation. A Colyseus implementation would also need a client handshake, a mapping between its sessions and Simwren slots, a private projection per recipient and a bridge to the accepted input frames. The current adapter shares the same match, validator and replay recorder with single-room games. It adds no runtime dependency. The cost is that Simwren owns room cleanup, heartbeat detection, admission limits and token rotation.

This decision uses a source review of the linked revision and integration tests of the Simwren adapter. A second live adapter remains untested. Before a transport change, exercise the same [isolation, recovery, expiry and replay cases](../test/rooms.test.ts). Revisit this choice if rooms need distributed matchmaking or migration between processes.

For any future source reuse, check the licence of the specific files and retain the applicable copyright and permission notices.
