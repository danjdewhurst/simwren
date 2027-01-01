# One private server per match

> **Deprecated from 0.4.3.** Version 0.6.0 can remove `simwren/host`. See the [replacement](release.md#deprecated-modules).

The optional Node entry point `simwren/host` allocates one instance per match ID.
One trusted coordinator owns the ID namespace in memory. Keep the coordinator
and worker ports private. Authenticate players and route only the assigned
players to each worker. An ID is a lookup key and gives no access rights.

## Local load test

From the checkout with Node 24 or 26, run `npm ci` and
`npm run --silent demo:host`. No Docker daemon or public listener is required.
The [example](https://github.com/danjdewhurst/simwren/tree/main/examples/host)
forks Seed Dash workers. Each uses the [deployment](deploy.md) configuration,
host factory, origin policy and disposable multiplayer probe. The parent
checks the live listener's `/healthz` response before it returns a port.
The demo uses ephemeral loopback listeners. Run only on a trusted machine.

Three waves each request four matches. Three start and one must fail at
capacity. Two WebSocket players per match join by room creation and invite,
observe live ticks and leave. The final wave starts a drain during play and
requires more traffic before departure. The expected JSON is

<!-- guide: output -->
```json
{"capacity":3,"sizes":[3,0,3,0,3,0],"matches":9,"rejected":3}
```

The ceilings are three children, one room and two seats per child, eight TCP
connections per live listener and 64 MiB of V8 old space per child. The heap
flag does not bound RSS or CPU. Use the deployment container limits for
hard isolation. Startup has a 20 s deadline from the start of launch and the final HTTP check has
a 3 s deadline. An unused worker exits after 30 s. The first joined seat
cancels that timer and pauses new rooms. Invites and reconnects still work.
Room closure, including invite or reconnect expiry, ends the worker.
Parent disconnect also ends workers.

## Integrate an adapter

<!-- guide: sdk -->
```ts
import { createMatchHost, type MatchInstance } from "simwren/host";

export function coordinator(launch: (id: string) => MatchInstance<number>) {
  return createMatchHost({ capacity: 3, timeoutMs: 20_000, launch });
}
```

All options are required. Capacity is a positive safe integer. The timeout
is an integer from 1 through 2147483647 ms. Invalid limits throw RangeError.
Call `await host.allocate(id)` with a nonblank string of at most 128 UTF-16
code units. Invalid IDs reject with RangeError. Exact repeats share one
promise and endpoint until shutdown. There is no wait queue. `host.size`
counts starting, active and stopping instances.

Return a handle synchronously from `launch`. Throw only if no instance exists.
Resolve `ready` with the endpoint after health checks or reject on failure.
Implement idle expiry in the worker where seat and reconnect state are known.
Make `stop()` a nonthrowing termination request. Resolve `exited` only on
confirmed termination, even for failed startup or crash. Never reject it.
Observe `assignment.exited` to remove routes. Call `await assignment.release()`
only after play ends if the adapter needs explicit disposal. Repeat calls
are safe even after the ID has a new owner.

## Operations and rollback

- Inspect `AllocationError.code`. For `capacity`, back off or route new IDs
  to a separate pool within the machine budget. For `draining`, use the
  replacement pool. Keep all retries for an existing ID on its owner.
- For `launch` or `timeout`, check assets, probe results and process limits.
  The host requests termination on failed readiness or timeout. A retry
  during cleanup returns `stopping`. A late probe cannot revive the lease.
  If termination stalls, inspect and stop that worker. Capacity remains
  reserved until exit. A crash loses in-memory play. A retry starts fresh.
- To scale down or roll back, stop routing new IDs to this coordinator,
  call `await host.drain()` and wait for zero workers. Drain is permanent
  and has no forced deadline. Keep existing routes until their workers exit.
  Start a new coordinator with the desired capacity and last verified build.
  For containers follow the [deployment rollback procedure](deploy.md).
  After coordinator failure, reconcile or stop surviving workers before
  reusing IDs. Independent coordinators have no shared lock or durable log.

## Controlled local handoff

The checkout [controller](https://github.com/danjdewhurst/simwren/blob/main/examples/host/demo.ts) and [recovery worker](https://github.com/danjdewhurst/simwren/blob/main/test/recovery-host.ts) exercise [exclusive ownership](https://github.com/danjdewhurst/simwren/blob/main/examples/host/handoff.ts) for one full private match per worker. Keep this code local. The SDK already checkpoints before publication and rotates seat credentials. The controller owns routing and process lifetime. Neither the wire protocol nor recovery format changes. The trial uses Node SQLite with no extra dependency.

1. Use one trusted supervisor and one private directory on a local filesystem with SQLite locks. All candidates must use the same recovery file and its adjacent mode-0600 `.owner` database. The latter stores one generation in `owner_v1`. Never copy a live file or use separate replicas.
2. Wait for the first committed tick before an initial drain. Retry a lost drain response on A. A new paused room at tick zero cannot prove full admission. Ask A to drain. Keep the private ticket (generation, room ID and minimum tick). Stop new routes. Release A and wait for exit. Release stops ticks synchronously and returns the final ticket. If A dies first, use the drain ticket and the latest durable checkpoint.
3. Start B with the ticket. The exclusive transaction compares and advances the generation. The worker requires a paused match with the same room ID, a sufficient tick, compatible game revision, valid state and unexpired seats. Failure before commit leaves the generation intact. Missing or expired matches require explicit intervention. Never start an empty replacement.
4. Route only after readiness. Resume each player with their latest credential before the original deadline. Wait for both confirmations. Connection sequence numbers restart. The trial stores each seat's last rewarded action ID in state and rejects repeats across reconnects. Games must supply their own durable deduplication rule.
5. If readiness is lost, confirm candidate exit before `reconcile`. It accepts the pending or immediately succeeding generation only. Roll back with the compatible previous executable against the **current** files and latest credentials. Never restore an older database. The lock stays exclusive until shutdown or process death. This local trial provides no distributed lease or cross-machine routing.

In a [checkout](https://github.com/danjdewhurst/simwren/blob/main/CONTRIBUTING.md#set-up-a-checkout), run `node --test test/handoff.test.ts test/recovery.test.ts`. A local Node 26 run measured 314 ms from release request through the first resumed tick, including process startup. Two synthetic clients matched the uninterrupted scores of 2 and 1. The fault trials cover a live rival, forced exit during drain, lost replies, incompatible revision, stale checkpoint and generation, and rollback after one seat rotated. Duration varies with machine load.
