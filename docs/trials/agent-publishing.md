# From a brief to a private game

Trial for [#437](https://github.com/danjdewhurst/simwren/issues/437). Use synthetic games and an approved disposable host. Follow the [agent guide](../agent-guide.md#publish-to-a-prepared-private-host). Keep names, receipts, keys, invitations and network traces private.

## Setup and first publication

The operator prepared an Ubuntu VM with Docker, Caddy, the private gate and SSH access restricted to the publishing client. The client pinned the SSH host key. Private DNS resolved the game name to the VM. The players used the private network and a trusted certificate. The trial used a packed SDK with the CLI and helper refreshed through #436. The CI job below installs from a new tarball.

A fresh agent received a brief for a two-player game with nine fireflies. Take one or two per turn. The last player to take a firefly wins. The agent received the prepared target details and permission to publish. In one session it built Glow Garden from the starter, checked the game, tested all 55 complete move sequences and ran a repeatable six-tick bot match. The second bot won. A local browser fixture tested touch controls at 320 × 568 and layout at 390 × 844 and 1024 × 768. The agent registered the target, ran doctor and saved a successful first receipt privately. The routed release matched the receipt. No human had to fix the game or deploy it.

![After — local Glow Garden fixture at 390 × 844](437-after-390.png)

## Physical devices

The first desktop session timed out before the phone joined. After cleanup, the operator installed a fresh SDK tarball from the PR on the client and VM. Publishing the same game produced the same release digest and a new private grant.

The operator provided temporary entry pages restricted to the two devices. The Mac opened the published link and created a room. A loopback service relayed the invitation privately. The iPhone page used the grant to enter the same origin and filled in the invitation. The player tapped **Join room** in Safari. Status changed from one waiting room to one playing room. This setup kept the grant and invitation out of chat. It did not test copying the invitation by hand.

Chrome 159.0.8154.113 on the Mac took one firefly per turn. Reloading restored Player 1 with eight left. The desktop observed **Match paused** and then saw play resume. The count went from 9 to 8, 7, 6, 4, 3, 2, 1 and 0. The iPhone running iOS 27.2.1 took the last firefly and won. The phone player confirmed completion. The desktop result and continued play provide the evidence for the phone reconnect. We did not record the phone screen.

The desktop could not open **Room options** after the result. The host showed one paused room after disconnect. Wait for status to report zero rooms before updating.

## Update and cleanup

1. After the room expired, change the HTML and update with the current receipt. The release changed and the link stayed identical.
2. Change the HTML again and stop the trial TLS proxy for the next update. Verification returned `access` with exit 1. The previous digest stayed routed with admission open.
3. Restart the proxy. Open the saved link in two fresh Chromium contexts. The second seat reconnected after a reload. Both clients agreed that Player 1 won this new match. **End for everyone** returned the host to zero rooms.
4. Unpublish with the successful update receipt. Status returned `missing`. The old entry returned HTTP 404. No game route, container or private bridge remained.
5. Stop the private relay, gate and proxy. Remove the three trial images, test files, certificate copies, receipts and temporary SSH access. The trial left the pre-existing Docker image in place.

## Repeatable CI trial

Run **Private publishing** on a fresh GitHub-hosted Ubuntu worker. The [setup script](../../test/publishing.sh) installs the SDK, sets two loopback names, creates disposable SSH keys and test TLS, then publishes a solo RPG and Last Light. The [browser scenario](../../test/publishing.ts) checks anonymous denial, a solo move, two seats and a reload. It interrupts a helper during a drain, checks that a concurrent removal is refused, verifies recovery, changes the proxy Host header to the solo hostname and checks rollback. It then updates the game with the original link and checks a fresh match and removal after restart.

The job restarts Docker and the gate. A full worker reboot would terminate the job. Use the [separate VM reboot procedure](safe-updates.md#reboot) to test a changed boot ID and interrupted switch. Never run the job on a shared host.
