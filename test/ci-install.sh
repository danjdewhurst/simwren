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
if [[ ${1:-npm} == bun ]]; then
  # Bun checks the root dependencies during migration. Only change the disposable copy.
  (cd "$stage" && node -e '
    const lock = require("./package-lock.json");
    delete lock.packages[""].devDependencies["@biomejs/biome"];
    for (const key of Object.keys(lock.packages)) {
      if (key.startsWith("node_modules/@biomejs/")) delete lock.packages[key];
    }
    require("node:fs").writeFileSync("package-lock.json", JSON.stringify(lock));
  ' && bun install --frozen-lockfile)
else
  (cd "$stage" && npm ci --prefer-offline --no-audit --no-fund)
fi
mv -T "$stage/node_modules" node_modules
