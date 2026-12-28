# Client chunking benchmark

This benchmark measures how a large app's production client build splits into chunks, how many
`<link rel="modulepreload">` tags each page gets, how much JavaScript each route downloads, and
how fast pages load and hydrate over HTTP/1.1. A docs site ported from Next.js (about 1,100 MDX
pages) built into 2,276 client chunks with a median of 3.4 KB, and each page listed about 585
modulepreload links. Over HTTP/1.1 the browser fetches six at a time, so page loads were two to
seven times slower than on Next.js.

## Fixture

`fixture.mjs` generates a deterministic React app (seeded PRNG) and links the given
`@farm.js/core`, `@farm.js/cli`, React and React DOM into it:

- 337 page routes: a home page and 12 sections of 28 docs pages. Each page renders three to six
  shared client components, mostly from its own section, so it hydrates as a whole.
- 120 client components (`"use client"`), each with a counter button. They import ui-kit
  widgets and icon-kit icons. A few import `chart-kit` statically. Every seventh renders a
  `CodeBlock` with `React.lazy`, which imports `highlight-kit` dynamically. Every sixth imports a
  stylesheet shared with one other component, which leaves a CSS-only chunk in the bundle graph.
- `ui-kit`: 260 ES modules shaped like a component library, each importing a few lower-level
  modules of the same package, behind a side-effect-free barrel. `icon-kit`: 600 icon modules
  behind a barrel.
- A root layout with a hydrating client header and a navigation list.

Left to automatic chunking, Rolldown emits one chunk per distinct set of entries that reach a
module, so this app builds into about 630 chunks. Most are under 2 KB, and a route's static
closure is 20 to 90 chunks.

`analyze.mjs` reads a build's public client output and the client preload manifest. It counts the
chunks and their sizes, and walks each route's static imports in the emitted JS (the entry, then
the page's chunk) to get the route's static JS (gzip level 9 per file). It also checks the
manifest against that closure: preloads outside it, closure chunks not preloaded, and preloaded
files that do not exist.

The original app (`apps/docs` in assistant-ui/assistant-ui) has no Farm port upstream; its
branches were checked on 2026-11-14. Porting a 1,100-page Next.js docs site was out of scope, so
the fixture stands in for it. It reproduces the same mechanism at a smaller scale: hundreds of
sub-2 KB chunks, dozens of preloads per page, and a preloaded stylesheet-only chunk that 404s.

## Run

Build `@farm.js/core` and `@farm.js/cli` in this checkout and in a baseline checkout (for
example a `git worktree` of `main` after `pnpm install` and
`pnpm --filter "@farm.js/cli..." build`), then:

```sh
node benchmarks/client-chunking/run.mjs --baseline ../farm-main --app-groups --out result.json
```

`--baseline-core` and `--baseline-cli` take the two package directories instead of a checkout.
The CLI loads the `@farm.js/core` it resolves from its own directory, so a baseline CLI must resolve
the baseline core. Without a baseline both builds use this checkout. Other options: `--runs`
(default 10), `--warmups` (default 2), `--profiles` (default `desktop,mobile`), `--skip-load`
(builds and the correctness check only), `--keep` to leave the generated apps in place,
`--islands` to build every variant in islands mode (`serverComponents: { mode: "islands" }`), and
`--channel` to run an installed browser through Playwright (`--channel chrome`).

In islands mode the pages and the root layout stay on the server and each client component
hydrates as an island. A route's static JS is then the entry's static imports, the renderer (React
DOM and the islands runtime), and the chunks of the client components its page and the root layout
render.

The script:

1. Builds the fixture with `farm build --preset node-server` using the baseline (`before`) and
   this checkout (`after`). `--app-groups` adds `after-app-groups`, this checkout with the
   `codeSplitting` groups from the original report set in the app's `vite` config (React at
   priority 30, `node_modules` shared by two or more entries, and any module shared by two or more
   entries, each capped at 500 KB).
2. Analyzes every build and compares each route's static JS against `before`.
3. Starts each build with `farm start`, plus a second server of the `before` build as an A/A
   control.
4. Checks correctness on five routes (home, the two timed routes, a route with `chart-kit`,
   a route with the lazy `CodeBlock`): the same `main` text in every variant, the lazy block
   rendered, a counter that increments after hydration, and no console errors or failed requests.
5. Times page loads in Chromium (Playwright) over HTTP/1.1 against the `farm start` servers. It
   times two routes: the one with the most preloads in `before`, and the one at the median. Each
   sample uses a new browser context with the cache disabled. Profiles are applied through the
   DevTools protocol: `desktop` is 40 ms RTT, 10 Mbps and no CPU slowdown; `mobile` is 150 ms
   RTT, 1.6 Mbps down, 750 Kbps up and a 4x CPU slowdown. Every round runs each profile, route and
   variant once and rotates which variant goes first, so all variants share the host's load. The
   first `--warmups` rounds are discarded.

Each page-load sample records DOMContentLoaded and load (navigation timing), LCP, the time the
first counter button has hydrated (React has attached its props to it), total blocking time (long
tasks between first contentful paint and the later of load and hydration), JS request count and
JS transfer bytes. The report gives the median, p95, minimum and maximum of each, the host's load
average before and after, and the HTTP protocol the pages used.

DOMContentLoaded waits for the client entry and its static imports only. The page's own chunks
load from a dynamic import, so the hydration time is the measure of a page becoming interactive.

## Results in islands mode (2026-12-19)

macOS 26.2 on an Apple M1 (8 cores), Node 24.21.0, Google Chrome 159 through Playwright
(`--channel chrome`), on 2026-12-19. Other sessions shared the machine (load average 4 to 5.5).
Baseline: `main` at 626caa621. `--islands`, 2 warmup rounds and 8 measured rounds per variant,
profile and route. The raw report is in `results/2026-12-19-macos-m1-islands.json`. `before` copies
shared chunks under 32 KB into each reader; `after` also merges the modules islands share into one
chunk per set of routes that load them (RFC 0020), and copies what it leaves.

- In islands mode every island chunk carried its own copy of the modules it shares with the other
  islands of its route, so a route downloaded the same code several times. Merging stores it once:
  336 of 337 routes download less JavaScript, median -109.6 KB gzip (293.1 KB to 182.0 KB). The home
  page, which renders one island beside the header, grows 3.8 KB (2.4%): the same modules, in a
  merged chunk that compresses slightly worse than its copies.
- Each route preloads 3 more script files at the median (13 to 16, 16 to 19 at the maximum): the
  merged chunks. This fixture assigns components to pages at random, so most islands share code
  with a different set of routes; apps whose islands render together on the same routes (layout
  islands, a docs page's widgets) merge more.
- Hydration is 16% to 24% faster: mobile 2,096 ms to 1,589 ms on the heaviest route and 1,873 ms to
  1,513 ms on the median route, with the A/A server within 40 ms of `before`. DCL and LCP are within
  the A/A spread.
- The whole `chunks/` output shrinks from 23.5 MB to 4.2 MB, and the client build is about 0.8 s
  faster (2.6 s to 1.8 s, three builds each), since it writes far fewer copies.

#### Build output

| Variant | Chunks | Median chunk | Under 2 KB | `chunks/` size (gzip) | Preloads per route (median / p95 / max) | Route static JS gzip (median / p95 / max) |
| ------- | -----: | -----------: | ---------: | --------------------: | --------------------------------------: | ----------------------------------------: |
| before  |    138 |     192.9 KB |          5 |      23.5 MB (5.2 MB) |                            13 / 15 / 16 |            293.1 KB / 368.9 KB / 405.0 KB |
| after   |    142 |      22.8 KB |          9 |       4.2 MB (1.1 MB) |                            16 / 18 / 19 |            182.0 KB / 204.8 KB / 221.5 KB |

#### Page loads

Protocols: http/1.1. Median (p95) in ms; spread is min to max of hydration.

| Profile | Route         | Variant   |       DCL |       LCP |   TBT |    Hydrated | Hydrated min to max | JS requests | JS transfer |
| ------- | ------------- | --------- | --------: | --------: | ----: | ----------: | ------------------: | ----------: | ----------: |
| desktop | /docs/s10/p12 | before    | 143 (149) | 116 (129) | 0 (0) |   391 (404) |          386 to 407 |          17 |    367.6 KB |
| desktop | /docs/s10/p12 | after     | 140 (145) | 120 (139) | 0 (0) |   308 (311) |          306 to 312 |          20 |    210.7 KB |
| desktop | /docs/s10/p12 | before-aa | 140 (146) | 126 (139) | 0 (0) |   388 (391) |          387 to 392 |          17 |    367.6 KB |
| desktop | /docs/s5/p11  | before    | 140 (142) | 114 (128) | 0 (0) |   370 (386) |          368 to 392 |          13 |    268.1 KB |
| desktop | /docs/s5/p11  | after     | 143 (143) | 112 (119) | 0 (0) |   311 (324) |          308 to 329 |          16 |    193.5 KB |
| desktop | /docs/s5/p11  | before-aa | 141 (143) | 112 (133) | 0 (0) |   370 (371) |          368 to 371 |          13 |    268.1 KB |
| mobile  | /docs/s10/p12 | before    | 511 (527) | 404 (412) | 0 (0) | 2096 (2142) |        2090 to 2143 |          17 |    367.6 KB |
| mobile  | /docs/s10/p12 | after     | 519 (527) | 406 (419) | 0 (0) | 1589 (1611) |        1574 to 1618 |          20 |    210.7 KB |
| mobile  | /docs/s10/p12 | before-aa | 522 (529) | 406 (425) | 0 (0) | 2135 (2142) |        2114 to 2142 |          17 |    367.6 KB |
| mobile  | /docs/s5/p11  | before    | 514 (528) | 400 (412) | 0 (0) | 1873 (1889) |        1866 to 1894 |          13 |    268.1 KB |
| mobile  | /docs/s5/p11  | after     | 512 (524) | 396 (400) | 0 (0) | 1513 (1541) |        1492 to 1543 |          16 |    193.5 KB |
| mobile  | /docs/s5/p11  | before-aa | 512 (520) | 394 (404) | 0 (0) | 1872 (1879) |        1865 to 1880 |          13 |    268.1 KB |

#### The 32 KB copy beside merging

The merge leaves some shared modules to automatic chunking: modules only lazy imports or the
entry reach, and shared code that would form the same chunk either way. Built without the copy when
merging applies (same fixture, `--islands`, static analysis only), a route preloads 67 script files
at the median (85 at p95, 98 at most) instead of 16, and downloads 15.0 KB more gzip at the median
(197.1 KB against 182.0 KB), since each leftover becomes a file of its own. The copy stays.

#### Correctness

All five routes render the same `main` text and the lazy block in every variant, the counter
increments after hydration, and no variant logs a console error or fails a request.

## Results

macOS 26.2 on an Apple M1 (8 cores), Node 24.21.0, Google Chrome 158 through Playwright, on
2026-11-28. Other work shared the machine (load average 2 to 4 during the page loads). Baseline:
`main` at f214e8b6b, which copied shared chunks under 4 KB. 2 warmup rounds and 8 measured rounds
per variant, profile and route. The raw report is in `results/2026-11-28-macos-m1-32kb.json`.
`before` copies shared chunks under 4 KB; `after` copies them under 32 KB, the current default
(see [Default chunking](#default-chunking)).

- Each route preloads 6 script files at the median instead of 12 (8 instead of 17 on the heaviest
  route). All 337 routes download less JavaScript: median -7.4 KB gzip, none larger.
- Hydration is 5% to 12% faster: mobile 1,373 ms to 1,208 ms on the heaviest route and 1,224 ms
  to 1,148 ms on the median route, with the A/A server within 3 ms of `before`. LCP is within the
  A/A spread.
- DOMContentLoaded is unchanged on desktop's heaviest route and earlier everywhere else (mobile,
  heaviest route: 1,292 ms to 1,127 ms). A small app's entry now holds its own code; Rolldown's
  runtime chunk, which it imports, is preloaded at the entry's priority.
- The whole `chunks/` output grows from 18.0 MB to 35.0 MB.

#### Build output

| Variant | Chunks | Median chunk | Under 2 KB | `chunks/` size (gzip) | Preloads per route (median / p95 / max) | Route static JS gzip (median / p95 / max) |
| ------- | -----: | -----------: | ---------: | --------------------: | --------------------------------------: | ----------------------------------------: |
| before  |    367 |      47.7 KB |          4 |      18.0 MB (4.3 MB) |                            12 / 15 / 17 |            167.0 KB / 182.5 KB / 199.4 KB |
| after   |    347 |     105.7 KB |          4 |      35.0 MB (8.0 MB) |                               6 / 7 / 8 |            159.5 KB / 169.2 KB / 179.0 KB |

#### Page loads

Protocols: http/1.1. Median (p95) in ms; spread is min to max of hydration.

| Profile | Route       | Variant   |         DCL |       LCP |   TBT |    Hydrated | Hydrated min to max | JS requests | JS transfer |
| ------- | ----------- | --------- | ----------: | --------: | ----: | ----------: | ------------------: | ----------: | ----------: |
| desktop | /docs/s0/p4 | before    |   224 (227) | 108 (115) | 0 (0) |   271 (273) |          266 to 273 |          18 |    171.8 KB |
| desktop | /docs/s0/p4 | after     |   224 (228) | 112 (119) | 0 (0) |   243 (249) |          238 to 253 |           8 |    147.6 KB |
| desktop | /docs/s0/p4 | before-aa |   223 (228) | 108 (115) | 0 (0) |   271 (275) |          267 to 276 |          18 |    171.8 KB |
| desktop | /docs/s7/p9 | before    |   227 (237) | 112 (116) | 0 (0) |   246 (266) |          238 to 272 |          13 |    148.5 KB |
| desktop | /docs/s7/p9 | after     |   214 (221) | 112 (119) | 0 (0) |   233 (240) |          230 to 242 |           7 |    139.2 KB |
| desktop | /docs/s7/p9 | before-aa |   226 (231) | 110 (115) | 0 (0) |   243 (248) |          239 to 250 |          13 |    148.5 KB |
| mobile  | /docs/s0/p4 | before    | 1292 (1301) | 392 (404) | 0 (0) | 1373 (1387) |        1369 to 1389 |          18 |    171.8 KB |
| mobile  | /docs/s0/p4 | after     | 1127 (1136) | 388 (400) | 0 (0) | 1208 (1221) |        1200 to 1222 |           8 |    147.6 KB |
| mobile  | /docs/s0/p4 | before-aa | 1294 (1305) | 390 (399) | 0 (0) | 1372 (1395) |        1368 to 1401 |          18 |    171.8 KB |
| mobile  | /docs/s7/p9 | before    | 1149 (1158) | 388 (400) | 0 (0) | 1224 (1236) |        1218 to 1238 |          13 |    148.5 KB |
| mobile  | /docs/s7/p9 | after     | 1075 (1096) | 388 (404) | 0 (2) | 1148 (1180) |        1144 to 1187 |           7 |    139.2 KB |
| mobile  | /docs/s7/p9 | before-aa | 1150 (1156) | 388 (403) | 0 (0) | 1225 (1232) |        1220 to 1233 |          13 |    148.5 KB |

#### Correctness

All five routes render the same `main` text and the lazy block in every variant, the counter
increments after hydration, and no variant logs a console error or fails a request.

## Results with a 4 KB limit (2026-11-28)

These results measured the first default, copying shared chunks under 4 KB, against automatic
chunking.

macOS 26.2 on an Apple M1 (8 cores), Node 24.21.0, Google Chrome 158 through Playwright, on
2026-11-28. Other builds and test runs shared the machine (load average about 11 to 13).
Baseline: `main` at cfb58e14c. 2 warmup rounds and 8 measured rounds per variant, profile and
route. The raw report is in `results/2026-11-28-macos-m1.json`. `before` is `main`; `after` copies
shared chunks under 4 KB into the chunks that read them (see [Default chunking](#default-chunking)).

- Each route loads 12 script files at the median instead of 62 (16 instead of 92 on the heaviest
  route). All 337 routes download less JavaScript: median -22.2 KB gzip, none larger.
- Hydration is 47% to 68% faster: mobile 3,108 ms to 1,350 ms on the heaviest route and 2,286 ms
  to 1,210 ms on the median route. LCP is unchanged.
- DOMContentLoaded is within the A/A spread on the median route (+6 ms desktop, +3 ms mobile) and
  later on the heaviest route (+24 ms desktop, +126 ms mobile). Strict execution order, which
  copying turns on, leaves the entry a stub that runs the chunk holding its code. That chunk and
  Rolldown's runtime are preloaded at the entry's priority; the entry's other static imports and
  the page's chunks stay low priority and share the six HTTP/1.1 connections.
- The whole `chunks/` output grows from 0.98 MB to 18.9 MB, since a shared module is copied into
  every chunk that reads it. A page downloads only its own copies.

#### Build output

| Variant | Chunks | Median chunk | Under 2 KB | `chunks/` size (gzip) | Preloads per route (median / p95 / max) | Route static JS gzip (median / p95 / max) |
| ------- | -----: | -----------: | ---------: | --------------------: | --------------------------------------: | ----------------------------------------: |
| before  |    630 |       0.8 KB |        562 |     0.98 MB (0.41 MB) |                            62 / 79 / 92 |            189.9 KB / 206.5 KB / 219.9 KB |
| after   |    367 |      47.7 KB |          4 |      18.9 MB (4.5 MB) |                            12 / 15 / 17 |            167.0 KB / 182.6 KB / 199.4 KB |

#### Page loads

Protocols: http/1.1. Median (p95) in ms; spread is min to max of hydration.

| Profile | Route        | Variant   |         DCL |       LCP |   TBT |    Hydrated | Hydrated min to max | JS requests | JS transfer |
| ------- | ------------ | --------- | ----------: | --------: | ----: | ----------: | ------------------: | ----------: | ----------: |
| desktop | /docs/s0/p12 | before    |   216 (222) | 118 (153) | 0 (0) |   872 (888) |          842 to 890 |          92 |    214.5 KB |
| desktop | /docs/s0/p12 | after     |   240 (248) | 120 (133) | 0 (0) |   276 (289) |          267 to 291 |          16 |    160.1 KB |
| desktop | /docs/s0/p12 | before-aa |   218 (221) | 116 (120) | 0 (0) |   872 (899) |          842 to 899 |          92 |    214.5 KB |
| desktop | /docs/s0/p9  | before    |   220 (224) | 118 (120) | 0 (0) |   625 (649) |          598 to 659 |          63 |    188.2 KB |
| desktop | /docs/s0/p9  | after     |   226 (235) | 116 (134) | 0 (0) |   244 (253) |          238 to 255 |          12 |    144.9 KB |
| desktop | /docs/s0/p9  | before-aa |   218 (220) | 116 (123) | 0 (0) |   632 (637) |          613 to 638 |          63 |    188.2 KB |
| mobile  | /docs/s0/p12 | before    | 1135 (1163) | 398 (429) | 0 (2) | 3108 (3129) |        3092 to 3134 |          92 |    214.5 KB |
| mobile  | /docs/s0/p12 | after     | 1261 (1272) | 388 (403) | 0 (0) | 1350 (1360) |        1330 to 1362 |          16 |    160.1 KB |
| mobile  | /docs/s0/p12 | before-aa | 1125 (1136) | 394 (407) | 0 (2) | 3097 (3118) |        3070 to 3125 |          92 |    214.5 KB |
| mobile  | /docs/s0/p9  | before    | 1131 (1140) | 396 (408) | 0 (1) | 2286 (2312) |        2243 to 2317 |          63 |    188.2 KB |
| mobile  | /docs/s0/p9  | after     | 1134 (1142) | 396 (407) | 0 (0) | 1210 (1219) |        1202 to 1219 |          12 |    144.9 KB |
| mobile  | /docs/s0/p9  | before-aa | 1129 (1137) | 396 (407) | 0 (1) | 2265 (2304) |        2242 to 2311 |          63 |    188.2 KB |

#### Correctness

All five routes render the same `main` text and the lazy block in every variant, the counter
increments after hydration, and no variant logs a console error or fails a request.

## Results before copying chunks (2026-11-14)

These results measured a fix to the preload manifest, when automatic chunking was the default.

Linux x64, 4 vCPUs, Node 22.23.4, Chromium from Playwright 1.58.2 (headless shell), on 2026-11-14.
Other builds and test runs shared the machine (load average about 15). Baseline: `main` at
1057dd1ff. 2 warmup rounds and 10 measured rounds per variant, profile and route.

The raw report is in `results/2026-11-14-linux-4vcpu.json`. `before` is `main`; `after` is this
change with default settings; `after-app-groups` is this change with the report's
`codeSplitting` groups set in the app config, which `main` ignored.

- `after` builds the same chunks as `before` and the same per-route JS on all 337 routes. The two
  preloaded files that `before` lists but never wrote (`chunks/shared-0-*.js` and
  `chunks/shared-2-*.js`, stylesheet-only chunks) are gone, along with their 404s.
- Page loads of `after` are within the A/A spread of `before`. For example, mobile hydration on the
  route with the most preloads is 3,220 ms against 3,233 ms, while the A/A server measured
  3,215 ms. TBT is the noisiest metric on this loaded host (mobile, heaviest route: 122 ms for
  `after`, 31 ms and 27 ms for the two `before` servers). The JS served is identical.
- `after-app-groups` cuts each route to 8 JS requests. Hydration on mobile drops from 3,233 ms
  to 1,708 ms (-47%) on the heaviest route and from 2,388 ms to 1,724 ms (-28%) on the median
  route. DOMContentLoaded is about 200 ms later, because React and the shared vendor code become
  static imports of the entry. 316 of 337 routes download more JS (median +15.6 KB gzip, up to
  +49.5 KB), so the trade-off is left for each app to opt into.

#### Build output

| Variant          | Chunks | Median chunk | Under 2 KB | Under 10 KB | `chunks/` gzip | Preloads per route (median / p95 / max) | Route static JS gzip (median / p95 / max) | Missing preloaded files |
| ---------------- | -----: | -----------: | ---------: | ----------: | -------------: | --------------------------------------: | ----------------------------------------: | ----------------------: |
| before           |    629 |       0.8 KB |        562 |         625 |       396.6 KB |                            62 / 80 / 93 |            188.6 KB / 205.2 KB / 218.7 KB |                       2 |
| after            |    629 |       0.8 KB |        562 |         625 |       396.6 KB |                            62 / 79 / 92 |            188.6 KB / 205.2 KB / 218.7 KB |                       0 |
| after-app-groups |    345 |       0.7 KB |        339 |         339 |       315.8 KB |                               8 / 8 / 8 |            204.2 KB / 204.2 KB / 204.2 KB |                       0 |

Per-route static JS against `before`, all routes:

| Variant          | Routes increased | Routes decreased | Largest increase | Median change |
| ---------------- | ---------------: | ---------------: | ---------------: | ------------: |
| after            |         0 of 337 |                0 |              0 B |           0 B |
| after-app-groups |       316 of 337 |               21 |          50650 B |       15936 B |

#### Page loads

Protocols: http/1.1. Load average 17.53 / 16.58 / 16.34 before, 7.04 / 11.69 / 14.89 after. Median (p95) in ms; spread is min to max of hydration.

| Profile | Route        | Variant          |         DCL |        Load |       LCP |       TBT |    Hydrated | Hydrated min to max | JS requests | JS transfer | 4xx |
| ------- | ------------ | ---------------- | ----------: | ----------: | --------: | --------: | ----------: | ------------------: | ----------: | ----------: | --: |
| desktop | /docs/s0/p12 | before           |   297 (360) |   297 (360) | 140 (180) |     0 (0) |  933 (1011) |         863 to 1025 |          93 |    247.5 KB |   2 |
| desktop | /docs/s0/p12 | after            |   316 (345) |   316 (345) | 144 (175) |     0 (6) |  927 (1173) |         859 to 1219 |          92 |    247.2 KB |   0 |
| desktop | /docs/s0/p12 | after-app-groups |   325 (384) |   325 (385) | 146 (204) |    0 (10) |   368 (430) |          343 to 431 |           8 |    208.0 KB |   0 |
| desktop | /docs/s0/p12 | before-aa        |   306 (339) |   306 (339) | 136 (176) |     0 (0) |  922 (1011) |         881 to 1054 |          93 |    247.5 KB |   2 |
| desktop | /docs/s1/p27 | before           |   301 (333) |   301 (333) | 150 (169) |     0 (0) |   641 (675) |          614 to 678 |          62 |    211.7 KB |   0 |
| desktop | /docs/s1/p27 | after            |   298 (338) |   298 (338) | 134 (194) |     0 (4) |   652 (692) |          612 to 700 |          62 |    211.7 KB |   0 |
| desktop | /docs/s1/p27 | after-app-groups |   311 (398) |   311 (398) | 140 (242) |     0 (0) |   335 (417) |          316 to 450 |           8 |    207.9 KB |   0 |
| desktop | /docs/s1/p27 | before-aa        |   290 (342) |   290 (342) | 134 (170) |     0 (3) |   653 (700) |          621 to 702 |          62 |    211.7 KB |   0 |
| mobile  | /docs/s0/p12 | before           | 1379 (1490) | 1379 (1490) | 414 (457) |   31 (56) | 3233 (3383) |        3191 to 3461 |          93 |    247.5 KB |   2 |
| mobile  | /docs/s0/p12 | after            | 1465 (1584) | 1466 (1586) | 432 (577) | 122 (184) | 3220 (3323) |        3155 to 3376 |          92 |    247.2 KB |   0 |
| mobile  | /docs/s0/p12 | after-app-groups | 1576 (1637) | 1576 (1637) | 440 (487) | 100 (171) | 1708 (1810) |        1621 to 1815 |           8 |    208.0 KB |   0 |
| mobile  | /docs/s0/p12 | before-aa        | 1366 (1448) | 1368 (1450) | 408 (468) |   27 (54) | 3215 (3369) |        3180 to 3396 |          93 |    247.5 KB |   2 |
| mobile  | /docs/s1/p27 | before           | 1423 (1519) | 1423 (1519) | 458 (523) | 107 (148) | 2388 (2434) |        2306 to 2440 |          62 |    211.7 KB |   0 |
| mobile  | /docs/s1/p27 | after            | 1450 (1572) | 1450 (1575) | 428 (586) |  93 (208) | 2351 (2457) |        2291 to 2484 |          62 |    211.7 KB |   0 |
| mobile  | /docs/s1/p27 | after-app-groups | 1609 (1676) | 1610 (1677) | 450 (521) |  85 (206) | 1724 (1814) |        1558 to 1833 |           8 |    207.9 KB |   0 |
| mobile  | /docs/s1/p27 | before-aa        | 1454 (1499) | 1454 (1499) | 416 (462) |  92 (163) | 2354 (2432) |        2302 to 2438 |          62 |    211.7 KB |   0 |

#### Correctness

- `/`: same content true, lazy block true, counter true; console errors before: 2; before-aa: 2; failed requests before: 404 /chunks/shared-0-h6f464f64.js; before-aa: 404 /chunks/shared-0-h6f464f64.js
- `/docs/s0/p12`: same content true, lazy block true, counter true; console errors before: 2; before-aa: 2; failed requests before: 404 /chunks/shared-0-h6f464f64.js; before-aa: 404 /chunks/shared-0-h6f464f64.js
- `/docs/s1/p27`: same content true, lazy block true, counter true; console errors none; failed requests none
- `/docs/s0/p0`: same content true, lazy block true, counter true; console errors before: 1; before-aa: 2; failed requests before: 404 /chunks/shared-0-h6f464f64.js; before-aa: 404 /chunks/shared-0-h6f464f64.js
- `/docs/s0/p2`: same content true, lazy block true, counter true; console errors before: 2; before-aa: 2; failed requests before: 404 /chunks/shared-0-h6f464f64.js; before-aa: 404 /chunks/shared-0-h6f464f64.js

## Default chunking

Farm's web client build copies a shared chunk under 32 KB into each chunk that reads it
(Rolldown's `experimentalInlineCommonChunks`), and keeps chunks holding styles as files. These
defaults were measured on this fixture against automatic chunking (`routes increased` counts
routes whose static JS grew):

| Grouping                                                                          |                Chunks | Preloads per route (median) |             Routes increased |              Worst route |                 `chunks/` JS |
| --------------------------------------------------------------------------------- | --------------------: | --------------------------: | ---------------------------: | -----------------------: | ---------------------------: |
| Automatic (before)                                                                |                   629 |                          62 |                          n/a |                      n/a |                       948 KB |
| The report's groups (React, shared `node_modules`, shared code)                   |                   345 |                           8 |                   316 of 337 |                     +32% |                      1.05 MB |
| One group, `minShareCount: 2`, `entriesAware`, merge threshold 0 / 4 / 16 / 64 KB | 633 / 415 / 361 / 345 |            66 / 64 / 24 / 8 | 337 / 337 / 337 / 331 of 337 | +4% / +58% / +50% / +36% | 1.23 / 1.13 / 1.06 / 0.98 MB |
| `experimentalInlineCommonChunks`, max size 1 / 4 / **32** KB                      |       587 / 366 / 346 |                 58 / 12 / 6 |           337 / 0 / 0 of 337 |          +4% / -6% / -8% |   1.5 MB / 18.8 MB / 36.7 MB |

Every grouping that merges chunks shared by different routes makes some routes download code
only other routes use, which is what Rolldown's per-entry-set chunking avoids. Copying common
chunks avoids that by putting a copy in each reader, so no route grows. The cost is total output
(36.7 MB at 32 KB), a few more bytes on a client-side navigation, which loads copies the first page
already ran, and Rolldown's strict execution order. 4 KB is where every route stops growing, and
32 KB halves the requests again for twice the output.

The default was 4 KB until the docs site that motivated this benchmark showed shared chunks larger
than this fixture's. With `main` core and Farm's default chunking, its pages loaded 100 to 169
script files at 4 KB and 55 to 83 at 32 KB, for 4% to 6% more JavaScript (gzip) per page; its
client JavaScript output grew from 21 MB to 26 MB. Past 32 KB nearly every file left is a
dynamically imported module (an island, a page, or a module also imported dynamically), which
copying never touches. An app that prefers another trade-off sets
`vite.build.rolldownOptions.output.codeSplitting` (see the configuration docs), which turns the
copying off.
