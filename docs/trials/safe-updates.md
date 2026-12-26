# Safe update trial

Use a dedicated Linux VM with approval, the [first publish fixture](first-publish.md) and the [update procedure](../deploy.md#update-a-private-game). Reserve all four loopback ports. Keep private receipts outside the project. Change the HTML between versions to get distinct bundle digests. Keep the same project ID and hostname. This trial used a synthetic Last Light game with private name resolution and test TLS.

## Rooms and rollback

- Join from two independent Chromium contexts, play a move and reconnect. Close the browsers. Expect one paused room. Both the default update and a two-second wait returned `active` with one paused room. Status showed the original release, routed with admission open.
- Stop the trial TLS proxy and allow the room to expire during a bounded wait. Expect a failed HTTPS check and a rollback. The helper reported `access` and restored the original release. Restart the proxy. Two fresh browsers opened the saved link, played a new match and reconnected.
- Start a second update during the first. It returned `busy`. The first operation kept the host lock.

## Interrupted updates

Pause the disposable helper after each step below. Use a test copy with an asynchronous wait at each point so it can still receive stdin events. End the CLI, the SSH client and the remote helper separately with SIGKILL. Release the pause after each interruption. Allow the gate to recover. Read status and compare the route, container ID, labelled bridges, pending journal and history before retrying.

| Pause after | Expected release | CLI | SSH | Helper |
| --- | --- | --- | --- | --- |
| Initial journal write | Previous | Previous | Previous | Previous |
| Candidate startup before saving its ID | Previous | Previous | Previous | Previous |
| Closing admission on the old release | Previous | Previous | Previous | Previous |
| Route change before HTTPS verification | Previous | Previous | Previous | Previous |
| Durable commit before cleanup | New | New | New | New |

Each case left one routed game, one game container, one private bridge and no pending journal. All three post-commit retries returned the same private link. The history count rose from zero to three, once per committed switch. These checks cover transition boundaries. They do not simulate a stalled Docker daemon inside an individual operation.

## Reboot

Reboot the VM with the new route installed before verification. Confirm the boot ID changes. Restart the temporary proxy and gate. The gate recovered the original release, one container and one bridge. It preserved all three history entries. The VM regenerated its hosts file at boot. Verification failed safely until the temporary private names were restored. Use persistent private DNS for a prepared host.

Restore unmodified helper binaries before the final publish and retry. Stop the trial services and remove the synthetic containers, bridges, test certificates, temporary DNS records and private receipts when finished. Do not prune shared Docker resources.
