# Private release rollback

Used a dedicated Ubuntu VM, Docker, private HTTPS and two Chrome profiles with synthetic Last Light data.

| Check | Expected | Observed |
| --- | --- | --- |
| List before and after an update | Identify the live digest and local candidates without a link | The first list was empty. After updating, Docker initially omitted the untagged image. Including all project images exposed the previous digest as available. |
| Change the project ID | Refuse a different owner | Received `owner`. Restored the test project ID. |
| Roll back with two players in a match | Keep the match | Received `active` with one playing room. Ended the match in the browser. |
| Select the first version | Restore the original digest at the same URL | Both fields matched the original receipt. Two players joined and saw 11 lights. The second version became available. |
| Remove the unused second image | Mark it unavailable and refuse selection | The list reported `available: false`. Rollback returned `unavailable_image`. |
| Select an older save format | Retain the current game and progress | The first game accepted counts of nine or more. Updated at nine and played to seven. Rollback returned `health`. Status matched the current digest. The returning player saw seven. |
| Close SSH input during rollback | Cancel before commit and retain the current release | Closed input after the journal appeared. Received `cancelled` and confirmed the digest. Retried successfully at the original URL. The returning player kept nine lights. |

The hosted publishing test also routes verification to a different game and checks that the current release survives. Use fresh private receipt files. Remove only approved trial resources.
