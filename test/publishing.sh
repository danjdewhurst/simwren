#!/usr/bin/env bash
# Run only on an empty, disposable Ubuntu worker. This restarts its Docker daemon.
set -euo pipefail
[[ ${SIMWREN_WORKER:-} == github-hosted && ${RUNNER_OS:-} == Linux ]] || {
  echo "Use the Publishing job on a fresh GitHub-hosted Linux runner." >&2
  exit 2
}
umask 077
export TRIAL
TRIAL=$(mktemp -d "$HOME/publishing.XXXXXXXX")
root=$PWD
cleanup() {
  set +e
  if [[ -s "$TRIAL/sshd.pid" ]]; then sudo kill "$(sudo cat "$TRIAL/sshd.pid")"; fi
  if [[ -n ${gate:-} ]]; then kill "$gate"; fi
  if [[ -n ${proxy:-} ]]; then kill "$proxy"; fi
  for name in solo pair; do
    docker ps -aq --filter "label=org.simwren.hostname=$name.games.test" | xargs -r docker rm -f
    docker network ls -q --filter "label=org.simwren.hostname=$name.games.test" | xargs -r docker network rm
  done
  sudo sed -i '/ # simwren-publish-ci$/d' /etc/hosts
  rm -rf "$TRIAL"
}
trap cleanup EXIT
mkdir "$TRIAL"/{bin,host,sdk}
npm ci --no-fund --no-audit
npm run build
npm pack --ignore-scripts --silent --pack-destination "$TRIAL"
npm install --no-audit --no-fund --prefix "$TRIAL/sdk" "$TRIAL"/simwren-*.tgz
export PATH="$TRIAL/bin:$TRIAL/sdk/node_modules/.bin:$PATH"
cd "$TRIAL"
echo '127.0.0.1 solo.games.test pair.games.test # simwren-publish-ci' | sudo tee -a /etc/hosts >/dev/null
# Use the distribution binary without installing a system-wide Caddy service.
sudo apt-get update -qq
apt-get download caddy
dpkg-deb -x ./caddy_*.deb package
cp package/usr/bin/caddy bin/
sudo setcap cap_net_bind_service=+ep bin/caddy
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 1 \
  -subj /CN=pair.games.test -addext subjectAltName=DNS:pair.games.test,DNS:solo.games.test \
  -keyout server.key -out server.crt 2>/dev/null
export NODE_EXTRA_CA_CERTS="$TRIAL/server.crt"
cat >Caddyfile <<EOF
{
  admin off
  auto_https disable_redirects
}
https://solo.games.test, https://pair.games.test {
  bind 127.0.0.1
  tls $TRIAL/server.crt $TRIAL/server.key
  root * $TRIAL
  @wrong file /wrong
  handle @wrong {
    reverse_proxy 127.0.0.1:19100 {
      header_up Host solo.games.test
    }
  }
  handle {
    reverse_proxy 127.0.0.1:19100
  }
}
EOF
caddy run --config Caddyfile >proxy.log 2>&1 &
proxy=$!
HOME="$TRIAL/host" simwren-host gate 1 >gate.log 2>&1 &
gate=$!
# Pin both sides to this job. Neither endpoint uses the runner's normal SSH configuration.
ssh-keygen -q -t ed25519 -N '' -f client
ssh-keygen -q -t ed25519 -N '' -f server
echo "[127.0.0.1]:22221 $(cat server.pub)" >known_hosts
cat >client.conf <<EOF
Host trial
  HostName 127.0.0.1
  Port 22221
  User $(id -un)
  IdentityFile $TRIAL/client
  IdentitiesOnly yes
  UserKnownHostsFile $TRIAL/known_hosts
EOF
cat >bin/ssh <<EOF
#!/bin/sh
exec /usr/bin/ssh -F "$TRIAL/client.conf" "\$@"
EOF
cat >dispatch <<EOF
#!/bin/sh
export HOME="$TRIAL/host" PATH="$PATH" NODE_EXTRA_CA_CERTS="$NODE_EXTRA_CA_CERTS"
case "\$SSH_ORIGINAL_COMMAND" in *'exec simwren-host update '*) echo \$\$ > "$TRIAL/updater";; esac
exec /bin/sh -c "\$SSH_ORIGINAL_COMMAND"
EOF
chmod 700 bin/ssh dispatch
cat >sshd.conf <<EOF
ListenAddress 127.0.0.1
Port 22221
HostKey $TRIAL/server
PidFile $TRIAL/sshd.pid
AuthorizedKeysFile $TRIAL/client.pub
AllowUsers $(id -un)
AuthenticationMethods publickey
UsePAM yes
DisableForwarding yes
PermitTTY no
ForceCommand $TRIAL/dispatch
EOF
sudo mkdir -p /run/sshd
sudo /usr/sbin/sshd -f "$TRIAL/sshd.conf"
for name in solo pair; do
  options=()
  if [[ $name == solo ]]; then options=(--template rpg); fi
  simwren create "$name" "${options[@]}" --json >/dev/null
  (
    cd "$name"
    npm install --no-audit --no-fund
    simwren target add --name trial --ssh trial --address 127.0.0.1 --hostname "$name.games.test" --json
    if ! simwren publish --target trial --json >"$TRIAL/$name.json"; then
      echo "First publish failed for $name" >&2
      jq -r '.code | select(type == "string" and test("^[a-z-]{1,32}$"))' "$TRIAL/$name.json" 2>/dev/null
      kill -0 "$gate" || echo "Gate exited"
      kill -0 "$proxy" || echo "Proxy exited"
      exit 1
    fi
  )
done
export CHROME_PATH
CHROME_PATH=$(command -v google-chrome)
cd "$root"
node test/publishing.ts play
# A hosted worker cannot resume its job after reboot. Restart both owners of live state.
kill "$gate"
wait "$gate" || true
unset gate
sudo systemctl restart docker
HOME="$TRIAL/host" simwren-host gate 1 >"$TRIAL/gate.log" 2>&1 &
gate=$!
node test/publishing.ts recover

for name in solo pair; do
  filter="label=org.simwren.hostname=$name.games.test"
  containers=$(docker ps -aq --filter "$filter")
  networks=$(docker network ls -q --filter "$filter")
  [[ -z $containers && -z $networks ]] || { echo "Leftover resources for $name"; exit 1; }
done
