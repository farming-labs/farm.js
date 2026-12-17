# Preload scanning

Run from the repository root with Node 24:

```sh
node benchmarks/preload-scanning/run.mjs
```

The benchmark loads the checked-out `packages/farm/src/preload.ts` and the same
module from baseline commit `5a23cc145da41fd75b7224b1697b9adfdeb7f855`, using native
TypeScript stripping. It does not build packages, edit sources, or depend on stale
`dist` output. An alternative baseline Git revision can be passed as the first
argument; that revision must contain the standalone preload module.

It measures documents with 120, 1,200, and 12,000 list items, including ordinary
stylesheet and modulepreload links. The five cases cover

- no budgeted hints
- HTTP Link-header font hints only
- budgeted HTML image hints at the end of the document
- budgeted HTML font hints in the head
- 200 script preloads and 200 additional modulepreloads with a font budget in the HTTP header

Both variants must produce identical HTML, headers, and warnings, and the expected
budget removals are asserted independently. Each variant warms up for 100 calls.
Seven measured rounds alternate order with 1,000 / 100 / 20 calls per round for
the three document sizes. The JSON output includes every round's elapsed and
process-CPU time per call, revision/source hashes, runtime, hardware, and host load.

The benchmark measures the preload manager in isolation. On an idle host, run it
with the same revision as the working tree to measure noise, then pass the parent
revision to measure the change. Keep the raw JSON from both runs.

The HTML budget counts only links with both a `preload` relation and an `as`
attribute of `image` or `font`. A page with only script hints can skip the tag
walk. Possible matches, including ones in inert content, still go through the
parser. The HTTP Link header keeps its budget in either case.

## Candidate-present tag scanning

The next scanner change replaces three anchored expressions over `html.slice(start)`
with equivalent sticky expressions at `lastIndex = start`. The expressions are local
to one synchronous scan and reset before each match. Recognition stays anchored;
comment/raw-text handling, quoted attributes, tag ends, budgets and output editing
are unchanged. The no-candidate guard still runs before allocating these expressions.
This does not change response buffering, streaming, public APIs, or rendering.

Compare against the immediate pre-change source, not the original no-candidate
optimization's default baseline:

```sh
node benchmarks/preload-scanning/verify.mjs 74551c17b7d609cc88b3dd8b3b43a050e313f5c8
node benchmarks/preload-scanning/run.mjs 74551c17b7d609cc88b3dd8b3b43a050e313f5c8
```

The baseline commit must be available locally. `verify.mjs` compares 600 deterministic
documents in both public HTML-manager entry points across enforce/warn modes, budgets
0/1/2, and three Link-header inputs: 14,400 output comparisons. Cases include mixed
case, quoted attributes, malformed tags, comments, every existing raw-text category,
self-closing SVG, Unicode (including case expansion), and truncated documents.
This proves equivalence for that corpus, not correctness of every legacy parser edge
case. The unit work-count regression fails on the baseline: 1,443 remaining-document
slices instead of only the final output tail. Separate unit cases preserve anchored
recognition and repeated-call behavior.

### Local diagnostic (2026-10-07)

Apple M1, macOS arm64, Node 24.21.0. Three fresh benchmark processes, each using the
seven alternating rounds and correctness checks described above. Median of the three
run-median process-CPU measurements for documents with two HTML image hints:

| HTML bytes | Baseline CPU/call | Candidate CPU/call |
| ---------- | ----------------: | -----------------: |
| 7,448      |         0.0821 ms |          0.0596 ms |
| 72,248     |         0.7704 ms |          0.5436 ms |
| 720,248    |         7.5432 ms |          5.5326 ms |

Candidate-present CPU was lower in all 63 round pairs (three sizes × seven rounds ×
three processes). Wall time was lower in 61/63. This is scanner-only evidence, not
HTTP/SSR latency or a cross-framework score. The shared host was heavily loaded
(one-minute load approximately 18–48); no-candidate/header-only controls were mixed,
and quiet-runner confirmation is required before a release performance claim.

The standalone module, transformed with esbuild `loader: "ts", format: "esm",
minify: true`, grows from 5,293 to 5,319 bytes; gzip from 2,158 to 2,189 bytes. These
are isolated helper sizes, not an application bundle measurement. No browser entry
point or renderer changes are required. Production verification uses the existing
`production-prebuilt-ssr.test.ts` case `enforces final preload budgets after HTML
transforms`, both with and without a plugin, exercising a built Node server, final
HTML/Link budgets, priority selection, cookies and internal-marker cleanup.

## Bounded candidate scan

Candidates can only appear in a `<link>` tag that contains a standalone `preload`
token, so no link that starts after the last token can be budgeted. The scanner now
finds that last token, stops walking tags once a tag starts past it, and case-folds
only the prefix it can reach. A raw-text element that opens before the last token
but closes after it folds the rest of the document on demand, so inert text keeps
its existing handling. Non-candidate links after the bound only contributed position
indexes, and the remaining indexes keep their relative order, so budgets, priority
selection and output editing are unchanged. Documents without a token still return
before any normalization.

This targets the common Farm shape: Farm fonts and the docs handler emit font
preloads in `<head>`, so every page of a font-using app previously walked and
lowercased the entire body. The `head-font-hints` workload measures that shape.
`html-hints` (hints at the end of the body) is the control: its bound is the end of
the document, so it should not change.

```sh
node benchmarks/preload-scanning/verify.mjs <baseline>
node benchmarks/preload-scanning/run.mjs <baseline>
```

`verify.mjs` now includes raw-text fragments whose element closes well past the last
token, for every raw-text category, so the on-demand folding path is compared too.

## Warm PPR shell hits

Start the baseline and candidate production Node servers on separate ports with the same app,
deployment ID and content. From the framework checkout, run:

```sh
node benchmarks/preload-scanning/ppr-hits.mjs http://127.0.0.1:3000 http://127.0.0.1:3001 /docs/installation
```

The script times HTTP dispatch to response headers on keep-alive connections. It rotates the
candidate and two baseline arms through all six orders, warms each six times, and records 30
samples per arm per route. Each request carries a consent cookie. After priming, it checks for
a private PPR hit, identical headings and preload hints across arms, and a stable body hash
within each server. JSON output includes medians, p95s and raw timings.

## Client module preloads

Run `node benchmarks/preload-scanning/client-modules.mjs` from the repository root.
Pass a Git revision to compare against a different baseline. The script reads the generated
server helpers from source and builds a synthetic manifest in memory. It needs no app or build.

Eight components each import 16 shared chunks and one of their own. One document references
each component once. Another repeats the same group 32 times. Both must emit the same ordered
links. Plain HTML, a single eager island and a deferred island serve as controls. The script
also checks byte equality for initial pages and navigations, with and without a page module.

Each implementation warms up for 60 renders per case. The script rotates through all six
orders of the baseline, candidate and a second baseline over 30 rounds of 100 calls each.
JSON includes all samples, the median and p95 of batch means in microseconds per call, source
hashes and host details. Compare the two baselines to gauge noise. This measures only the
server work to generate preload tags.

## Building the client manifest

Run `node benchmarks/preload-scanning/manifest.mjs` from the repository root after installing
dependencies. An optional Git revision selects the baseline. The script bundles both collectors
with the same local utilities. It compares serialized manifests byte for byte before timing.
Each page imports a shared chain directly and through other imports. The entry already loads
the runtime. Split CSS adds one stylesheet per chunk.

On an Apple M1 running macOS arm64 and Node 24.21.0, each case ran for 20 rounds. The order
of the baseline, candidate and second baseline reversed on alternate rounds. Each cell shows
median / p95 batch means in milliseconds per manifest on a shared host.

| Pages / shared chunks | CSS    | Warmups / calls per batch |        Baseline |     Candidate | Baseline control |
| --------------------- | ------ | ------------------------: | --------------: | ------------: | ---------------: |
| 4 / 3                 | Single |                 200 / 200 |   0.019 / 0.030 | 0.019 / 0.031 |    0.017 / 0.032 |
| 4 / 3                 | Split  |                 200 / 200 |   0.018 / 0.032 | 0.015 / 0.029 |    0.011 / 0.033 |
| 180 / 60              | Single |                     5 / 5 |     4.11 / 6.47 |   1.44 / 2.73 |      4.33 / 6.37 |
| 180 / 60              | Split  |                     5 / 5 |     5.76 / 8.65 |   2.93 / 4.59 |      6.04 / 7.61 |
| 750 / 160             | Single |                     3 / 1 |   45.09 / 64.77 | 19.52 / 27.81 |    46.34 / 60.59 |
| 750 / 160             | Split  |                     3 / 1 | 166.47 / 206.07 | 41.18 / 55.09 |  170.83 / 208.63 |

The small cases overlap the same-code controls. This isolates manifest collection from Vite
compilation, disk writes and server rendering. The graph shape and amount of shared CSS
determine how much work a particular build saves.

### Finding runtime chunks in islands builds

Run `node benchmarks/preload-scanning/manifest.mjs 63b3c7ff0` to isolate the runtime lookup
change. The islands cases add six dynamic entries and two renderer modules in a shared chunk
at the end of the bundle. The preceding chunks have ten module IDs each. This exercises both
ways the build finds an import. The cases without runtime modules serve as controls.

On an Apple M1 running macOS arm64 and Node 24.21.0, 20 rounds with the same alternating order
gave these median / p95 batch means in milliseconds per manifest.

| Pages / shared chunks | CSS    | Warmups / calls per batch |      Baseline |     Candidate | Baseline control |
| --------------------- | ------ | ------------------------: | ------------: | ------------: | ---------------: |
| 90 / 18               | Single |                   10 / 10 |   2.40 / 2.62 |   1.00 / 1.04 |      2.44 / 2.58 |
| 90 / 18               | Split  |                   10 / 10 |   2.56 / 2.85 |   1.13 / 1.27 |      2.60 / 2.88 |
| 750 / 160             | Single |                     3 / 1 | 32.06 / 33.07 | 20.27 / 22.55 |    32.19 / 35.48 |
| 750 / 160             | Split  |                     3 / 1 | 43.64 / 50.34 | 31.19 / 33.14 |    43.19 / 47.94 |

Without runtime modules, the 750-page single CSS case measured 12.46 / 13.32 ms for the
baseline, 12.75 / 13.54 ms for the candidate and 12.64 / 13.51 ms for the second baseline.
The benefit depends on where the shared modules land and how many imports the build resolves.
The script checks byte-for-byte equality in every case.
