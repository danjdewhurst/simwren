# First private publication

On 26 December 2026, [#434](https://github.com/danjdewhurst/simwren/issues/434) used a dedicated approved Ubuntu VM and synthetic data. The trial used Node 26.15.1, Docker, a private Caddy listener restricted to the client and server, and a disposable certificate. It used temporary hostname mappings on both machines. The SSH test wrapper selected the pinned alias and added the helper directory to PATH.

1. Build and pack the SDK. Install the tarball in a fresh directory, create the Last Light starter and run npm install there. Register the private target and run doctor. Both returned success. Follow the [publishing guide](../deploy.md#publish-a-new-private-game) with private output storage.
2. Leave the gate offline to force a verification failure. Publish returned an access error with no URL. Docker showed no remaining container or game bridge. The route directory was empty. Build images remained available for reuse.
3. Start the gate and repeat. The result contained exactly ok, url, release and ready. Both flags were true. Status matched the release with a registered route and zero rooms. A repeat publish returned exists without replacing the game.
4. Open the link in two fresh Chromium contexts. Create a room in one, join by invite in the other, make a move and reload the guest. Status showed one waiting room, one playing room after joining and one playing room after reconnecting. Closing both browsers left one paused room. No status response included the link or grant.
5. Pass the grant privately on stdin to the standalone route check from #433. It verified the same digest and all 14 assets. Stop the trial services and remove the test game, bridge, trial images, hostname mappings, certificates and receipt. Keep unrelated services and images untouched.

Automated fixtures also cover malformed targets, rejected saves, compilation and startup failures, a mismatched receipt and rollback of a failed first publication beside another route. This trial does not cover updating a live game.
