# Local test records

Each commit below identifies a report revision, not necessarily the binary under test. Use the [current test strategy](../testing.md) for new runs.

## Browser checks

Report history at 351bd49b and 0b79defc. See the [current procedure](../testing.md#tide-call-browser-check).

For #20, a temporary Playwright script exercised the compiled hosts on Linux. Chrome 156 and Firefox 162 passed the Tide Call flow at 1440×900 and 390×844 with emulated touch. The script checked one outbound choice per round, both reveals and the scores after every round. It checked the full room, rematch, replacement and disconnect states. The hand fit the viewport at 320×568, 568×320, 844×390, 768×1024, 820×820, 1024×768 and 1280×720. Chrome also passed the [original Seed Dash check](https://github.com/danjdewhurst/simwren/blob/351bd49bbc74861a826ccd4c3bf44ea6e0f0b820/docs/testing.md#browser-smoke-test). No page errors or console warnings appeared. WebKit lacked system libraries. Physical devices and assistive technology remain unverified.

The private example checks passed on Linux with Chromium 156, Firefox 162 and WebKit 27.2. The test uses separate contexts within each engine.

## Room recovery

Report history at 0b79defc and 013c38ed. See the [current procedure](../testing.md#private-room-checks).

The following checks used Linux and real sockets on one machine. The browser exercises used temporary Playwright scripts. No physical devices, separate production host or public route took part.

- A 105-minute Node 26 session completed 21 cycles of the room test. A separate Node 24 session completed 12 cycles with the resume confirmation handshake. The original player recovered the same locked card each time. All invitations and abandoned seats expired as expected. No rooms remained after shutdown.
- Firefox 162 at 1280×720 and Chromium 156 at 390×844 with emulated touch played Tide Call for an hour through a local HTTPS proxy. The test blocked heartbeat replies, took one browser offline for 49 seconds, reloaded each player and broke both sockets together. It verified all five reveals and both scores after six seat recoveries.
- A separate 40-minute game repeated those interruptions while the operator paused new rooms. A third client saw the pause notice. After the current room closed, the proxy switched to a second container from the same image. The players scored a turn there and another after the proxy returned to the original container.
- Two Seed Dash matches used the local capture option. The browser exercise saved seven references across reloads and a disconnect. CLI inspection of the 14,262-step replay matched all seven live states. The other match crossed the 14,400-step limit, discarded its own capture and accepted another scoring move.

## Scene appearance

Report history at 68bfddd. See the [current procedure](../testing.md#studio-scene-appearance).

For #112, [Before](../assets/appearance-before.png) and [After](../assets/appearance-after.png) show Sunrise Grove at the home camera, 1340 × 870, in headless Chrome 156 on Linux. The second view opens the Inspector section and selects east light, apricot dusk and fireflies.

A separate SwiftShader check used the same camera on a 900 × 720 canvas at pixel ratio 1. With east light, clear sky, shadows off and no particles, two runs had median frame times of 31.0 and 29.3 ms. Full shadows, dusk fog and 240 snowflakes took 49.2 and 57.5 ms. The order was off, on, on, off. Each run discarded five warmup frames and timed 20 draws from before the viewport update through a synchronous one-pixel WebGL readback. This includes the cost of the graphics sync and excludes the browser frame wait. These figures do not predict hardware GPU performance.

## Private container

Report history at 588a5581 and c8c70768. See the [current procedure](../testing.md#studio-private-container).

**Automated evidence for #107.** Chrome 156 on Linux used a 960×640 desktop and 390×844 emulated touch session. Two players joined by code while a separate match stayed active. The host refused new rooms after drain. The guest left the page, returned in the same tab and reloaded. Both clients retained their slots, won Two switches together and joined a fresh room after admission reopened. The repeat run interrupted the first map request, released a movement key in Room options, simulated a map replacement in the same tab, enabled snow and verified particle draws after both clients entered a fresh room. The [Before](../assets/export-rooms-before.png) and [After](../assets/export-rooms-after.png) images show the initial desktop view of the same export. The local host starts play immediately. The container requests admission first.

**Physical devices.** No physical phones, separate machines or external routes took part. See the [two-device procedure](../deploy.md#verify-a-game-on-two-devices) for hardware checks.

## Solo templates

Report history at b1251e9a. See the [current procedure](../testing.md#solo-game-templates).

[Before](../assets/templates-before.png) shows the existing responsive Last Light starter with one player. The After views show [Sunset Skip](../assets/templates-platformer-after.png), [Vault of Thorns](../assets/templates-rpg-after.png), [Orbit Patrol](../assets/templates-shooter-after.png) and [Frostwatch](../assets/templates-survival-after.png). Each uses the initial view from the CLI screenshot command in Chrome at 960 × 720. Last Light waits for a second player. The new games start solo.

## Retired CI runners

This is the record of two persistent self-hosted workers on a shared host. CI used them before all jobs moved to GitHub-hosted runners. See the [current runners](../testing.md#ci-runners).

The shared host took two to three times as long for the same shard. Their registration was removed on 1 January 2027. They had separate unprivileged accounts, private temporary directories and restricted filesystem views. Each had a 3 GiB memory limit and a three-CPU quota. The service blocked private networks, carrier-grade NAT, link-local metadata and non-loopback IPv6. Local test sockets shared host loopback. Jobs could reach the public internet and retain files under their own account, including runner state. Treat repository write access as trusted code execution. See [GitHub's self-hosted runner risks](https://docs.github.com/en/actions/reference/security/secure-use#hardening-for-self-hosted-runners).

To use persistent workers again, restore the route, the self-hosted checkout step, the full install on those workers and the matching tests together from the Git history. Obtain host approval before any runner stop. If trust is in doubt, remove the affected registration in repository settings, revoke exposed credentials and rebuild from clean files. Verify service restrictions and network filters before registration, then confirm every job on a fresh run.
