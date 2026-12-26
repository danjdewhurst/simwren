# Private access and two live routes

On 26 December 2026, both Tide Call players stayed connected through three changes to a neighbouring game. For [#428](https://github.com/danjdewhurst/simwren/issues/428), on Caddy 2.6.2 with default stream settings, keep the proxy stable and change the upstream mapping behind it. A forced reload disconnected **both** players even with identical configuration. On this setup, schedule reloads outside active matches. Other versions and delayed stream closure were not tested.

## Reproduce the experiment

Use an approved, disposable Linux VM and the [single-game runbook](private-deployment.md) for context. This trial used checkout `822471a6880711750cf5ebcba4dc84a85867953c`, Docker 29.1.3, Caddy 2.6.2 and two isolated Chromium 161.0.8219.4 contexts over an SSH loopback forward. All names below are examples. Reserve the ports and image name first.

1. Run `npm ci` and `npm run build`. Transfer only the files selected by [the image allowlist](../../docker/Dockerfile.dockerignore) and [Dockerfile](../../docker/Dockerfile) to the VM. Build with `docker build --target examples -f docker/Dockerfile -t trial428 .`. Start three containers with `docker run --rm -d --name "trial$PORT" -p "127.0.0.1:$PORT:8080" -e SIMWREN_GAME="$GAME" -e SIMWREN_ORIGIN="https://$NAME.games.test:18443" trial428`. Wait for healthy status.

   | NAME | GAME | PORT |
   | --- | --- | --- |
   | a | tide-call | 18101 |
   | b | seed-dash | 18102 |
   | b | tide-call | 18103 |

2. Run a dedicated dnsmasq with `--no-resolv --no-hosts --bind-interfaces --listen-address=127.0.0.1 --port=18253 --address=/games.test/127.0.0.1` and an empty configuration. Check A, B and an unused label with `dig +short @127.0.0.1 -p 18253 a.games.test`, changing the name each time. All three returned loopback. Forward local 18443 to VM loopback 18443 over SSH. Map `*.games.test` in Chromium to the lookup result. This exercised private wildcard resolution separately from browser routing.
3. Generate a separate one-day self-signed certificate with each exact DNS name in its subject alternative name. Pin the two public keys in the disposable browser only. In a private working directory, start a separate Caddy instance with the following configuration. Duplicate the site block for B, replacing the hostname and both filenames. Keep the admin listener local and access logging off.

<!-- guide: fragment -->
```text
{
    admin 127.0.0.1:18201
    auto_https disable_redirects
}
https://a.games.test:18443 {
    bind 127.0.0.1
    tls /trial/a.crt /trial/a.key
    header Cache-Control no-store
    reverse_proxy 127.0.0.1:18200
}
```

### Temporary access service

The prototype was a disposable Node HTTP server on VM loopback port 18200. Use the [archived fixture and probe](two-games-fixture.md) on a dedicated test host only. There is no installed publishing helper yet.

- Match the exact Host including port. A maps to 18101. Read B's port from a file on each request. Missing or zero means 404. Keep established streams on their original upstream.
- Generate 32 random bytes per game as hex in separate private files. Share an HTTPS link to `/enter` with the value in the fragment. Only this bootstrap page and exchange are public on an active route. Clear the fragment with `history.replaceState`, POST the value in the body to the same path and replace the page with `/` on success.
- Require the matching Origin and a nonempty active value for the exchange. Issue an independent random 32-byte session ID in a `__Host-` cookie with `Secure; HttpOnly; SameSite=Strict; Path=/`. Associate the ID with the game in memory. Require that association and the active grant for every game request and upgrade. Return 403 on denial. Strip cookies before forwarding. Preserve Host and Origin and tunnel only the game's `/play` upgrade.
- Track open tunnels by game. Check for grant removal every 100 ms and destroy the affected tunnels. Retire the session table before reissuing access. This trial revoked a whole game once. It did not test individual revocation, rotation, restart persistence or production admission limits.
- Keep tokens, cookies, invitations and frame contents out of output. Use isolated test data. Compare logs locally against the grants without printing matching lines.

## Procedure and observations

1. Before exchange, try the page, an asset and a WebSocket from a clean context. Expect denial. Both `/` and `/bot.js` returned 403 and the socket failed to open.
2. Open A's private link in two clean contexts. Create a room in one, enter its invitation code in the other and join. Reload the guest. The host reported slot 1 disconnected and resumed at tick 5 with both players back in play.
3. After the guest reload, count opens and closes on each game socket. Send `{"type":"ping"}` every 250 ms on each open socket. Record the maximum interval between pong messages with `performance.now()`, retaining the previous timestamp across reconnects. Allow at least 1.2 seconds after each change. Expect no closes and continued replies.
4. Replace B's mapping by writing a sibling file and renaming it over the route file. Set 18102, then 18103, then 0. Open B in a fresh context after each change. The first two pages showed the room controls with titles **Seed Dash · Simwren** and **Tide Call** respectively. Removal returned 404. Both A clients retained one open and zero closes throughout. Maximum gaps stayed at their baseline values of 286.6 and 302.5 ms. These are short transport samples, not frame latency guarantees.
5. As a control, run `caddy reload --force --config Caddyfile --address 127.0.0.1:18201`. Each client recorded one close and a second open. Maximum gaps rose to 680.7 and 656.8 ms. Both seats resumed at tick 67.
6. Remove A's grant while both players are connected. Both sockets closed and retries failed. Reposting the old grant returned 403. The previously admitted browser now received 403 for the page and asset and could not open a new socket.

The guest needed both the access link and a separate room invitation code. The normal lobby invite alone cannot admit a fresh browser. Following links from external chat with a strict cookie was not tested. B had no active players during replacement or removal. Removing its mapping blocks new requests only. Drain or revoke before removing a busy game.

Both TLS names were configured before play. Adding a new certificate during a match, public DNS, physical devices and live migration were outside this trial. Preconfigure names or prove a separate certificate provisioning path before promising uninterrupted onboarding of arbitrary domains.

## Cleanup

Close the contexts. Stop the dedicated proxy with `caddy stop --address 127.0.0.1:18201` and stop only the trial DNS process by its recorded PID. Stop the access service and all three disposable containers. Remove the trial image, private working directory, grants, keys and certificates. Close the SSH forward and retire temporary SSH access. The trial left no listeners on the seven service ports (18101–18103, 18200, 18201, 18253 and 18443) and no running containers on the dedicated VM. The shared Docker build cache was left intact.
