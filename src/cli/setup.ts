import { readFileSync, statSync } from "node:fs";
import { digest } from "./bundle.ts";
import { sdkVersion, type CommandResult } from "./cli.ts";

// The operator supplies the private interface, certificate pair and a lingering systemd user manager.
// Use separate units. Never edit a running web server's configuration or request sudo.
export function setupPlan(alias: string, address: string, host: string, path: string) {
  const stat = statSync(path);
  if (!stat.isFile() || !stat.size || stat.size > 64 * 1024 * 1024) throw Error();
  const archive = readFileSync(path);
  const hash = digest(archive);
  const version = sdkVersion();
  const plan = {
    alias,
    address,
    host,
    version,
    archiveSha256: hash,
    changes: [
      "Install the trusted SDK archive and npm dependencies in ~/.local/share/simwren-publisher",
      "Link ~/.local/bin/simwren-host and write a dedicated Caddyfile in the installation",
      "Enable and start simwren-gate.service on 127.0.0.1:19100 and simwren-proxy.service as the SSH user",
      "Serve https://" +
        host +
        " on " +
        address +
        ":443 using ~/.config/simwren/tls/" +
        host +
        ".crt and .key",
    ],
  };
  // Only validated IPv4, DNS names and hex digests are interpolated in shell commands.
  const preflight = `set -eu
umask 077
set -- $SSH_CONNECTION
[ "$3" = "${address}" ] || exit 14
base="$HOME/.local/share/simwren-publisher"
bin="$HOME/.local/bin/simwren-host"
units="$HOME/.config/systemd/user"
tls="$HOME/.config/simwren/tls/${host}"
case "$HOME" in /*) ;; *) exit 20;; esac
case "$HOME" in *[!a-zA-Z0-9_./-]*) exit 20;; esac
[ -r "$tls.crt" ] && [ -r "$tls.key" ] || exit 20
case "$(command -v simwren-host || true)" in ""|"$bin") ;; *) exit 23;; esac
case ":$PATH:" in *":$HOME/.local/bin:"*) ;; *) exit 26;; esac
node --version >/dev/null
npm --version >/dev/null
systemctl --user show-environment >/dev/null
[ "$(loginctl show-user "$(id -u)" -p Linger --value)" = yes ] || exit 20
checkPort() {
  if systemctl --user is-active --quiet "$1"; then
    [ -d "$base" ] && [ -f "$units/$1" ] || exit 23
  else
    listeners=$(ss -H -ltn "sport = :$2") || exit 27
    [ -z "$listeners" ] || exit 27
  fi
}
checkPort simwren-gate.service 19100
checkPort simwren-proxy.service 443`;
  const script = `${preflight}
mkdir -p "$HOME/.local/share" "$HOME/.local/bin" "$units"
exec 3<"$HOME/.local/share"
flock -n 3 || exit 21
work=$(mktemp -d "$HOME/.local/share/.simwren.XXXXXXXX")
started=""
cleanup() {
  for service in $started; do systemctl --user stop "$service" || true; done
  rm -rf "$work"
}
trap cleanup EXIT
cat >"$work/sdk.tgz"
echo "${hash}  $work/sdk.tgz" | sha256sum -c - >/dev/null || exit 22
cat >"$work/Caddyfile" <<CONFIG
{
 admin off
 auto_https disable_redirects
 servers {
  strict_sni_host on
 }
}
https://${host} {
 bind ${address}
 tls $tls.crt $tls.key
 reverse_proxy 127.0.0.1:19100
}
CONFIG
XDG_CONFIG_HOME="$work" XDG_DATA_HOME="$work" caddy validate --config "$work/Caddyfile" >/dev/null || exit 20
unit() {
  cat <<UNIT
[Unit]
Description=Simwren private publishing $1
[Service]
$3
ExecStart=$2
Restart=on-failure
RestartSec=5
[Install]
WantedBy=default.target
UNIT
}
unit gate "$(command -v node) $bin gate 1" "" >"$work/simwren-gate.service"
unit proxy "$(command -v caddy) run --config $base/Caddyfile" "Environment=XDG_CONFIG_HOME=$base/config XDG_DATA_HOME=$base/data" >"$work/simwren-proxy.service"
helper="$base/node_modules/.bin/simwren-host"
if [ -e "$bin" ] || [ -L "$bin" ]; then
  [ "$(readlink "$bin")" = "$helper" ] || exit 23
fi
for name in simwren-gate.service simwren-proxy.service; do
  file="$units/$name"
  if [ -e "$file" ] || [ -L "$file" ]; then
    [ ! -L "$file" ] && cmp -s "$work/$name" "$file" || exit 23
  elif systemctl --user cat "$name" >/dev/null 2>&1; then
    exit 23
  fi
done
if [ -e "$base" ] || [ -L "$base" ]; then
  [ ! -L "$base" ] && [ "$(cat "$base/archive.sha256")" = "${hash}" ] && cmp -s "$work/Caddyfile" "$base/Caddyfile" || exit 23
else
  mkdir "$work/install"
  npm install --ignore-scripts --no-audit --no-fund --prefix "$work/install" "$work/sdk.tgz" >/dev/null || exit 24
  [ "$("$work/install/node_modules/.bin/simwren" --version)" = '${version}' ] || exit 24
  echo "${hash}" >"$work/install/archive.sha256"
  cp "$work/Caddyfile" "$work/install/"
  mv -T "$work/install" "$base"
fi
[ -L "$bin" ] || ln -s "$helper" "$bin"
for name in simwren-gate.service simwren-proxy.service; do
  [ -f "$units/$name" ] || ln "$work/$name" "$units/$name"
done
systemctl --user daemon-reload
for service in simwren-gate.service simwren-proxy.service; do
  if ! systemctl --user is-active --quiet "$service"; then
    started="$service $started"
    systemctl --user start "$service" || exit 25
  fi
done
# A simple service can be active before its listener binds. Require a trusted HTTPS response.
for attempt in 1 2 3 4 5; do
  if node -e 'fetch("https://${host}/enter",{redirect:"manual",signal:AbortSignal.timeout(3000)}).then(r=>process.exit(r.status===404||r.status===200?0:1),()=>process.exit(1))'; then break; fi
  [ "$attempt" != 5 ] || exit 25
  sleep 1
done
systemctl --user is-active --quiet simwren-gate.service || exit 25
systemctl --user is-active --quiet simwren-proxy.service || exit 25
systemctl --user enable simwren-gate.service simwren-proxy.service || exit 25
started=""`;
  return { plan, archive, preflight, script, approval: digest(Buffer.from(JSON.stringify([plan, script]))) };
}

export function setupError(status: number | null): CommandResult {
  const hint = new Map([
    [14, "Check the registered SSH address."],
    [20, "Check the certificate pair, Caddy validation and systemd user lingering."],
    [21, "Retry when the other setup finishes."],
    [22, "Check the archive and SSH transfer."],
    [23, "Inspect conflicting helper, installation or unit files. Setup will not replace them."],
    [24, "Check npm access and use a matching trusted Simwren archive."],
    [25, "Check the user service logs, host DNS, TLS trust and private port bindings."],
    [26, "Add ~/.local/bin to the non-interactive SSH PATH."],
    [27, "Install ss and reserve ports 443 and 19100. Keep an existing proxy on the manual setup."],
  ]);
  return {
    ok: false,
    code: "setup",
    reason: "Target setup did not finish.",
    nextStep:
      hint.get(status ?? 0) ??
      "Check SSH, Node, npm, systemd and the host prerequisites. Retry with the same archive.",
  };
}
