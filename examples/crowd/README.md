# Crowd cost at 30 Hz

Run `node examples/crowd/benchmark.ts` from the checkout. Run `node --test test/crowd.test.ts` for the short correctness check.

The driver prints machine details and twelve JSON lines. Seed 293 places actors among walls. Each actor pursues one player, slides past obstacles and exchanges damage at close range. Players reverse every eight ticks. Each slot sees live actors within twelve units. This synthetic workload omits path searches, rendering and sockets.

After ten warm-up ticks per size, each trial runs 90 ticks as fast as possible. Step time includes input submission and optional in-memory trace capture. Publish time includes private projection, JSON encoding and UTF-8 byte counts for every player each tick. Each bytes entry is one player's total. Total time uses paired measurements. The driver counts samples over 1000/30 ms and reports nearest-rank percentiles (p99 is the maximum here). The live array records active actors after each tick outside the paired timers. Actors return at the map edge one tick after their eighth attack. These are elapsed workload deadlines, not timer jitter. Heap deltas can be negative. GC counts and durations use Node performance entries clipped to the trial interval and can include collection of earlier allocations.

Outside the timed loop, the driver checks every captured frame with replayTrace and compares final states with capture off and on. It excludes trace export and disk writes.

## Sample run

Linux x64, AMD Ryzen 7 3800X, Node 26.15.1. 0 of 1,080 measured ticks exceeded 33.33 ms. The table gives total p99 in milliseconds. Scheduling noise and GC affect these short runs. Repeat on the target host before you set capacity.

| Players | Initial actors | Active at end | Normal | With capture |
| --- | ---: | ---: | ---: | ---: |
| 1 | 128 | 122 | 0.40 | 4.00 |
| 1 | 1024 | 977 | 0.22 | 17.58 |
| 1 | 4096 | 3884 | 0.92 | 18.85 |
| 4 | 128 | 124 | 0.41 | 6.23 |
| 4 | 1024 | 1004 | 0.76 | 7.79 |
| 4 | 4096 | 4022 | 1.98 | 24.39 |
