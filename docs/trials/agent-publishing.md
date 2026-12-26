# From a brief to a private game

Trial for [#437](https://github.com/danjdewhurst/simwren/issues/437). Use synthetic games and an approved disposable host. Follow the [agent guide](../agent-guide.md#publish-to-a-prepared-private-host). Keep names, receipts, keys, invitations and network traces private.

## Setup and first publication

The operator prepared an Ubuntu VM with Docker, Caddy, the private gate and SSH access restricted to the publishing client. The client pinned the SSH host key. Private DNS resolved the game name to the VM. The players used the private network and a trusted certificate. The trial used a packed SDK with the CLI and helper refreshed through #436. The CI job below installs from a new tarball.

A fresh agent received a brief for a two-player game with nine fireflies. Take one or two per turn. The last player to take a firefly wins. The agent received the prepared target details and permission to publish. In one session it built Glow Garden from the starter, checked the game, tested all 55 complete move sequences and ran a repeatable six-tick bot match. The second bot won. A local browser fixture tested touch controls at 320 × 568 and layout at 390 × 844 and 1024 × 768. The agent registered the target, ran doctor and saved a successful first receipt privately. The routed release matched the receipt. No human had to fix the game or deploy it.

![After — local Glow Garden fixture at 390 × 844](437-after-390.png)

## Repeatable CI trial

Run **Private publishing** on a fresh GitHub-hosted Ubuntu worker. The [setup script](../../test/publishing.sh) installs the SDK, sets two loopback names, creates disposable SSH keys and test TLS, then publishes a solo RPG and Last Light. The [browser scenario](../../test/publishing.ts) checks anonymous denial, a solo move, two seats and a reload. It interrupts a helper during a drain, checks that a concurrent removal is refused, verifies recovery, changes the proxy Host header to the solo hostname and checks rollback. It then updates the game with the original link and checks a fresh match and removal after restart.

The job restarts Docker and the gate. A full worker reboot would terminate the job. Use the [separate VM reboot procedure](safe-updates.md#reboot) to test a changed boot ID and interrupted switch. Never run the job on a shared host.
