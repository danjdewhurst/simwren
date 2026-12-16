# Security policy

## Report a vulnerability

Do not report a vulnerability in a public issue, pull request or discussion. Use GitHub's private [vulnerability report](https://github.com/danjdewhurst/simwren/security/advisories/new) on the **Security** tab of the repository. Choose **Report a vulnerability**.

Include the affected version, the steps to reproduce the problem and its effect. Do not include real player data, invite codes, reconnect tokens, profile keys, traces or saves from a live game. The maintainer handles the report in private and publishes a security advisory with the fix.

## Supported versions

| Version | Security fixes |
| --- | --- |
| Latest 0.x minor release | Yes |
| Older releases | No |

Upgrade to the latest release to get a fix. The [release guide](docs/release.md#version-policy) describes the version policy.

## Scope

Simwren assumes trusted game code and a trusted operator. The [deployment guide](docs/deploy.md) and the [room guide](docs/rooms.md#trust-boundary) describe the trust boundary. A report about a game that runs untrusted code with the operator's permissions is outside this scope unless the documented boundary fails.
