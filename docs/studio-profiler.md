# Studio frame profiler

Run `SIMWREN_PROFILE=1 npm run start:studio` and choose **Playtest** or **Join hosted match**. For an extracted Studio game, run `SIMWREN_PROFILE=1 node start.mjs`. Restart without the variable to disable the profiler. Reload open tabs after each change. The private Docker host never enables it. No new dependencies are required.

Use **Hide profiler** to reach game controls while capture continues. Disconnect freezes the exported player capture. Chart and slider selection preserve the displayed history. Choose **Peak frame** to freeze the longest frame. Click a column or move the slider to inspect another frame. The selected column is white. Each row scales to its own maximum. The menu filters the display only. **Pause** freezes browser collection while the game and server continue. **Resume** continues the history. Exit play to discard it.

**Export JSON** saves the newest 240 completed browser intervals at most, oldest first. Version 1 contains only `version`, `network` (hosted or local) and `frames`. The browser keeps the data in memory and downloads it locally. No names, addresses, commands, state, identifiers or absolute timestamps enter the file.

| Frame field | Measurement |
| --- | --- |
| frameMs | Elapsed time between animation callbacks, from profiler start for the first interval. Background tabs can stall. |
| ticks, stepMs | Count and total elapsed CPU-side step time. Hosted measurements use the browser interval in which each distinct tick snapshot arrived. Skipped snapshots are absent. |
| physicsMs | Portion of step time inside physics advance, excluding rule dispatch. Small durations may round to zero. |
| renderMs, calls | CPU-side time inside Three.js render and total renderer draw calls. An idle interval can have no draws. |
| gpuMs | WebGL 2 elapsed query time in milliseconds, assigned back to the draw interval. Unsupported, pending, disjoint or absent samples show Unavailable (JSON null). The profiler limits outstanding queries to 16. |
| heapMiB | Browser estimate of used JavaScript heap in MiB, or null if unavailable. This can include other contexts. |
| rx, tx | UTF-8 WebSocket payload bytes received and sent, including development timings. Local play has no socket traffic. HTTP and transport headers are excluded. |

The optional third argument to `connect` receives direction and byte count only. The local development host adds numeric step and physics durations to the projected view. Neither game state nor saved projects change.

## Reproduce the checks

After `npm ci` and `npm run build`, set `CHROME_PATH` to a Chrome executable. Run `node test/profile-browser.ts` for local play, filters, peak selection, download and the exported server. Run `node test/profile-load.ts` for the off/on comparison. The Node suite checks physics attribution, snapshot privacy, eviction and delayed GPU results.

Chrome 156 on Linux with SwiftShader, Sunrise Grove at 1280 × 800, recorded a frame of at least 175 ms after a 180 ms main-thread stall. Six synchronous camera fits produced 2,082 draw calls in one interval. Local play reported zero traffic. Holding D in the exported game produced repeated sends and incoming tick snapshots. The browser lacked usable GPU timings in the screenshot.

At 800 × 600, four fresh Playtests ran in off/on/on/off order. Each skipped ten warm-up frames and measured 40 frames. Mean interval per run was 86.01, 117.06, 100.80 and 126.67 ms respectively. Mean interval rose from 106.34 to 108.93 ms (+2.59 ms). Chrome TaskDuration per frame rose from 106.06 to 111.61 ms. Other work shared this host. Run variation exceeded the difference, so these observations do not establish a performance budget.
