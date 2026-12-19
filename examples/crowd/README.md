# Crowd cost at 30 Hz

Run `node examples/crowd/benchmark.ts` from the checkout. Run `node --test test/crowd.test.ts` for the short correctness check.

The driver prints machine details and twelve JSON lines. Seed 293 places actors among walls. Each actor pursues one player, slides past obstacles and exchanges damage at close range. Players reverse every eight ticks. Each slot sees live actors within twelve units. This synthetic workload omits path searches, rendering and sockets.

After ten warm-up ticks per size, each trial runs 90 ticks as fast as possible. Step time includes input submission and optional in-memory trace capture. Publish time includes private projection, JSON encoding and UTF-8 byte counts for every player each tick. Each bytes entry is one player's total. Total time uses paired measurements. The driver counts samples over 1000/30 ms and reports nearest-rank percentiles (p99 is the maximum here). These are CPU workload deadlines, not timer jitter. Heap deltas can be negative. GC counts and durations come from Node performance entries and can include collection of earlier allocations.

Outside the timed loop, the driver checks every captured frame with replayTrace and compares final states with capture off and on. It excludes trace export and disk writes.

## Sample run

Linux x64, AMD Ryzen 7 3800X, Node 26.15.1. No trial exceeded 33.33 ms. The table gives total p99 in milliseconds. Scheduling noise and GC affect these short runs. Repeat on the target host before you set capacity.

| Players | Actors | Normal | With capture |
| --- | ---: | ---: | ---: |
| 1 | 128 | 0.04 | 0.48 |
| 1 | 1024 | 0.29 | 2.69 |
| 1 | 4096 | 5.48 | 8.64 |
| 4 | 128 | 0.08 | 0.19 |
| 4 | 1024 | 0.20 | 2.94 |
| 4 | 4096 | 1.78 | 16.59 |
