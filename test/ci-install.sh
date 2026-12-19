#!/usr/bin/env bash
# For fresh hosted workers only. Keep the checkout manifests intact for package tests.
set -euo pipefail
stage=$(mktemp -d .ci-install.XXXXXXXX)
trap 'rm -rf "$stage"' EXIT
cp package-lock.json "$stage/"
node -e '
  const manifest = require("./package.json");
  delete manifest.devDependencies["@biomejs/biome"];
  process.stdout.write(JSON.stringify(manifest));
' > "$stage/package.json"
(cd "$stage" && npm ci --prefer-offline --no-audit --no-fund)
test ! -d "$stage/node_modules/@biomejs/biome"
mv -T "$stage/node_modules" node_modules
