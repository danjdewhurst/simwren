# Self-host a private game

For per-match allocation and a local multi-process load test, see the [host SDK](host.md).

Use `deploy` to start a new local Docker container. The checkout builds one image for Seed Dash and Tide Call. The installed SDK can build a separate image for a [standalone game](#deploy-a-standalone-game). Each container runs one game with independent [private rooms](rooms.md). A new release gets a new container. You control which one receives traffic.

This alpha assumes trusted game code, a trusted operator and a private route to the game. An invite protects one match. Anyone who can reach the game can create another room. Put access control in front of the host if other people can reach it. To use a host without Docker, see [run without Docker](#run-without-docker). Keep the Docker socket private. Trust every container on the default Docker bridge. Peers there can contact the game directly and bypass proxy access controls. Use a dedicated host or an isolated network if you cannot trust those peers.

This guide has two halves:

- **Publish to a remote private host over SSH.** Start at [check a publishing target](#check-a-publishing-target). The sections up to [check a private release](#check-a-private-release) cover host setup, publishing, updates, rollback, removal and the host helper.
- **Run on this machine or a plain host.** Use local Docker from [a clean checkout](#start-from-a-clean-checkout) or for [a standalone game](#deploy-a-standalone-game), or [run without Docker](#run-without-docker). You supply the proxy and control the traffic yourself.

## Check a publishing target

Run from the trusted game directory. Use the installed command below. In a checkout, `npm run --silent simwren -- target` has the same actions, but the checkout has no `publish` command. `target add` and `target doctor` do not change the server or deploy a game. To install the helper, gate and proxy on a dedicated host, use [`target setup`](#set-up-a-publishing-target). To put a game online, use [`publish`](#publish-a-new-private-game).

<!-- guide: privileged -->
```sh
simwren target add --name friends --ssh game-host --address 192.0.2.7 --hostname race.games.test --json
simwren target doctor --name friends --json
```

Replace the examples with your own values. Use a trusted OpenSSH alias with a verified host key already in known_hosts and non-interactive authentication. Keep keys in your SSH setup. The CLI uses strict host checking, disables agent forwarding and does not accept new keys. Both commands require the server address reported by OpenSSH in SSH_CONNECTION to match the game IPv4 address. A separate ingress address or address translation is outside this first version. Registration checks the login and address before saving anything. Choose a name of up to 40 lowercase letters, digits or hyphens starting with a letter.

The first registration requires an explicit lowercase DNS hostname. Keep `simwren.publish.json` with the project across edits. It holds that hostname and a generated project ID. Treat these values as private if they identify a private deployment. Keep `.simwren/targets/` local. Each named record contains only the SSH alias and expected IPv4 address. Repeat registration with the same settings to reuse them. You can omit the saved hostname. A conflicting hostname, alias or address fails without replacement.

Doctor runs read-only checks for Linux, Docker engine access, Caddy and the publishing helper. The SSH account needs a POSIX shell and `simwren-host version` must print `simwren-host 1`. Install the matching [host helper](#stage-a-standalone-candidate) on the prepared host. The operator must provide a dedicated host with local Docker access, private DNS, trusted individual TLS certificates and a revocable gate protecting pages, assets and WebSockets. Use a stable proxy with prepared names. The client resolver must return only the registered IPv4 address for this hostname. Doctor does not verify live TLS, admission rules or a deployed release.

Both actions accept `--help`. With `--json`, read one result from stdout. Success returns exit 0 with `ok`, `target`, `projectId` and `hostname`. Doctor also returns `protocol`. Usage errors return 2. Other failures return 1. A registration or doctor SSH operation that exceeds 15 seconds returns `timeout`. Follow `nextStep` for the reported `code` and `reason`.

## Set up a publishing target

Run `target add` first. Use one dedicated Linux account and one private game hostname for this setup. The operator still supplies the server, private DNS, a trusted TLS certificate and private network restrictions. For multiple sites or an existing proxy, use the [manual configuration](#serve-private-links). Setup never edits the system Caddy configuration or runs sudo.

- Install Node.js 24 or 26, npm, local Docker, Caddy, iproute2 (`ss`), util-linux and standard GNU tools. Allow the account to use Docker and fetch npm dependencies. Put `$HOME/.local/bin` on the non-interactive SSH PATH. Use absolute executable paths without spaces. The user service manager also needs Docker on PATH.
- Enable lingering for the systemd user manager. Reserve TCP port 443 and loopback ports 19100–19104. Setup refuses other listeners on 443 or 19100. Provide a Caddy executable that the account can use to bind the private address on port 443. Restrict ingress before setup. Use the same private IPv4 address for SSH and HTTPS. Both client and server must resolve the game name to that address.
- Put the readable certificate chain and private key in `~/.config/simwren/tls/HOST.crt` and `~/.config/simwren/tls/HOST.key` on the host. Replace HOST with the registered name. Keep the key private. The operator owns renewal and must restart the user proxy after renewal.
- Use a trusted SDK tarball from `npm pack` matching the client version. Set ARCHIVE to its absolute local path. The limit is 64 MiB.

Preview the plan from the game directory. This checks the registered address, Linux, Docker, Caddy, client DNS, certificate paths, user manager and port availability without installing anything. Setup checks the archive contents and file conflicts during apply.

<!-- guide: privileged -->
```sh
simwren target setup --name friends --archive "$ARCHIVE" --json
```

Review the alias, address, hostname, archive digest and proposed changes. Obtain operator approval before applying. Set APPROVAL to the returned `approval` value for this plan. A different archive or target requires a new review.

<!-- guide: privileged -->
```sh
simwren target setup --name friends --archive "$ARCHIVE" --approve "$APPROVAL" --json
```

Setup transfers the archive over SSH. It installs into `~/.local/share/simwren-publisher` with npm lifecycle scripts disabled, links the helper, and enables `simwren-gate.service` and `simwren-proxy.service` under `~/.config/systemd/user`. Caddy uses private configuration and data directories under the installation. Setup checks HTTPS and service status before enabling the units at boot. It runs doctor before reporting `applied: true`. Then [publish a new game](#publish-a-new-private-game).

After an interruption, check `systemctl --user status simwren-gate simwren-proxy` on the server. Retry the same approved command. It reuses the installed archive and restores missing links or units. It does not upgrade installations or replace conflicting files. Inspect any conflict with the operator. Never remove the installation while either unit is running. To change versions, schedule downtime, end all rooms, unpublish and stop both units before replacing the installation. An unsuccessful start stops the services started by that attempt. Files created before an error can remain. A successful preview or apply exits 0. Invalid syntax exits 2. Other errors exit 1 with a code and next step.

## Publish a new private game

Start in an installed standalone project. Register a [prepared target](#check-a-publishing-target) and have the operator start the [private gate](#serve-private-links). Both client and host must resolve the registered hostname to the private server. The host must trust its TLS certificate. Use matching SDK, helper, image and gate versions. Get approval for server changes first.

<!-- guide: privileged -->
```sh
simwren publish --target friends --json
simwren status --target friends --json
```

A successful publish returns one JSON object with `ok`, `url`, `release` and `ready`. **The URL contains a private grant.** Keep the result out of logs, screenshots, shared terminals and public chat. Save the full link privately and give it only to intended players. Each browser opens it before using a room invitation. If it leaks, have the operator revoke the route or rotate the grant.

Publish checks the target, compiles the game and sends the staged bundle over SSH. For player progress, use [managed local saves](#publish-with-player-saves). It refuses an existing project or hostname. It starts a candidate, activates its private route and [checks the release](#check-a-private-release) before returning the link. A failed check removes the first route, container, bridge and admission state. Shared build images can remain. If SSH disconnects, use status before retrying. An active game may exist even if no receipt arrived. The host stores only the grant digest. If the link is lost, ask the operator to issue a fresh grant.

Status reports the release digest, route registration, draining flag and waiting, playing, paused and total room counts. It omits the private link and does not repeat the HTTPS check. Omit `--target` with exactly one registered target. Both commands support `--help` and return 0 on success, 2 for usage errors and 1 for operational failures. Read `code`, `reason` and `nextStep` before retrying. See the [first publish trial](https://github.com/danjdewhurst/simwren/blob/main/docs/trials/first-publish.md).

## Publish a Studio game

Choose **Export game** in Studio. Keep the original `game.tar` intact. The game starts at the starred level and includes reachable levels and their assets. Check the export locally before sharing it. Use only trusted exports.

Run from a directory with a [registered target](#check-a-publishing-target). Keep this directory for future updates. A Studio game needs no standalone project source. Prepare the same private gate, DNS and HTTPS as for a [new private game](#publish-a-new-private-game). Use a private location for the receipts and choose new filenames each time.

<!-- guide: privileged -->
```sh
umask 077
simwren publish --target friends --studio game.tar --json > "$HOME/first.json"
```

Check that the result has `ok` and `ready`. Give each player the private URL. One player creates a room and shares its invite code with the other. After both players leave and the room closes, export the edited game again. Use the new archive and the current receipt together.

<!-- guide: privileged -->
```sh
simwren publish --target friends --studio edited.tar --update "$HOME/first.json" --json > "$HOME/second.json"
```

A successful update keeps the link. Save the new receipt for rollback or removal. Studio uses the same release history, room checks and access controls as standalone games. Active matches do not transfer. Studio exports have no managed player saves.

Use Studio and the CLI from the same build. The CLI checks the exact runtime bytes and validates the level or linked project (up to 4 MiB) before upload. A missing, repacked, damaged or incompatible archive returns `studio` with exit 1. Rebuild Studio with the matching dependencies, reopen the project and choose **Export game** again. A saved project or a level JSON file alone cannot be published. See the [private trial](https://github.com/danjdewhurst/simwren/blob/main/docs/trials/studio-publishing.md).

## Diagnose a private game

Run `simwren logs --target friends --limit 30 --json` from the registered project. If you have one target, omit `--target`. Supply `--release SHA256` with the full digest from status to reject a different version. The command checks the SSH address and project owner and works independently of game DNS and the proxy. It can read a stopped or unrouted game if its container remains. It cannot retrieve a removed container or a previous version from an image.

The result contains `ok`, the selected `release` and an `events` array in log order. Set `--limit` from 1 to 100. The default is 30 recent container log lines. Each returned event contains only a fixed `stage` and `type`. The helper ignores stderr, malformed lines, lines over 4096 characters and unknown events. The CLI checks the response again. An empty array means no recognized events in that window. Output from trusted game code can imitate events. Use status to confirm current state.

| Stage | Types | What to check |
| --- | --- | --- |
| startup | ready | The game opened its listener. Check the route and TLS if the page fails. |
| admission | draining, open | Check whether the game accepts new rooms. |
| room | joined, resumed, disconnected, closed | Compare with the player's last action. For repeated disconnects check the proxy WebSocket configuration and client network. |
| shutdown | stopped | Check Docker health and restart status. |

For a failed publish, start with the original JSON `code` and `nextStep`. A bundle or build failure can occur before a container exists. Check status before retrying a lost response. If the previous digest is still live after a failed update, its events describe the previous game. For a failed connection, check the target with doctor, then check status, admission and room events. If no join appears, verify that the player reopened the private link before using the room invitation. Never ask for a grant or invitation in a public report.

Like status, this command runs pending recovery under the host lock. For `busy`, wait for the active operation to finish. A missing container returns `missing`. A stale digest returns `conflict`. For `logs`, ask the operator to check the logging driver, oversized output and container retention. For `ssh`, check the pinned alias and host availability. Never attach raw Docker output to an issue. See the [two-game trial](https://github.com/danjdewhurst/simwren/blob/main/docs/trials/published-logs.md).

## Update a private game

Save the successful JSON publish receipt in a private file outside the game. Use a separate output file for each attempt. Redirecting to the input file would erase the grant before the command starts.

<!-- guide: privileged -->
```sh
umask 077
simwren publish --target friends --update "$HOME/current.json" --wait 60 --json > "$HOME/next.json"
```

Keep the new receipt after success. The link stays the same. Players may need to reopen it because the route change invalidates browser sessions. The receipt must match this hostname, grant and current release. A stale receipt returns `conflict`. If a response was lost, check status and retry with the same game files and receipt. If the requested digest is already live, the helper verifies it without replacing it or adding a second history entry.

By default, a busy game returns `active` with waiting, playing, paused and total counts. Set `--wait` to 0 through 300 seconds to allow existing rooms to finish after staging. Build and verification time are separate. For games without saves, players can keep playing while the candidate starts on a separate bridge. During the wait, the old release refuses new rooms. Matches never migrate. When the count reaches zero, the helper switches the route and checks HTTPS assets and WebSockets before opening the new release. A timeout, failed check or disconnect observed before commit restores the old release unless the operator revoked access. After commit, disconnects leave the new release in place.

The host lock covers staging, waiting and verification. Other management requests can return `busy` during this time. Other games keep serving players. Emergency revocation is still available.

The update request adds the expected digest, wait and bundle byte count after the new digest. The client sends the 64 grant characters followed by the bundle on SSH stdin and keeps it open until the reply. Never put the grant in a command line. Use matching gate and helper builds. Give the gate access to the same Docker engine. Keep the gate running at boot. It retries recovery under the host lock every two seconds while an update is pending. Status also attempts recovery. If recovery fails, check Docker and the admission directories. A result with `committed: true` means the new release won but admission or cleanup needs attention. For a stopped game, restart the retained container and check status. If it is still draining, ask the host operator to run `simwren-host open 1 PROJECT HOST`. Retry with the same files and receipt. If Docker stalls during container creation and the helper dies, a stopped candidate can appear after cleanup. Compare the full container ID with the route and check the project, hostname, digest and port before removing a confirmed unused candidate. Preserve `~/.local/state/simwren/pending.json` until recovery finishes. Completed switches record both digests and image IDs in `history/PROJECT` under the same state directory. Docker can retain unused images. History does not preserve live rooms across a reboot.

## Roll back a private game

Run `simwren releases --target friends --json` from the registered project. With one target, omit `--target friends`. The top-level `release` is the routed digest. Each item in `releases` has a previous `release` digest and an `available` flag for its local image. The list contains no link, grant, player information or Docker IDs. Use status separately to check room counts.

Choose an available digest and set `DIGEST` to its full 64 lowercase hexadecimal characters. Confirm the current private receipt. Use a new output file.

<!-- guide: privileged -->
```sh
umask 077
simwren rollback --target friends --to "$DIGEST" --confirm "$HOME/current.json" --json > "$HOME/rolled-back.json"
```

A successful rollback returns a private publish receipt with the same link. Keep it for future changes. The host checks the retained image without rebuilding local files, refuses active rooms and uses the normal update and recovery procedure. Reopen the link after a switch. If the reply was lost, check status and retry with the same inputs. Selecting the live digest verifies it again. Rollback changes code and assets. It never rewinds player progress. The older game must accept the current saves. An incompatible candidate fails at startup and the previous writer resumes.

The helper skips malformed records and invalid digest or image IDs. It offers up to 20 distinct earlier digests from completed switches for the project, newest record first by modification time. It skips other hostnames when recorded. Older records identify only the project. For repeated digests it uses the most recently recorded image. The helper keeps history and images across removal. It requires a routed game to use them. It does not prune or download images. Back up the switch records and Docker images before maintenance. A missing image stays listed as unavailable. If you get `unavailable_image`, choose another digest or ask the operator to restore the exact image. See the [rollback trial](https://github.com/danjdewhurst/simwren/blob/main/docs/trials/rollback.md).

## Publish with player saves

Use `createLocalSaveStore("data")` in a trusted standalone game. Keep the project ID, target hostname, save game ID and save store type stable. To add saves to a game without them, remove the game and publish again. To start without retained saves, use a new project and hostname. A returning player needs the same browser profile and site storage. The game must accept and restore every earlier progress format still in use. Test restore with representative saves before publishing. Managed publishing checks the stored envelopes and `accepts` for every profile. It cannot prove that your restore code interprets the values correctly. Use local deployment for SQLite, custom stores or match recovery.

Plan downtime after rooms drain. Staging probes the game on temporary storage first. The helper then stops the old writer, keeps its volume as a backup and copies the files into a new volume. The new game validates this copy before opening its listener. Copy and startup time grow with the number and size of saves. Reserve disk space for each attempt. The copy has 120 seconds and game startup has 40 seconds. Test a representative volume on comparable storage before scheduling the update. If startup or routing fails before commit, the helper removes the candidate and reopens the old container on its original volume. After an interruption, leave the gate running and check status before retrying. A `health` error can indicate incompatible saves. On a normal restart the game checks individual profiles as players join. If automatic recovery cannot start the retained container, inspect its health and restart it before opening admission.

Unpublish keeps the saves. Publish again on the same target with the same project to resume from a copy. Keep `~/.local/state/simwren/saves/PROJECT` with the host state. It identifies the current volume and hostname. Docker labels each generation with `org.simwren.saves=PROJECT`. Back up the state and stopped volume off the host. Never mount a live volume in another writer. The helper keeps previous and failed copies. It has no purge command. Get separate explicit permission before deleting any player data, including unused volumes. Verify ownership, backup and recovery first. See the [private trial](https://github.com/danjdewhurst/simwren/blob/main/docs/trials/persistent-publishing.md).

### Recover an interrupted first publish

If the helper dies before it records the verified volume, a running container may occupy a slot without a usable receipt. This also applies to republishing after removal. Check status first. If issuing a fresh grant fails with `saves`, stop retrying. Ask the operator to compare the container's project, hostname, release, bridge and mounted volume with the route and saved volume record. Keep all volumes. A mismatch can also mean that host state was lost. Restore the record from a verified backup in that case.

For a confirmed uncommitted deployment only, revoke any matching route with `unroute`, stop the exact container with a 30-second grace period, then remove that container and its unused private bridge. Leave the saved volume record unchanged. Publish again. Never use volume removal or pruning to recover a slot.

## Remove a private game

Compare the release in your private receipt with `simwren status --target friends --json`. Compare its hostname with `simwren.publish.json`. This command permanently removes the selected game from the host. It needs no interactive prompt.

<!-- guide: privileged -->
```sh
simwren unpublish --target friends --confirm "$HOME/current.json" --json
```

Use `--help` for syntax. Give the path to the receipt, never the link itself. The host checks the project, hostname, release digest and private grant. A receipt from a previous publication cannot remove a new one with the same game files and a new grant. Missing confirmation exits 2. An operational error exits 1. For `active`, wait for all waiting, playing and paused rooms to close. Removal checks again after closing admission. It does not disconnect an active match.

Success exits 0 and reports `ok`, `removed` and the release digest. The private link and existing sessions stop working. The host removes the route, game container, private bridge and admission marker. It keeps build images, release history, separate data volumes and the local target configuration. Delete private copies of the obsolete link and receipt once removal is confirmed. Publishing again issues a new grant.

Removal requires a routed, responsive game. For `unavailable`, check Docker and restore the game control socket before retrying. For `unrouted`, a revoked link cannot confirm removal. Have the operator check the retained container, verify ownership and issue a fresh private route and matching receipt. Never restore a leaked grant.

The helper uses the same host lock and pending journal as updates. If interrupted before the removal decision, it restores the previous admission setting. After the decision, it finishes removal. The gate or the next host operation runs recovery. If the SSH response is lost, retry with the same receipt. An already absent game returns success. Status returns `missing` after removal. If `recovery: true` accompanies a refusal, check status. Have the operator run `open` if the game was previously open and is still draining. For `committed: true`, check Docker and retry cleanup with the same receipt. The helper receives `unpublish 1 PROJECT HOST SHA256 confirm` with the grant on stdin.

## Stage a standalone candidate

Use a dedicated, approved Linux server for trusted games only. The SSH account needs local Docker access, Node.js 24 or 26, npm, Caddy, util-linux `flock` and a POSIX shell. Do not forward a Docker socket. The helper can build and run code with the account's Docker privileges. Restrict SSH access to trusted operators.

Build the SDK with `npm ci` and `npm run build`, then run `npm pack`. Install the same archive on the client and server. On the server, put the archive outside the game directory. Set ARCHIVE to its absolute path. Use the SSH account's private npm prefix and put its bin directory on the non-interactive PATH.

<!-- guide: privileged -->
```sh
npm install --global --prefix "$HOME/.local" "$ARCHIVE"
simwren-host version
```

Expect `simwren-host 1`. From the standalone game directory on the client, [register the target](#check-a-publishing-target) and run the following. The client needs OpenSSH and the SDK. Docker runs only on the server.

<!-- guide: privileged -->
```sh
./node_modules/.bin/simwren target stage --name friends --json
```

The command runs doctor first. It then builds a fresh `deploy --output` folder and transfers only its app tree. Review your compiled code and declared assets for embedded secrets. The helper supplies its own Dockerfile and requires a local Unix Docker socket. Unset BUILDX_BUILDER. It builds an untagged image and starts a disposable check without networking, published ports or a live data volume. The check has 30 seconds, one CPU and 256 MiB of memory. It creates a room host and rejects match recovery and unsupported save stores. For managed local saves it also runs the startup probe with temporary storage. Other games only run the initialization check. It does not activate the image or modify routes. Keep the returned image ID for later use. Remove an unused candidate with `docker image rm "$IMAGE"` only after confirming no other deployment needs it.

### SSH protocol 1

The client invokes `simwren-host stage 1 SHA256` with a lowercase SHA-256 digest of the exact stdin bytes. Stdin is one UTF-8 JSON array of pairs. Each pair contains an app-relative slash path and standard padded base64 file contents. EOF ends the transfer. The client allows 80 MiB of runtime files. The helper accepts up to 112 MiB encoded and 8192 files. Use the same SDK archive on both ends. The helper compares package versions, which cannot distinguish two builds with the same version. The helper verifies the digest before unpacking into a new private directory. It rejects duplicate paths, parent traversal and data directory contents.

Success returns exit 0 and one JSON object with `ok`, `protocol`, `hash` and the full `image` ID. The client verifies the receipt before reporting success. The helper returns 2 for invalid syntax, an unsupported protocol or a mismatched SDK version. The client reports a remote protocol error with exit 1. Transfer, bundle, build, saves and startup errors return 1 with `code`, `reason` and `nextStep`. A rejected image can be shared by another release. Startup and saves failures include its ID for manual cleanup. The client allows 11 minutes overall for the SSH upload, build and check. If the connection drops after transfer, the build may finish without delivering its receipt. Check for unused images on the host before retrying. If the daemon stalled or the check was interrupted, inspect `docker ps -a --filter label=org.simwren.stage-check`. The label value is the bundle digest. Confirm the container ID and that the check has ended before removing a leftover container. A missing receipt never indicates successful activation.

## Manage releases on a prepared host

Complete each release upload within 60 seconds. After an interrupted release, check for unused Docker networks labelled `org.simwren.hostname` before retrying.

Use one dedicated Linux account and one local Docker engine. Install the matching helper, enable Docker at boot and install util-linux for `flock`. Keep the account's home directory on persistent local storage. Reserve loopback ports 19101 through 19104 and leave enough resources for three games and one transient check or update candidate. Each container has one CPU, 256 MiB of memory and 96 processes or threads. Leave additional headroom for the system, the bundle and Docker builds. These fixed limits apply to game containers. They do not cap the build daemon.

These are operator commands on the server. PROJECT is the stable project UUID from the trusted project configuration. HOST is its lowercase DNS hostname. SHA256 and the input file follow [SSH protocol 1](#ssh-protocol-1). The SSH account is trusted to act for all projects. IDs prevent accidental reassignment and are not credentials.

<!-- guide: privileged -->
```sh
simwren-host release 1 "$PROJECT" "$HOST" "$SHA256" < bundle
simwren-host status 1 "$PROJECT" "$HOST"
simwren-host drain 1 "$PROJECT" "$HOST"
simwren-host open 1 "$PROJECT" "$HOST"
```

The helper locks `~/.local/state/simwren` for a host operation. A competing request returns `busy`. Each project can hold one release with up to four rooms. A different owner gets `owner`. A repeat release gets `exists`. A full host returns `capacity` before building. Stopped releases keep their slots. Each game has a separate bridge network. Docker labels record the project, hostname and bundle digest. Docker also retains the container ID, image and loopback binding. Preserve these containers and their admission directories. Removing them manually can lose ownership or prevent recovery.

The helper emits JSON. A successful release reports the container, image, release digest, configured HTTPS URL and loopback port. Status and admission commands include room counts and the draining flag. The URL identifies the intended origin. The helper does not configure DNS, certificates or a proxy. Protocol errors exit 2. Other failures exit 1 with a next step.

Use the helper for admission changes. It records drain before telling the game to stop accepting new rooms. It records open only after the running game accepts the change. Docker restarts running releases after reboot unless explicitly stopped. Before listening, each game reads the admission file from its read-only mount. A missing file prevents startup. A reboot loses in-memory matches, invitations and seat tokens even when the address stays the same. Check status before admitting new players.

## Serve private links

Use a dedicated private host for trusted games. Prepare DNS and trusted certificates for each name. Restrict ingress to intended clients. Run one `simwren-host gate 1` under the same service account as the release helper. It listens on 127.0.0.1:19100, prints a JSON startup result and stays running. Supervise it at boot. Keep Docker ports and the gate private. Local users must be trusted.

Configure Caddy once, before any matches. Use a separate site for each prepared name with an exact certificate. Bind only to the private interface. Disable access logs, request body capture and caching. Do not rewrite Host or Origin. This fragment uses example names and addresses. Check the settings against the installed Caddy version.

<!-- guide: fragment -->
```text
{
    auto_https disable_redirects
    servers {
        strict_sni_host on
    }
}
https://game.games.test {
    bind 192.0.2.10
    tls /private/game.crt /private/game.key
    reverse_proxy 127.0.0.1:19100
}
```

Build images with the matching SDK. Containers created before release identity support must be drained and recreated before routing.

Use a fresh random grant per game. Keep the original in private storage. The helper accepts only the SHA-256 digest of the 64 lowercase hex characters with no newline. Use the project, hostname and bundle digest from the registered release. These commands assume a new private working directory on the server.

<!-- guide: privileged -->
```sh
umask 077
openssl rand -hex 32 | tr -d '\n' > grant
GRANT_DIGEST=$(sha256sum grant | cut -d' ' -f1)
simwren-host route 1 "$PROJECT" "$HOST" "$SHA256" "$GRANT_DIGEST"
```

Share `https://HOST/enter#GRANT` privately. Substitute the hostname and original grant. Never put the link in logs, command arguments, issues or screenshots. The entry page clears the fragment, exchanges the grant in a same-origin POST and redirects to the game. Each new browser needs this link before using a room invite. Only the entry page and exchange are public on an active route. The gate strips credentials before forwarding assets and /play.

The gate uses `no-store` so browsers do not retain private assets in their HTTP cache. Reloading downloads the assets again.

Each hostname admits 32 sessions, 64 concurrent asset requests and 32 simultaneous game sockets. Sessions expire after 12 hours or a gate restart. An existing session can reuse the link. New admissions over the limit return 429. The gate accepts at most 256 simultaneous connections. Keep the proxy stable as described in the [two-game trial](https://github.com/danjdewhurst/simwren/blob/main/docs/trials/two-games.md).

The helper checks Docker ownership, the recorded loopback port and a matching response from the release before atomically replacing the route. Each successful route command invalidates that game's sessions. To revoke the old link, use a fresh grant or remove the route. Do not switch an occupied game. The gate checks live sockets and downloads every 250 ms. A missing route does not cancel a pending first activation. For immediate revocation use `unroute`. It works during builds and Docker outages. If a simultaneous route change returns `busy`, check the active route and retry. Removing a route does not remove its container. Remove the route before freeing a port.

<!-- guide: privileged -->
```sh
simwren-host unroute 1 "$PROJECT" "$HOST" "$SHA256"
```

Use `--help` for syntax. Invalid syntax exits 2. Host and route failures exit 1 with JSON guidance. A successful change exits 0 and reports the URL, release and routed flag without the grant. Verify through HTTPS separately. See the [private routing checks](https://github.com/danjdewhurst/simwren/blob/main/docs/trials/private-routes.md).

## Check a private release

Run this on the prepared host after installing the matching helper, gate and image. The host must resolve the game name, trust its certificate and have permission to reach the same HTTPS endpoint as players. Supply the original private grant on standard input. Do not put it in command arguments or diagnostics.

<!-- guide: privileged -->
```sh
simwren-host check 1 "$PROJECT" "$HOST" "$SHA256" < grant
```

The helper pins the registered route and container. It compares every HTTPS response with the running game's release ID, asset type, byte length and content hash. It sends a WebSocket ping to /play and checks through the private control socket that the selected container received it. It does not create a room, join a seat or write player saves. Solo and open-roster games need no score predicate. The check needs the SDK asset server. A custom HTTP server using only `attachRooms` has no asset manifest. A draining game can still pass because this checks routing independently of admission. Use the existing `verify` command separately for a scored two-player exercise.

Success exits 0 and reports the release digest and asset count. Invalid syntax exits 2. Other failures exit 1 with a stage code, reason and recovery step. Use `simwren-host check --help` for syntax. A concurrent probe returns `busy`. If cleanup also fails, the original failure code remains and `cleanup` is false. Allow five seconds for grant input and 90 seconds for verification plus cleanup. The helper ends the probe and signs out its temporary session. If interrupted, the probe expires after 20 seconds and the session after two minutes. Checking all assets downloads them once. Check the route again after any change.

The Linux regression test uses a local HTTPS proxy with a temporary certificate and real room servers. It expects solo, two-player and four-slot open-roster checks to pass, an older release to fail at the page, changed image bytes to fail at the asset and another server answering the ping to fail at the socket. It also checks an asset timeout, failed cleanup and empty room lists. In a [checkout](https://github.com/danjdewhurst/simwren/blob/main/CONTRIBUTING.md#set-up-a-checkout), run `node --test test/route-check.test.ts` after building.

## Start from a clean checkout

Use a Linux Docker engine with a local Unix socket, BuildKit and support for health check start intervals. Use Node.js 24 or 26 and npm in the checkout. The Dockerfile pins the Node 24 base image by digest. A cold build needs access to that base image and the packages in the npm lockfile.

<!-- guide: privileged -->
```sh
npm ci
npm run check
npm run --silent simwren -- deploy --game tide-call --json
```

The CLI runs the local TypeScript compiler and forces BuildKit for Dockerfile-specific ignore rules. It uses a separate Docker configuration for container creation so the game does not inherit the operator’s proxy credentials. Docker copies an [explicit list](https://github.com/danjdewhurst/simwren/blob/main/docker/Dockerfile.dockerignore) of emitted runtime files, assets, notices and the installed `ws` package. The image excludes the compiler, tests, source rules in TypeScript, captures and local configuration. The build executes no registry install inside Docker. It makes no registry push.

Before the image opens its service port, a [startup check](https://github.com/danjdewhurst/simwren/blob/main/deploy/probe.ts) runs a temporary host inside the container. It checks the host restriction, page, client script and health route. It creates a match, fills all seats by invite and requires a live view for each player. It then closes this host and starts a fresh one with no test rooms or test events in the operational log. Game initialization and view code must tolerate the extra match. The check sends no game commands. The first player presents a random [profile key](rooms.md#how-the-host-associates-a-save-with-a-player), so a game whose [player saves](rooms.md#save-player-progress) cannot open fails here and not at a later visit. The container file system is read-only, so a store in a local file needs a [volume](#keep-player-saves). The check writes no player save.

The command returns after Docker reports a healthy container and the CLI reads `/healthz` through the mapped port. With `--json`, success produces one object with `ok`, `ready`, `game`, `port`, `maxRooms`, `image`, `container`, `name` and the optional `origin`. Save the result in a private release log. Keep the full image ID, configuration and container ID for each verified release. Image IDs identify images in the local engine. A label check cannot establish the provenance of an untrusted image.

| Flag | Default | Purpose |
| --- | --- | --- |
| `--game` | `seed-dash` | Select `seed-dash` or `tide-call` |
| `--port` | 0 | Use an available host port or choose one from 1 to 65535 |
| `--max-rooms` | 16 | Limit waiting, active and paused matches together to 1–64 |
| `--origin` | local only | Require one canonical HTTPS origin behind a trusted proxy, for example `https://games.example.org`. Omit the trailing slash. |
| `--image` | build | Start a previously verified local image by its full `sha256:` ID. This skips compilation and the image build. |
| `--data` | none | Standalone games only. [Keep player saves](#keep-player-saves) in this Docker volume. |
| `--output` | none | Standalone games only. Write a new folder to [run without Docker](#run-without-docker). Use it without the other flags. |

## Deploy a Studio export

Use **Export game** or the [Studio export command](https://github.com/danjdewhurst/simwren/blob/main/examples/studio/README.md). Extract a trusted archive into a fresh directory. The [bundled instructions](https://github.com/danjdewhurst/simwren/blob/main/examples/studio/PLAY.md#private-rooms-with-local-docker) cover Docker alone, invites and recovery. For the managed host, run these commands in a built checkout with the archive at its root.

<!-- guide: privileged -->
```sh
mkdir game
tar -xf game.tar -C game
IMAGE=$(docker build -q game)
node dist/src/cli/bin.js deploy --image "$IMAGE" --port 0 --json
```

Use the project CLI above. The image carries the project label. The CLI checks Docker health and the published health endpoint. Save the returned image, port, container and options. Use the returned port for both players. Check counts with `node dist/src/cli/bin.js host "$CONTAINER" --json` after you set `CONTAINER` to the returned ID. The verification score is a level win or a newly unlocked checkpoint. Choose a game with a reachable win for the two-device check.

Test each update on a free port while the previous host stays live. On failure, keep the old host and use `host "$CONTAINER" --action open` if you paused admission. Before shutdown use `host "$CONTAINER" --action drain` and wait for zero rooms. Existing players can still join and resume. To roll back after shutdown, repeat the deploy command with the saved full image ID and original options. No seat or game state survives replacement.

## Deploy a standalone game

Use the locally installed command from a project you created with `simwren create`. Keep the SDK installation at its original path. The project command uses the current game and rejects `--game`. The other flags work as above. The result has `"game":"project"`. A project image and an example image have different labels. The CLI rejects an image from the wrong family.

<!-- guide: privileged -->
```sh
npm run --silent check
./node_modules/.bin/simwren deploy --port 0 --max-rooms 4 --json
```

This runs the same strict compiler and output checks as `rooms`. The CLI builds a temporary context outside the game directory. It copies the SDK runtime and notices, `ws`, and the game files. The project supplies `index.html`, `dist/client.js`, `dist/game.js`, `dist/simwren.js` and every module that the last two reach through relative imports. You can split rules into files such as `bot.ts` or `rules/cards.ts`. If the project has an [`assets.json`](sdk-media.md#game-assets), the stage also copies that list and each declared file, and no other project file. Only the page, the client with the [game modules that it imports](dev.md#game-modules-in-the-browser), declared assets and public SDK assets reach the browser. These are the same files as in `dev`. The host has no URL for any other module. The stage rejects symbolic links in place of those files. It checks each asset path again and reads the file without a link in the final segment. A hard link is not detected. Keep private data out of every image input and out of game logs.

Before the image build, `deploy` checks the import statements of the server modules. It accepts Node built-ins, `ws`, public SDK entries and game modules that this build emitted as `.js` or `.mjs` files inside `dist`. It refuses other packages, JSON modules, symbolic links and files outside `dist`. The failure has code `build` and names the file and the import. Reach each module by an import statement. The check ignores `import()` and files that the code opens at run time, such as a worker script, so those modules are missing from the image unless an import statement also reaches them.

<!-- guide: output -->
```json
{"ok":false,"code":"build","reason":"dist/cards.js imports three. The image has only this game, the SDK, ws and Node built-ins.","nextStep":"Remove the import, or move the code that you need into a TypeScript file of the game."}
```

The generated layouts work as supplied. For custom games, keep client code and CSS in the page and client module. Keep server code in the game and project modules and the modules they import. Use Node built-ins and the SDK. The image has no bundler, unreached project modules, arbitrary dependencies, undeclared data files or secrets. The game runs as trusted code with the container's privileges. Its own logs can reveal private state.

Export the result of `defineProject` from `simwren.ts`. If you override its host factory, forward both arguments to preserve the origin policy, limits and event log.

<!-- guide: fragment -->
```ts
createRoomHost: (files, options) => createRoomHost(live, files, options)
```

To restore the project from a saved local image, run `./node_modules/.bin/simwren deploy --image "$VERIFIED_IMAGE" --port 0 --json`. Repeat the original origin and room limit if you set them. This reads no new game sources. Verify the game identity from your release log before routing players. The CLI checks the image family only.

## Keep player saves

A game with [player saves](rooms.md#save-player-progress) needs a Docker volume. Without one, `deploy` fails at `health`. Keep the store in `./data`, as [in the example](rooms.md#saves-in-rooms-and-in-a-container), and name the volume.

<!-- guide: privileged -->
```sh
./node_modules/.bin/simwren deploy --data my-game-saves --port 8080 --json
```

`--data NAME` mounts the volume at `/app/data`. All other files stay read-only. A name has 2 to 255 letters, digits, dots, hyphens or underscores, and starts with a letter or digit. It is never a host path. Docker creates a volume that does not exist, so check the spelling. Only the Node user of the container can read a new volume. The result has `data`. Docker keeps the volume when you remove the container.

- **One host for each volume.** Two hosts must not write the same saves. Before the start, `deploy` refuses a volume that a running container uses. The failure has code `data` and names the container. It checks again after the start, because two commands can run at the same time. If it then finds another container, it removes its own. Do not start a stopped container again while another one uses its volume.
- **One address for the players.** The browser keeps the [profile key](rooms.md#how-the-host-associates-a-save-with-a-player) for one origin and page path. A new port is a new origin, so players would not find their saves. Without a proxy, use a fixed `--port`. With a proxy, keep its origin. Keep the same address and page path for each update and rollback.
- **Use SQLite.** `createSqliteSaveStore` continues after a crash. `createLocalSaveStore` keeps a lock file, and Node usually has the same process ID in each container, so a crash can block the next start. Then stop every container that uses the volume and remove `.lock` from the save directory.
- **Player saves only.** Do not use [room recovery](rooms.md#recover-private-matches) with `--data`. The startup check would leave its test match in the recovery file.

### Update a game with player saves

The new container cannot start while the old one uses the volume, so players wait for a short time.

1. Deploy the new version with a second volume, for example `--data my-game-test`, on a free port. [Verify it](#verify-a-candidate) and save its image ID. Then stop and remove that container.
2. [Pause new rooms](#update-or-roll-back) on the old container with `host "$CURRENT" --action drain` and wait until `total` is zero.
3. Stop the old container. The longer time lets the host finish its last saves. Make a backup of the volume now if the new version changes the progress format.
4. Start the new image with the volume of the players. Repeat the original port, origin and room limit.

<!-- guide: privileged -->
```sh
docker stop --time 15 "$CURRENT"
./node_modules/.bin/simwren deploy --image "$NEW_IMAGE" --data my-game-saves --port 8080 --json
```

5. If you use a proxy, check that it points to the port of the new container. Its public origin must stay the same. Remove the old container and keep its image.

To roll back, or if step 4 fails, drain and stop the new container if it runs. Then repeat step 4 with the old image ID and the same `--data`, port and origin. An old version does not restore progress that its `accepts` rejects. It leaves those saves unchanged.

## Run without Docker

`deploy --output` writes a folder that runs with Node.js 24 or later. It needs no Docker engine and starts nothing.

First check that these points hold for your host:

- You trust the game code. It runs with all rights of its user.
- You control the machine and who can log in to it. Any local user can reach a port on `127.0.0.1`.
- A TLS proxy runs on the same machine and [limits who can play](#private-proxy-configuration). The game itself speaks plain HTTP.
- All players reach one process. Rooms live in its memory, so a second process or replica splits them.

<!-- guide: privileged -->
```sh
./node_modules/.bin/simwren deploy --output ../my-game-1 --json
node ../my-game-1/app/start.mjs
```

The first command runs the same compiler and import checks as a [Docker deployment](#deploy-a-standalone-game). The result has `ok`, `directory` and `nextStep`. The path must not exist, and its parent must. The path cannot be in `dist`, because the compiler writes there. A failure leaves no partial folder. The code is `output` if the path is in use or cannot be written.

`app` holds the game, the SDK runtime, `ws`, `start.mjs` and a README. Copy the whole folder to the host. The parent folder keeps the Dockerfile, so `docker build ../my-game-1` also works. That build leaves out the player saves in `app/data`.

Set the options in the environment when you start the folder:

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | 8080 | Port from 1 to 65535, or 0 for a free port |
| `SIMWREN_HOST` | `127.0.0.1` | IP address to listen on. The Docker image sets `0.0.0.0` for its port mapping. |
| `SIMWREN_ORIGIN` | local only | Same rule as `--origin`. Without it, only `127.0.0.1` and `localhost` can open the game. |
| `SIMWREN_MAX_ROOMS` | 16 | Same rule as `--max-rooms` |

The host runs the startup check and then prints a `ready` event with the real `host` and `port`. An invalid value stops the start with a message that names the problem. `GET` and `HEAD` requests for `/healthz` get `{"ok":true}` for any Host header, so a platform probe needs no special name. All other paths keep the origin policy.

Keep `SIMWREN_HOST` at its default behind a proxy on the same machine. Another address exposes plain HTTP to every machine that can reach it. The origin policy does not stop them, because a client can send any Host and Origin header. Then use a firewall that admits only the proxy.

### Add the limits yourself

Docker gave the game a read-only file system, a user without privileges, a private network namespace, limits of one CPU, 256 MiB and 96 processes, log rotation, a health check and a pinned Node version. A plain Node process has none of these. A service manager can supply most of them. Create a user for the game, put the folder in `/srv/my-game` and adapt this systemd unit:

<!-- guide: manual -->
```ini
[Unit]
Description=My Simwren game
After=network.target

[Service]
User=my-game
WorkingDirectory=/srv/my-game/app
ExecStart=/usr/bin/node start.mjs
Environment=PORT=8080 SIMWREN_ORIGIN=https://games.example.org SIMWREN_MAX_ROOMS=16
Restart=on-failure
RestartSec=5
MemoryMax=256M
CPUQuota=100%
TasksMax=96
NoNewPrivileges=yes
CapabilityBoundingSet=
PrivateTmp=yes
PrivateDevices=yes
ProtectHome=yes
ProtectSystem=strict
ReadWritePaths=/srv/my-game/app/data

[Install]
WantedBy=multi-user.target
```

`ProtectSystem=strict` makes the file system read-only for the game, except for the player saves. The unit has no health check and no network isolation. Monitor `/healthz` yourself, and update Node.js yourself.

`host` and `verify` need a container, so they do not work here. The folder also has no command to pause new rooms. A stop ends all open matches. Test a new version on another port, with its own folder, before you send players to it.

### Let the service read the folder

The files keep the modes of their sources and of your umask. With a strict umask such as 077, only you can read them, and the service cannot start. Give the group of the service read access, and no right to change the game:

<!-- guide: privileged -->
```sh
sudo chown -R root:my-game /srv/my-game
sudo chmod -R u=rwX,g=rX,o= /srv/my-game
```

### Player saves without Docker

`--data` is a Docker volume option and does not apply here. A store in `./data` is the folder `app/data`, whatever directory you start from. The user of the game must own that folder with mode 0700, and no other user can then read it. A copy to a server can change the owner, so set both before the first start. Run these commands after the ones in [Let the service read the folder](#let-the-service-read-the-folder).

<!-- guide: privileged -->
```sh
sudo chown -R my-game: /srv/my-game/app/data
sudo chmod -R u=rwX,go= /srv/my-game/app/data
```

If the store cannot open or its SQLite file is read-only, the start fails and says so. [Use SQLite, and keep the same public origin](#keep-player-saves), as in a container.

Each `--output` folder starts with an empty `data`. To update a game, stop the old process and make a backup of its `data`. Move `data` to the new folder, set the owners and modes again as above, and start the new process. Never run two processes on the same `data`.

## Verify a candidate

Substitute the IDs from the readiness object for the shell variables below. The port binding must show IPv4 loopback. From the same machine, open the root page on that port. With `--origin`, use the configured proxy.

<!-- guide: privileged -->
```sh
docker inspect --format '{{.State.Health.Status}}' "$CONTAINER"
docker port "$CONTAINER" 8080/tcp
docker logs --tail 30 "$CONTAINER"
```

1. Check the selected game in two independent browser sessions. Create a room and use its code in the other session. Check a scored turn on both screens.
2. In Tide Call, choose a card. Wait until the game marks it locked. Reload that same tab. Check that its hand, choice and score survive. The other player must see the choice only after the reveal.
3. End the match. Check the `closed` event for that room. Record the image ID and configuration as verified.
4. To run the other game alongside it, use the same image with another free port.

<!-- guide: privileged -->
```sh
npm run --silent simwren -- deploy --game seed-dash --image "$IMAGE" --port 0 --json
```

Use `npm run test:deploy` for the [automated Docker check](https://github.com/danjdewhurst/simwren/blob/main/test/deploy.ts). It builds both image types, plays both examples and a generated game with real clients, keeps a player save across two containers with one volume, tries an occupied port and a game that fails to start a match, checks admission control, restores a known image and removes its test containers. It leaves the local build cache and image available. Run it separately from other builds.

## Verify a game on two devices

Use a container from this version of `deploy`. For two devices, set its HTTPS origin and configure the [private proxy](#private-proxy-configuration) first. The CLI and both players need access to that route. Without an origin the command offers a local rehearsal in two browser tabs on the Docker host. It never publishes a new port.

Run the check on the Docker host. Use the full container ID from the deployment result.

<!-- guide: privileged -->
```sh
npm run --silent simwren -- verify "$CONTAINER" --json
```

In a standalone project use `./node_modules/.bin/simwren verify "$CONTAINER" --json`. The command checks the local Docker label, health and port, then reserves one room. It reads the full health response (up to 4 KiB), page and client script (up to 8 MiB each). The CLI sends a random value in a WebSocket ping on `/play`. The selected container must confirm receipt through its private control socket before it releases the invite. The proxy must forward WebSocket control frames. Other matches continue. A full host or a host that has paused new rooms cannot start a check.

1. Scan the QR code or open the game address in a fresh tab on each device. The QR code contains only the game address. Use **Join room** on both devices with the separate 12-character code. The default invitation lasts five minutes.
2. Make a legal move and score on each device. In Seed Dash collect a seed with each bird. In Tide Call win a round with each hand. If a player wins all five rounds, choose **Play again** on both devices. In Last Light use a rematch in the same room so each player wins once.
3. After both players join, reload each original tab once. Wait for the first seat to return before the second reload. Check the scores, controls and private information on each screen. In Tide Call, try a reload with a locked card.
4. Leave the room open. Once both seats pass and both players are connected, the CLI closes its room and prints the report. Ctrl+C cancels the check. If the CLI disappears, the host releases its test room after 20 seconds without contact.

The default play time is 600 seconds. Use `--timeout SECONDS` for 1–1800 seconds after the invitation appears. At the deadline, the CLI cancels any pending read and requests one final sample. Allow up to five seconds for that request. The ordinary invitation and seat deadlines still apply. If the room closes before the host confirms the route, the host withholds the invitation. Only one verification can run per container.

### Private invitation and report

A terminal shows the QR code and room code on standard error. Keep that terminal private. Use `--invite-file /private/directory/test.html` for a new HTML card with owner-only permissions. Open the card locally and remove it after the test. The command refuses to overwrite an existing file. With redirected standard error and no file option, it prints the path of a temporary card and removes the card at exit. Keep the card outside the game assets and source tree.

With `--json`, standard output contains one final object. Progress goes to standard error. A successful report looks like this.

<!-- guide: output -->
```json
{
  "ok": true,
  "route": "https",
  "checks": {
    "host": true,
    "network": true,
    "players": [
      { "joined": true, "moved": true, "scored": true, "resumed": true, "connected": true },
      { "joined": true, "moved": true, "scored": true, "resumed": true, "connected": true }
    ]
  }
}
```

The host records a move when a step consumes an accepted command. It records a score from the game rules and a resume from a confirmed seat recovery after the roster filled. The array follows slot order. The report verifies two server seats. It cannot identify physical devices or confirm what players saw. `route` describes the selected address (`local` or `https`). A local pass covers only the rehearsal.

Exit 0 means success. Exit 2 means invalid usage. Exit 1 includes `code`, `reason`, `nextStep` and the checks available so far. For `host`, `network` or `control`, check Docker, the proxy and the image version. A network failure identifies the failed `path` and a specific next step. For `full`, `draining` or `busy`, wait for capacity. For `unsupported` or `game`, check the score predicate. For `invite`, use an unused file path. For `expired`, `ended`, `timeout` or `cancelled`, start a fresh run. For `cleanup`, check host status after the control lease expires.

### Score checks for a custom game

The examples and new starters include a score predicate. To support verification in an existing two-player project, supply `verifyScore` in the live room factory. This example counts a newly declared winner.

<!-- guide: fragment -->
```ts
createRoomHost: (files, options) => createRoomHost(live, files, {
  ...options,
  verifyScore: (before, after, slot) => before.winner === null && after.winner === slot,
})
```

Use a pure synchronous predicate. It receives the authoritative states before and after each step and the zero-based slot. Return true only for a new point or win. The verifier remembers each player's first score across rematches in that room. Other rooms never call this predicate.

## Private proxy configuration

Keep the container's port on loopback. Run a trusted TLS reverse proxy on the same host and restrict access to your players. Choose a separate origin for each live game. Start the container with the exact external origin.

<!-- guide: privileged -->
```sh
npm run --silent simwren -- deploy --game tide-call --origin https://games.example.org --max-rooms 8 --json
```

Forward the root page and its assets. Forward WebSocket upgrades on `/play`. Preserve the external Host header, including any non-default port, and the browser's Origin. The host ignores forwarded-host headers. Configure an idle timeout longer than the 15-second heartbeat. Disable caching across releases. The host compresses text assets with gzip, so the proxy does not need to compress them. Forward `Accept-Encoding` and keep the `Vary` header. Avoid access logs that include credentials or request bodies. The game host itself speaks plain HTTP inside the local boundary.

For a direct Docker run, `SIMWREN_GAME`, `SIMWREN_MAX_ROOMS` and `SIMWREN_ORIGIN` correspond to the flags above. The image listens on port 8080 on all interfaces inside the container. It sets `SIMWREN_HOST` and `SIMWREN_CONTROL` for this, so do not change them. The CLI publishes only to IPv4 loopback. Use the same [runtime restrictions](https://github.com/danjdewhurst/simwren/blob/main/deploy/docker.ts) for any other launcher. Keep the service on one process. Routing two players to different replicas will split the room.

## Limits and logs

The image runs as the Node user. The CLI sets a read-only filesystem except for a [`--data` volume](#keep-player-saves), drops capabilities, disables privilege escalation and caps the container at one CPU, 256 MiB of memory and 96 processes or threads. It rotates local logs at 4 MiB per file with three files. The server also limits connections, rooms, pending admissions, frame sizes and the [message rate of each connection](rooms.md#wire-messages). These limits do not protect a public service against abuse. Provide access control and traffic limits at the proxy.

After startup, the health endpoint returns `{"ok":true}` when the HTTP server can serve its preloaded assets. It does not measure room capacity or simulate a match. Use the two-player check before a release. The server writes one JSON object per lifecycle event. An `admission` event reports a change to the `draining` flag. `ready` reports the game and limit. `joined`, `disconnected`, `resumed` and `closed` include a room ID, phase, tick and connected slots. An admission or disconnect includes the slot. A close includes its code. `stopped` marks orderly shutdown. A host that cannot start prints the reason and an error to stderr. The error is the original one if the host stops before its test match, for example when a module of the game cannot load. It can hold private text of the game. An error in the test match itself has only a [general message](#failures). Event logs exclude commands, views, invite codes and reconnect tokens. Treat room IDs and activity times as private operational data.

## Update or roll back

For a game with `--data`, follow [Update a game with player saves](#update-a-game-with-player-saves) instead. Two containers cannot use its volume at the same time.

1. Keep the current instance live. Start a candidate on a free port with the same game and origin. For verification, route the CLI and both test devices to the candidate through a private proxy rule. Preserve Host and Origin, bypass caches and leave other players on the old instance. Verify the candidate before you drain the old instance. A failed start or health check triggers cleanup of the new container only.
2. Pause new rooms on the old instance. Replace `$CURRENT` with the full container ID from the old release. In a standalone game, replace `npm run --silent simwren --` with `./node_modules/.bin/simwren`.

<!-- guide: privileged -->
```sh
npm run --silent simwren -- host "$CURRENT" --action drain --json
npm run --silent simwren -- host "$CURRENT" --json
```

The second command defaults to `--action status`. Both commands return `ok`, `container`, `draining`, `waiting`, `playing`, `paused` and `total`. The counts refer to rooms. No player details or room IDs appear. Repeating `drain` leaves the host in the same mode. A host in this mode stays healthy, serves assets and rejects new rooms. Existing invites and reconnects still work. Players can finish their games. Ask them to use **End match** when they finish. A final score alone leaves a room open for a rematch.

3. Keep normal player traffic on the old instance until `draining` is true and `total` is zero. A paused room still holds seats. An open match has no forced end time. Once the host is empty, switch the proxy to the verified candidate. There is no automatic traffic switch or migration.
4. To cancel before the switch, reopen the old instance. To roll back after the switch, repeat steps 2 and 3 with the candidate as `$CURRENT`. Wait for the candidate to report `draining: true` and `total: 0`. Keep it drained until the proxy points back to the verified release.

If the old instance still runs, reopen it and check its status before the switch.

<!-- guide: privileged -->
```sh
npm run --silent simwren -- host "$OLD_CONTAINER" --action open --json
npm run --silent simwren -- host "$OLD_CONTAINER" --json
```

If the old container stopped, restore its saved image on a free port. Repeat the original game, origin and room limit. For the proxy example above, run

<!-- guide: privileged -->
```sh
npm run --silent simwren -- deploy --game tide-call --image "$VERIFIED_IMAGE" --port 0 --max-rooms 8 --origin https://games.example.org --json
```

5. After verification, stop and remove only the retired container. Retain the known-good image until the next release passes verification.

<!-- guide: privileged -->
```sh
docker stop --time 5 "$RETIRED_CONTAINER"
docker rm "$RETIRED_CONTAINER"
```

The `host` command uses the local Docker engine and a private socket inside the selected Linux container. The game listener has no management route. Keep each container in its own network namespace. The command requires a container from this CLI with support for admission control. A restart resets the mode to open. If a command fails, check status before any traffic change.

All matches, invites and seat tokens live in memory. Only [player saves](#keep-player-saves) in a volume survive. A restart, replacement or rollback to a new process loses them. A player with an expired seat must join a new room. The supplied container hosts disable game capture. Recovering the same image restores the code and assets only.

## Failures

Run `npm run --silent simwren -- deploy --help` without starting Docker. Invalid arguments exit 2. Operational failures exit 1. With `--json`, read `code`, `reason` and `nextStep`. Diagnostics go to stderr. If Docker fails, stderr has the end of its output. If the host does not become healthy, the command prints the end of the container log to stderr before it removes the container, and `reason` repeats the problem that the host reported. Keep stderr private, because the game can put private text in its errors.

If stderr has only `A player could not start a private match.`, the game can have an error in `initial` or `view`. The host does not print that error. Run `simwren playtest` in the project to see it. If stderr has only `The player save store cannot open.`, check the store and its [volume](#keep-player-saves).

| Code | Check |
| --- | --- |
| `usage` | Game name, port, room limit, HTTPS origin, full image ID, volume name and flags that `--output` does not accept |
| `docker` | Local Unix socket, Docker access and default builder |
| `build` | Project compiler diagnostics, a missing or linked file such as `index.html`, or an import that the image cannot contain. For examples, check the trusted checkout, `npm ci`, `npm run build`, Dockerfile and availability of the pinned base |
| `assets` | The field at `path` in `assets.json`, or a missing, unreadable, linked or oversized asset file, or a declared file that changed between the check and the stage copy. See [game assets](sdk-media.md#game-assets) |
| `image` | Local image ID and private host label |
| `data` | A running container that uses the volume of `--data` |
| `output` | A path of `--output` that is in use or in `dist`, or a missing or read-only parent folder |
| `start` | Port conflict, container limits and available resources |
| `health` | Game initialization, player views, [player saves](#keep-player-saves), host options, assets, container status, port mapping and health endpoint |
| `host` | Local Docker engine, full container ID, host status and support for admission control |

If cleanup fails, the next step reports the candidate ID or its unique name when Docker did not return an ID. Inspect that container before removing it. A forced process kill can leave a candidate behind. Review containers with `docker ps -a --filter label=org.simwren.private-host` and match their IDs to your release log.
