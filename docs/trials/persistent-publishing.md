# Private publishing with saves

Used a dedicated Ubuntu VM with Docker, a private HTTPS route and synthetic Last Light progress. Two Chrome profiles played through the published link. The first profile restored the light count. No live player data was involved.

| Check | Expected | Observed |
| --- | --- | --- |
| Save and update | Same profile resumes at the saved count | Started at 11, took two and resumed at nine before and after the update. |
| Reject incompatible progress | Failed startup restores the old release and data | Took two more. A candidate accepting only 11 failed with `health`. The previous digest served seven lights. |
| Interrupt after stopping the old writer | No concurrent writers. Boot recovery restores the original release. | Stopped the gate and killed the trial helper before copying. Docker reported one stopped game and none running. Restored the helper and rebooted. The boot ID changed. Both services returned. One healthy game served the old digest, admission was open and the player resumed at seven. |
| Remove and republish | No game remains after removal. The same profile keeps progress. | Status returned `missing`. Three volumes remained. Publishing again issued a link and restored seven. |
| Repeat with flushed file copies | An incompatible candidate cannot replace the new progress | A compatible update restored seven. Took two. The incompatible update failed and the same profile resumed at five. |
| Kill a writer with its lock present | The same container can restart and read progress | Confirmed a nonempty lock, killed the writer with SIGKILL and started it again. Health passed. The player resumed at nine before and after a rejected update. |

The [CI scenario](https://github.com/danjdewhurst/simwren/blob/main/test/publishing.ts) uses one-light moves, repeats the update and removal checks and keeps the returning browser profile. The disposable worker cannot reboot during the job. The interruption between stop and copy requires a separate host trial. Use only synthetic saves and obtain separate approval before removing trial volumes.
