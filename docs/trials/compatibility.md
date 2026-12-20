# Standalone compatibility after maintenance

On 2026-12-19, [#249](https://github.com/danjdewhurst/simwren/issues/249) checked a clean archive of [9e4d58a](https://github.com/danjdewhurst/simwren/commit/9e4d58aec2f2e788901fe6945726584f47a714bc). The local build retained the registry candidate's version, `0.2.0-rc.1`. No package was published. The archive SHA-256 was `7a5cf1acf4325400e8f71c5c0987456206bacb2e5bf2c25a0ae18748170256cd`.

Ubuntu 24.04.5 LTS, x86-64, Node 26.15.1 and npm 11.16.0. The browser checks used cached headless Chromium 160.0.8195.19 for Emberstead and 141.0.7390.37 for Rye & Hearth.

## Results

| Consumer | Local archive result | Comparison |
| --- | --- | --- |
| Last Light | Both default and responsive starters built, passed the CLI check and repeated a slot 0 win. Both traces replayed all seven ticks. | Fresh projects from the packed CLI. |
| [Emberstead](emberstead.md) | Seven tests passed. Bots won with HP 10 and shelter 3. Replay verified 18 turns. In both browser runs Sage reclaimed the same seat. Both players saw the same day 2 camp at turn 7 and kept their wins after restart. | Matches the candidate, including the delayed observer check. |
| [Switchback Race](race.md) | Seven tests passed. Steady beat Boost at 0 and 75 ms delay each way. Replays verified 141 and 144 ticks. The 200 mirrored races gave Steady 114 wins and Boost 86. Each seat won 100. No draws or timeouts. | Matches the corrected baseline, including the mean of 140.43 ticks. |
| [Rye & Hearth](bakery.md) | Three Node tests passed. At 100 and 1,000 villagers, a tick 50 save restored mid-job and matched uninterrupted play through tick 100. All 200 browser samples agreed. | Both queues ended at `[4,8,8,8]` with 36 bread and respectively 76 and 1,572 grain, as before. |

## Regressions and limits

No functional regression appeared in these checks. Emberstead reopened a disk checkpoint for comparison. The live room kept its state in memory while Sage disconnected. The other player stayed online. No seat credentials were restored after restart. Live timings varied. In the delayed race the harness excluded one outstanding Steady command instead of one Boost command. Boost finished in 7.164 s versus 7.180 s. Neither the order nor the replay result changed. A second clean run of the commands below produced the same archive hash and passed all checks. Boost finished in 7.172 s at the same delay. These runs establish no performance guarantee.

This check covers the local archive on one Linux host. It does not repeat the registry upgrade or measure author time. Physical Android checks remain in [#149](https://github.com/danjdewhurst/simwren/issues/149). The desktop and phone trial behind a production TLS proxy remains in [#215](https://github.com/danjdewhurst/simwren/issues/215).

## Reproduce

Start in the engine checkout with the revision available. Use a fresh temporary directory outside the checkout. Keep traces private.

<!-- guide: manual -->
```sh
set -eu
root=$(mktemp -d)
mkdir "$root/source"
git archive 9e4d58aec2f2e788901fe6945726584f47a714bc | tar -xC "$root/source"
cd "$root"
(cd source && npm ci --no-audit --no-fund && npm pack --pack-destination .. --silent)
archive="$root/simwren-0.2.0-rc.1.tgz"
sha256sum "$archive"
tar -xzf "$archive"
mkdir author
(cd author && npm init -y && npm install --ignore-scripts --save-exact "$archive" &&
  node_modules/.bin/simwren create starter)
author/node_modules/.bin/simwren create responsive --layout responsive
git clone https://github.com/danjdewhurst/emberstead.git
git -C emberstead checkout --detach a77eb1229c555d0a2808a36a941f7e146131b9f6
git -C emberstead apply --index --unidiff-zero ../source/docs/trials/emberstead.patch
for game in race bakery; do
  git init -q "$game"
  git -C "$game" apply --index "../source/docs/trials/$game.patch"
done
test "$(git -C emberstead write-tree)" = bb2e01ea634a42eb2dc12522b78d7b6d01aa7022
test "$(git -C race write-tree)" = fb5975221e462fc749d61e0497e48b718f8dcdc1
test "$(git -C bakery write-tree)" = d4ce43f81929fcfd44e358c84262e47c8a3e4b9e
```

Continue in the same shell. Install the tarball explicitly even if the generated manifest already names a local directory. For each game installation, the lockfile integrity matched the archive and the installed SDK matched its extracted files. If Chromium is absent, install the browser for each project's Playwright version first.

<!-- guide: manual -->
```sh
for game in author/starter responsive emberstead race bakery; do
  (
    cd "$game"
    npm install --ignore-scripts --save-exact "$archive"
    case "$game" in emberstead|bakery) npm ci --ignore-scripts ;; esac
    npm ls simwren
    test "$(node -p "require('./package-lock.json').packages['node_modules/simwren'].integrity")" = \
      "sha512-$(openssl dgst -sha512 -binary "$archive" | openssl base64 -A)"
    diff -qr "$root/package" node_modules/simwren
  )
done
for game in author/starter responsive emberstead; do
  (
    cd "$game"
    if test "$game" = emberstead; then npm test; else npm run build; fi
    npm run check
    npm run --silent playtest -- --record trace.json
    node_modules/.bin/simwren replay trace.json --json
  )
done
(cd emberstead && npm run test:browser && DELAY_SAGE=1 npm run test:browser)
(cd race && npm run check)
(cd bakery && AFTER=211-after.png npm test && npm run --silent playtest && npm run check)
```

## 0.2.0 release check

On 2026-12-20, the local 0.2.0 package at [96d5395](https://github.com/danjdewhurst/simwren/commit/96d53953e286c386937cbb38061c296fbec7fb0b) passed the same five consumer checks on Linux with Node 26.15.1. To repeat them, use `96d5395` instead of `9e4d58a` in the procedure above and set the archive name to `simwren-0.2.0.tgz`. Each lockfile matched the trial archive and each installed SDK matched its extracted files.

- Both Last Light layouts repeated a slot 0 win and replayed seven ticks.
- Emberstead passed seven tests and replayed 18 turns. In both browser runs, Sage rejoined the live room while Rowan stayed online. Both clients matched the reopened turn 7 checkpoint. Only wins persisted across the host restart.
- Switchback Race passed seven tests. Live replays verified 141 ticks at zero delay and 144 at 75 ms each way. Across 200 races, Steady won 114 and Boost won 86. Each seat won 100.
- Rye & Hearth passed three tests and both browser workloads. After the tick 50 restore, both populations ended with 36 bread and the same queues as before. The 100 and 1,000 villager runs ended with 76 and 1,572 grain respectively.

The trial archive had SHA-256 `afe41547ce08118756c0f00ac0b95b05b591f6f8b864d48378ef4283aa2a78ac`. Clean release tests on Node 24.24.0 and 26.15.1 produced the same 253-file package with SHA-256 `73d68a5c4c74c6782e86223e91ff95c2e3ce3a09aa439ecd44100103dc810f47`. File contents matched. Only the trial archive had executable bits on both CLI scripts. The tests installed local archives, so registry verification remains separate.

All three PostgreSQL integration tests passed with PostgreSQL 17.12 and `pg@8.23.1` on Node 26.15.1 in a disposable database.
