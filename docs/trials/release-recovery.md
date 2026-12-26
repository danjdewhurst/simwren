# Release ownership and reboot trial

On 26 December 2026, the [#431](https://github.com/danjdewhurst/simwren/issues/431) trial used a dedicated Linux VM with Docker 29.1.3 and Node 26.15.1. The operator approved temporary access, containers, reboot and cleanup. Use synthetic games on an isolated host. A reboot interrupts every service on it.

1. Follow the [host instructions](../deploy.md#manage-releases-on-a-prepared-host). Build a fresh npm starter and use the same runtime bundle with four distinct project IDs and test names. Invoke each helper operation in a new process.
2. Release A. Submit another project for A's hostname and A's ID for another hostname. Expect refusal before building. The helper returned `owner` and `exists` respectively.
3. Race releases B and C. One succeeded and the other returned `busy`. Retrying the loser filled the third slot. Request D without sending a bundle. The helper returned `capacity`. Docker inspection showed three separate networks, three distinct fixed loopback ports and the documented CPU, memory and process limits.
4. Drain A. Connect WebSocket clients to the recorded ports using the corresponding Host and HTTPS Origin. Send a create request and acknowledge each seat. A refused creation with close code 4011. B admitted four rooms and rejected a fifth with 4010. Its status showed four waiting rooms before reboot.
5. Record URLs, digests, ports, container IDs, networks, image IDs and admission flags. Reboot the VM and confirm its boot ID changed. After Docker reported all three healthy, every recorded value matched. Room counts were zero. A again rejected creation with 4011 and B accepted four new rooms. A different owner still received `owner`. Reopen A and restart its container. Its status stayed open.
6. Remove only the trial containers, networks, images, working directories and temporary access. Leave unrelated images and cache intact.

This tests stable origin configuration and loopback admission. HTTPS routing and access control are separate checks in [#432](https://github.com/danjdewhurst/simwren/issues/432).
