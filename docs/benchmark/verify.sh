#!/bin/bash
# Run from the trusted game's root. Keep diagnostics outside the project.
set -eu
umask 077
case "${1-}" in
  real-time|private|cooperation) ;;
  *) echo "Expected real-time, private or cooperation." >&2; exit 2 ;;
esac
dir=$(cd -- "$(dirname -- "$0")" && pwd)
logs=$(mktemp -d)
echo "Private log directory: $logs" >&2
date -u +%FT%T.%3NZ > "$logs/start"
if timeout -k 5s 40s npm run --silent check > "$logs/check" 2>&1; then
  if timeout -k 5s 45s node "$dir/evaluate.mjs" "$1" > "$logs/out" 2> "$logs/err"; then
    date -u +%FT%T.%3NZ > "$logs/pass"
    echo "Browser and check passed"
    exit 0
  fi
  echo "Browser verification failed. Check the assigned scenario and controls." >&2
else
  echo "Project check failed. Run the check script locally." >&2
fi
date -u +%FT%T.%3NZ > "$logs/fail"
exit 1
