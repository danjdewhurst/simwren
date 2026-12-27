# Published game diagnostics

The trial used two simultaneous Last Light containers with separate projects on a private Ubuntu VM. One used a private HTTPS route with two Chrome profiles. The other used the host release command without a route. Both games printed synthetic test data.

| Check | Expected | Observed |
| --- | --- | --- |
| Read before publishing and after removal | No game | Both attempts returned `missing`. |
| Read the routed release by digest | Keep only recognized event names and stages | Saw startup, joins and room closure. No synthetic URL, credential, invite, room ID, input or private view appeared. |
| Request one line | At most one event | Only the room closure appeared. |
| Read the second game | No events from the first | Saw the second game's synthetic resume and startup. The test cookie was absent. The first game had no resume. |
| Request the second digest from the first project | Refuse the selection | Received `conflict`. |

The CLI fixtures also simulate an inaccessible SSH host, failed Docker log reads and unexpected private fields in helper responses. The hosted browser test checks two routed games.
