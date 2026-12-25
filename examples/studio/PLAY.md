# Play

Use Node.js 24 or later and a WebGL 2 browser. Extract the entire archive into an empty directory. Run `node start.mjs` there. No install or build is necessary. Open the root page on the local machine at port 3185. Set PORT to change it. Stop with Ctrl+C.

Move with WASD, arrow keys, touch or the left stick of a gamepad. Open a second tab for cooperative play. In a linked game, enter a purple gate to move both players to the next level. Some gates require a level win. After a win or a loss, either player can select **Play again** or press the bottom face button of a gamepad. Retry restores the latest arrival and Restart returns to the first level. Both reset local variables and objects for both players. Rejoin to take an open seat. Linked games, quest games and calendar games retain public progress and pause while empty. A replacement starts with fresh panel choices and cannot access a previous player’s individual quest. Retry and Restart keep quest rewards. Other games reset the match on a join or departure. This server accepts local connections only.

Keep LICENSE (Simwren), three-LICENSE (Three.js) and node_modules/ws/LICENSE (ws) with the game. The creator must supply any additional model licences before distribution. The level, embedded models, rules and possible rewards are public. Use Tab and Enter or tap a panel button. Select Panels to hide or show the controls. Only you receive your current page and inventory item. They reset on departure, level changes, retry or restart.

## Development profiler

Run `SIMWREN_PROFILE=1 node start.mjs` for the local frame timeline. Choose **Peak frame** or click a column to pause capture. Filter by subsystem or choose **Export JSON** for up to 240 intervals of numeric counters. Unavailable counters use null. Restart without the variable to disable it.

## Private rooms with local Docker

Use a trusted export and a local Linux Docker engine with BuildKit. From this empty directory after extraction, build the image. Docker needs the pinned Node 24 base image. No npm install runs inside the image.

<!-- guide: privileged -->
```sh
set -eu
socket=$(docker context inspect --format '{{.Endpoints.docker.Host}}')
case "$socket" in unix://*) ;; *) echo "Use a local Docker socket"; exit 1 ;; esac
config=$(mktemp -d)
trap 'rmdir "$config"' EXIT
IMAGE=$(docker --host "$socket" build -q .)
docker --host "$socket" --config "$config" run -d --init --read-only --cap-drop ALL \
  --security-opt no-new-privileges --memory=256m --memory-swap=256m --cpus=1 --pids-limit=96 \
  --log-driver=local --log-opt=max-size=4m --log-opt=max-file=3 \
  --name studio-game -p 127.0.0.1:3186:8080 "$IMAGE"
docker --host "$socket" inspect --format '{{.State.Health.Status}}' studio-game
```

Wait for `healthy`. The host checks a temporary match before it listens. Docker checks `GET /healthz` for `{"ok":true}`. If startup fails, check `docker logs studio-game` and extract a fresh copy. Keep the Docker network private. Anyone with access can create a room and read the level.

Open the local game on port 3186 in two separate browser sessions. Select **Create room** in one. Share the code privately. Enter it in the second session and select **Join room** within five minutes. Both players must join before play starts. Each code admits one guest. A disconnect pauses only that match. Return in the same tab within 60 seconds to recover your seat. The tab needs session storage for reload recovery. **Room options** can end the match for both players.

Save the full image ID. Test updates under a new name and port before you stop the old host. Keep the old host if the new check fails. A restart loses all matches, checkpoints, codes and seat tokens. To roll back after shutdown, remove the stopped replacement and repeat the run command with the saved image ID. Create fresh rooms. Stop and remove this example with `docker stop studio-game` and `docker rm studio-game`.
