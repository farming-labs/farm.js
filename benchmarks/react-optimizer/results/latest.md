# React optimizer benchmark

Farm commit: 9dd982efdf8b87068a3eab302eb92409ba31ece2
Runtime: v24.21.0, darwin 25.2.0 arm64, Apple M1
Browser: Chrome (chrome channel) 158.0.8127.91
Versions: React 19.2.8, React Compiler 1.0.0, Million 3.1.11, Vite 8.3.4
5 trials × 20 measured cycles after 5 warmups.

React, React Compiler, Million auto, Farm AOT passed row output, keyed DOM identity, uncontrolled input, focus, and selection controls.
The Million For variants use documented manual source. Any variant that fails correctness is excluded from timing.

## Main-thread time per action

Every main-thread task from the click through the painted frame, from a Chrome trace: script,
style, layout, paint, and garbage collection.

| action | React p50 | React Compiler p50 | Million auto p50 | Farm AOT p50 | Farm vs React | Farm vs React Compiler | Farm vs Million auto |
| ------ | --------: | -----------------: | ---------------: | -----------: | ------------: | ---------------------: | -------------------: |
| create |   87.04ms |            86.08ms |          86.41ms |      80.81ms |         1.08x |                  1.07x |                1.07x |
| update |   20.84ms |            21.09ms |          20.51ms |      14.87ms |         1.40x |                  1.42x |                1.38x |
| select |   14.52ms |            14.42ms |          14.22ms |       8.90ms |         1.63x |                  1.62x |                1.60x |
| swap   |   86.75ms |            86.48ms |          86.23ms |      11.41ms |         7.60x |                  7.58x |                7.56x |
| append |   27.74ms |            27.36ms |          27.49ms |      18.46ms |         1.50x |                  1.48x |                1.49x |
| remove |   29.05ms |            28.48ms |          28.47ms |      22.59ms |         1.29x |                  1.26x |                1.26x |
| clear  |   15.81ms |            14.21ms |          16.87ms |       9.30ms |         1.70x |                  1.53x |                1.81x |

Not timed after failing correctness: Million For, Million For + block.

## Main-thread time outside rendering

The same windows without Chrome's rendering events (UpdateLayoutTree, Layout, PrePaint, Paint,
Layerize, Commit): the framework's update, its DOM writes, garbage collection, and about 0.5 ms
of harness overhead per action.

| action | React p50 | React Compiler p50 | Million auto p50 | Farm AOT p50 | Farm vs React | Farm vs React Compiler | Farm vs Million auto |
| ------ | --------: | -----------------: | ---------------: | -----------: | ------------: | ---------------------: | -------------------: |
| create |   21.16ms |            21.28ms |          21.06ms |      14.21ms |         1.49x |                  1.50x |                1.48x |
| update |    9.89ms |            10.33ms |           9.92ms |       3.98ms |         2.49x |                  2.60x |                2.49x |
| select |    8.14ms |             8.15ms |           7.88ms |       2.76ms |         2.94x |                  2.95x |                2.85x |
| swap   |   24.67ms |            23.85ms |          24.47ms |       3.23ms |         7.64x |                  7.39x |                7.58x |
| append |   12.85ms |            12.84ms |          12.40ms |       4.26ms |         3.02x |                  3.02x |                2.91x |
| remove |   11.42ms |            11.20ms |          11.32ms |       5.42ms |         2.11x |                  2.07x |                2.09x |
| clear  |   14.66ms |            13.07ms |          15.63ms |       8.15ms |         1.80x |                  1.60x |                1.92x |

Not timed after failing correctness: Million For, Million For + block.

## Per variant

| variant             | main thread/cycle p50 | main thread/cycle p95 | heap after GC p50 |  JS gzip | JS Brotli |
| ------------------- | --------------------: | --------------------: | ----------------: | -------: | --------: |
| React               |              301.69ms |              391.49ms |        3350.4 KiB | 59.4 KiB |  51.2 KiB |
| React Compiler      |              296.92ms |              396.22ms |        3361.6 KiB | 60.0 KiB |  51.6 KiB |
| Million auto        |              292.80ms |              347.29ms |        3611.0 KiB | 66.3 KiB |  56.6 KiB |
| Million For         |    correctness failed |    correctness failed |               n/a | 64.7 KiB |  55.2 KiB |
| Million For + block |    correctness failed |    correctness failed |               n/a | 66.0 KiB |  56.4 KiB |
| Farm AOT            |              170.46ms |              215.61ms |        2434.8 KiB | 74.1 KiB |  64.5 KiB |

Main thread per cycle as a multiple of Farm's: React 1.77x, React Compiler 1.74x, Million auto 1.72x.
Million For correctness failure: Million For failed correctness after remove: keyed DOM identity changed.
Million For + block correctness failure: page.evaluate: Error: No DOM mutation observed for create.
at eval (eval at evaluate (:290:30), <anonymous>:11:25)
Browser error: TypeError: f is not a function
at u1 (http://127.0.0.1:46744/assets/index-CX03o8eN.js:9:45964)
at Object.v1 [as block] (http://127.0.0.1:46744/assets/index-CX03o8eN.js:9:51198)
at Vs (http://127.0.0.1:46744/assets/index-CX03o8eN.js:11:1521)
at gd (http://127.0.0.1:46744/assets/index-CX03o8eN.js:11:876)
at ic (http://127.0.0.1:46744/assets/index-CX03o8eN.js:8:47815)
at Oc (http://127.0.0.1:46744/assets/index-CX03o8eN.js:8:70487)
at Jv (http://127.0.0.1:46744/assets/index-CX03o8eN.js:8:67888)
at ao (http://127.0.0.1:46744/assets/index-CX03o8eN.js:8:83250)
at Ro (http://127.0.0.1:46744/assets/index-CX03o8eN.js:8:116475)
at Ry (http://127.0.0.1:46744/assets/index-CX03o8eN.js:8:115535)

A ratio above 1.00x means Farm spent less time on that action.
Raw per-action and per-trial samples are stored in latest.json.
