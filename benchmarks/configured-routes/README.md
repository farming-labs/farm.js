# Production redirect and rewrite lookup

Run `node benchmarks/configured-routes/run.mjs` from the repository root with Node 24.
The optional argument is a baseline Git revision. The default predates the exact index.
The diagnostic compiles the generated production helpers from that revision and the
working tree. It compares both redirect and rewrite results before timing redirect lookup.
Setup measures preparation of both tables after compiling the generated JavaScript.

Each case warms up for one batch, then reverses the order of the baseline, candidate
and second baseline on alternate rounds. The JSON includes all 20 batch means and
their median and p95 in microseconds per call. Batches use 10,000 lookups for one
rule and 2,000 otherwise. Setup batches use 1,000 and 12 calls respectively.
The two largest tables also contain a parameter and a catch-all after seven literals.

## Results

Apple M1, macOS arm64, Node 24.21.0, shared host. Each cell shows median / p95 in
microseconds. This measures a helper. Rendering, network time and JavaScript parsing
are outside the measurement.

| Literal rules and operation |      Baseline |     Candidate | Baseline control |
| --------------------------- | ------------: | ------------: | ---------------: |
| 1 miss                      |   0.31 / 0.70 |   0.31 / 0.70 |      0.32 / 0.62 |
| 16 miss                     |   0.48 / 0.93 |   0.49 / 1.06 |      0.48 / 0.81 |
| 32 miss                     |   0.66 / 0.76 |   0.43 / 0.55 |      0.66 / 0.95 |
| 320 miss                    |   4.50 / 5.01 |   0.59 / 0.72 |      4.79 / 5.52 |
| 320 literal hit             |   4.86 / 5.69 |   0.75 / 0.91 |      4.95 / 5.26 |
| 320 pattern hit             |   1.29 / 1.46 |   1.37 / 1.59 |      1.26 / 1.47 |
| 320 setup                   |     156 / 215 |     187 / 246 |        157 / 208 |
| 1,500 miss                  | 19.74 / 26.18 |   0.63 / 0.73 |    20.09 / 28.23 |
| 1,500 pattern hit           |   1.44 / 4.01 |   2.01 / 4.09 |      1.52 / 3.35 |
| 1,500 setup                 |   842 / 1,018 | 1,107 / 1,378 |      888 / 1,082 |

Small tables keep the linear matcher. In a preliminary sweep an unconditional
index raised the one-rule miss median from 0.30 to 0.49 microseconds. The first
clear miss improvement across the two controls was at 32 rules. The threshold is
a heuristic. An early pattern can cost more when a literal lookup runs first.

The index holds at most one entry per distinct literal source for the lifetime of
the module. Keys preserve decoded segment boundaries. Each entry records how many
earlier patterns must miss before it wins. The measured unminified helpers grew from
2,863 to 3,182 bytes gzipped. No index is sent to the browser.
