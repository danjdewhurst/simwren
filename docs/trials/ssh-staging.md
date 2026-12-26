# Standalone staging over SSH

On 26 December 2026, [#430](https://github.com/danjdewhurst/simwren/issues/430) ran against an approved disposable Ubuntu 24.04.5 VM with Docker 29.1.3. Both ends used Node 26.15.1 and the npm archive built from `2580978`. The helper ran from a private directory via a temporary wrapper on the SSH account's PATH. The VM had a local Unix Docker socket. The client had Docker installed, but only Node and OpenSSH were on PATH for the game commands.

## Repeat

1. Follow the [target and helper instructions](../deploy.md#stage-a-standalone-candidate) on a dedicated VM. Use a verified host key and private DNS. Install the same archive into a fresh npm starter. Add synthetic files named `.env` and `notes.log` and log a line during project import. Keep the source unchanged between the two builds.
2. Run `deploy --output` into a fresh directory. Compute the SHA-256 digest of the protocol 1 body using the checkout's `bundle` function on its app directory. Run `target stage` from the game. Expect the same digest in the receipt and the full image ID from `docker image inspect`. Compare SHA-256 sums of all regular files under app with those under /app in the image using a disposable container without networking.
3. On the VM, use the installed standalone CLI to run `deploy --image` with that image and port 0. Keep this loopback deployment running through the failure cases. Check its container ID, restart count and health after the trials.
4. Send the helper an unsupported protocol, a truncated body with the complete digest, an empty array with its correct digest and a bundle whose package version differs. Then stage a game using player saves and another whose initialization loops indefinitely. Use synthetic data only.
5. Stop the trial deployment. Remove the trial containers and the three recorded trial images after confirming no other release needs them. Remove temporary tools, working directories, host pin and access grant.

## Observations

The digest matched for the 1,180,310-byte transfer. The image ID matched. All 102 files matched by path and digest. The runtime excluded TypeScript source, the synthetic environment file and the unrelated log. The existing deploy command returned ready.

| Input | Expected and observed code |
| --- | --- |
| Protocol 2 | `protocol` |
| First 21,000 bytes only | `transfer` |
| Empty file list | `bundle` |
| Different SDK version | `protocol` |
| Player saves | `saves` |
| Endless initialization | `startup` after 31.36 seconds including compilation and transfer |

The original container remained healthy with zero restarts. Its health endpoint returned success. No staging container or temporary staging directory remained after the timeout. Cleanup removed the trial deployment, images, helper, temporary files and SSH access. Shared build cache and pre-existing images were left alone.

This trial covered staging and loopback startup. It did not activate a public route or test recovery after the helper loses its connection once the entire body has arrived.
