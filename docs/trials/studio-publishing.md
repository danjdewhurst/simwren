# Private Studio publishing trial

Used two synthetic versions of the two-switch puzzle on a private Ubuntu VM with Docker, Caddy, trusted TLS and the publishing gate. Generated both archives with the checkout export command, which uses the same archive writer as **Export game**. Used two isolated Chrome profiles with software WebGL. A second standalone game ran under a different project ID on an isolated bridge without an HTTPS route. No user projects, links, invitations or credentials are included here.

| Check | Expected | Observed |
| --- | --- | --- |
| Publish the first archive and use a room invite | Both browsers load the same level with its crate | P1 and P2 loaded Switches 1 with one asset and a game canvas |
| Try a truncated archive and an altered runtime | Reject both before switching | Both returned `studio` |
| Stop the trial proxy and update | Fail verification and preserve the previous release | Received `access`. After proxy restart the digest matched and both players joined Switches 1 |
| Retry with the second archive | Keep the complete private URL and change the digest | Both comparisons passed. P1 and P2 loaded Switches 2 |
| Roll back with the current receipt | Restore the original digest and URL | Both matched and a fresh pair joined Switches 1 |
| Remove Studio | Leave the other game running | Removal succeeded. Status returned `missing`. The standalone helper still returned its own logs |

Removed the standalone container and its network. Removed the trial images, services, helper, certificate copies, receipts and temporary SSH grant. Verified no containers or custom networks remained. The pre-existing image remained. The hosted publishing test also exercises both games behind the proxy.
