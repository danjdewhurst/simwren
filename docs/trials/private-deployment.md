# Private Tide Call deployment

Trial for [#215](https://github.com/danjdewhurst/simwren/issues/215), 25 December 2026. Use a disposable, authorised VM. The example addresses below are placeholders. Keep the real addresses, invitation, keys and container records private.

## Environment

- Separate Ubuntu 24.04.5 LTS VM, 2 vCPUs, 2 GiB RAM, 20 GiB disk. Node 24.24.0, Docker 29.1.3, Caddy 2.6.2 and Tailscale 1.106.6.
- Source `677095caeb6d857e798d38f1154f5cfca2c8ae0a` plus the Docker allowlist entry for `dist/examples/tide-call/bot.js`. The unmodified image failed its startup check because the host reads this asset at startup.
- Verified image `sha256:9e5cb64fff9f7b28ba499f403d8bf0359b7ec6bf414f6c6d627ae18cce97ace3`. Use your own build's full local ID.
- Mac running macOS 26.7.3. The automated desktop session used Chrome 159.0.8154.113. The manual session did not log browser versions.
- iPhone running Safari on iOS 27.2.1, as confirmed by the player.

## Reproduce

Run the [checkout deployment](../deploy.md#start-from-a-clean-checkout) on the VM with a private HTTPS origin. The VM and both devices must resolve the same DNS name. Set HOST to the VM's full tailnet DNS name. Use a fresh private directory for the records.

<!-- guide: privileged -->
```sh
umask 077
RUN=$(mktemp -d)
ORIGIN="https://$HOST"
npm ci
npm run --silent simwren -- deploy --game tide-call --max-rooms 4 \
  --origin "$ORIGIN" --port 18080 --json > "$RUN/live.json"
IMAGE=$(node -p "require('$RUN/live.json').image")
CURRENT=$(node -p "require('$RUN/live.json').container")
```

Use a dedicated, initially stopped Caddy service. Save its original configuration with `sudo cp -p /etc/caddy/Caddyfile "$RUN/Caddyfile.orig"` before installing the trial configuration at `/etc/caddy/Caddyfile`. Obtain a trusted certificate for the private hostname with `tailscale cert`. Restrict key access to the operator and Caddy. This trial used a manual certificate for a temporary route. Replace all placeholders before validating and starting Caddy.

<!-- guide: fragment -->
```text
{
    auto_https disable_redirects
}
https://game.example.org {
    bind 100.64.0.1
    tls /etc/caddy/trial/site.crt /etc/caddy/trial/site.key
    @blocked not remote_ip 100.64.0.1 100.64.0.2 100.64.0.3
    respond @blocked 403
    header Cache-Control "no-store"
    reverse_proxy 127.0.0.1:18080
}
```

The three addresses are the VM, desktop and phone. The proxy preserves Host and Origin and upgrades /play. Keep the Docker port on loopback. The VM and desktop both received a successful /healthz response. The desktop fetched /bot.js over HTTPS.

## Failed update and restore

Reserve the unused tag `simwren:trial-base` for this trial. On an isolated test host, open a disposable two-player room through the proxy. Use a build from before the allowlist fix as the failed candidate. To reproduce the missing asset from a working build, run the following from an empty build directory, then return to the checkout.

<!-- guide: privileged -->
```sh
docker tag "$IMAGE" simwren:trial-base
BAD=$(docker build --network=none -q -f - . <<'DOCKER'
FROM simwren:trial-base
RUN rm /app/dist/examples/tide-call/bot.js
DOCKER
)
```

<!-- guide: privileged -->
```sh
npm run --silent simwren -- deploy --game tide-call --max-rooms 4 \
  --origin "$ORIGIN" --image "$BAD" --port 0 --json
```

Expect exit 1 and code `health`. Both desktop WebSocket clients still received pong frames from the original release. End the disposable match, drain the host and confirm zero rooms before stopping it. Abort if the host is busy.

<!-- guide: privileged -->
```sh
npm run --silent simwren -- host "$CURRENT" --action drain --json
```

Only after confirming `draining: true` and `total: 0`, restore the known image on the original port.

<!-- guide: privileged -->
```sh
docker stop "$CURRENT" && docker rm "$CURRENT"
npm run --silent simwren -- deploy --game tide-call --max-rooms 4 \
  --origin "$ORIGIN" --port 18080 --image "$IMAGE" --json > "$RUN/restored.json"
CURRENT=$(node -p "require('$RUN/restored.json').container")
```

The restored host rejected the ended room's old seat token with close code 4003. Two fresh clients reached playing through the same HTTPS origin. This exercised a failed candidate followed by a controlled restart. Rooms live in memory. The test ended the room before shutdown and did not migrate a live match.

## Physical devices

The operator created a normal room on the Mac and joined from the phone. The host recorded both seats playing, then a disconnect and a resume for slot 1 at tick 454. Both seats were connected again at that same tick. The player confirmed that the hand and score were intact after reconnecting in Safari and that they completed a round. The host logs show seat recovery and tick continuity. They do not contain the private hand or score.

The separate guided room had only one participant and was cancelled. Its report covers the HTTPS route only.

For a repeat with an automated report, follow the [guided check](../deploy.md#verify-a-game-on-two-devices). Use the same private code on both devices. Reload the original tabs one at a time. Confirm both players score and recover their own seats. The verifier closes its room after both players pass.

<!-- guide: privileged -->
```sh
npm run --silent simwren -- verify "$CURRENT" --json \
  --invite-file "$RUN/invite.html" --timeout 1200
```

## Clean up

Keep only redacted evidence. In the same shell, end the test matches and drain the restored container.

<!-- guide: privileged -->
```sh
npm run --silent simwren -- host "$CURRENT" --action drain --json
```

Continue only when the response shows `draining: true` and `total: 0`. If rooms remain, wait for them to close and check again. Run these commands only on the dedicated trial VM. Stop on any error.

<!-- guide: privileged -->
```sh
(
  set -eu
  sudo systemctl stop caddy
  sudo cp -p "${RUN:?}/Caddyfile.orig" /etc/caddy/Caddyfile
  sudo rm /etc/caddy/trial/site.crt /etc/caddy/trial/site.key
  sudo rmdir /etc/caddy/trial
  docker stop "$CURRENT"
  docker rm "$CURRENT"
  docker image rm "$BAD" simwren:trial-base
  sudo rm "$RUN/Caddyfile.orig"
  rm -f "$RUN/invite.html" "$RUN/live.json" "$RUN/restored.json"
  rmdir "$RUN"
  ss -lnt '( sport = :443 or sport = :18080 )'
)
```

Expect no listening sockets. Remove the empty build directory if you created it for this trial. These commands leave Docker’s build cache and Tailscale’s internal state alone. Removing the last tag can also remove the verified image. If `docker image inspect "$IMAGE"` still finds it, remove it with `docker image rm "$IMAGE"` only if it belongs exclusively to the trial.

The manual room advanced to tick 537 after recovery and closed. The host reported zero rooms before teardown. The trial container, image, invitation, Caddy route and exported TLS files were removed. Neither port 443 nor 18080 had a listener afterwards. The dedicated VM remains available for future trials.
