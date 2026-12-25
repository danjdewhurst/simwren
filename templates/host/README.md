# Run this game with Node.js

This folder holds one built game and all code that it needs. Use Node.js 24 or later. Do not run npm here.

<!-- guide: manual -->
```sh
node start.mjs
```

The script works from any current directory. It checks a test match, then prints one JSON line with `"type":"ready"`, the address and the port. Stop it with Ctrl+C or `SIGTERM`. All open matches end with the process.

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | 8080 | The port from 1 to 65535. Use 0 for a free port. |
| `SIMWREN_HOST` | `127.0.0.1` | The IP address of this machine that the game listens on. |
| `SIMWREN_ORIGIN` | local only | The public HTTPS origin, for example `https://game.example.org`. Without it, the game answers only on `127.0.0.1` and `localhost`. |
| `SIMWREN_MAX_ROOMS` | 16 | The limit of matches from 1 to 64. |

## Put players in front of it

The game speaks plain HTTP. Run a TLS proxy on the same machine, set `SIMWREN_ORIGIN` and keep `SIMWREN_HOST` at its default. The proxy must keep the `Host` and `Origin` headers and forward WebSocket upgrades on `/play`. Anyone who can reach the proxy can open a match, so limit access there. Send all players to one process. `GET /healthz` answers `{"ok":true}` for each host name.

## Player saves

A game with player saves keeps them in `data` next to this file. The user that runs the game must own that folder with mode 0700. It needs read access to all other files here, and no write access. A strict umask at the build can prevent this, so check the modes. Make a backup of `data` before an update and move it to the new folder. Never run two processes on the same `data`.

## Build a container

The parent folder has a `Dockerfile`. Run `docker build .` there. The image leaves out the saves in `data`.

See the [deployment guide](https://github.com/danjdewhurst/simwren/blob/main/docs/deploy.md#run-without-docker) for a systemd example and the limits that you must set yourself.
