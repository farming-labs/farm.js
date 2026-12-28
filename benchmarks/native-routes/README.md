# Native API routes

The same API routes in TypeScript, Rust, and [Blood](https://github.com/anomalyco/blood), served by
one production Farm.js server through Polyroute (RFC 0014).

```bash
pnpm --filter @farm.js/core build && pnpm --filter @farm.js/cli build
node benchmarks/native-routes/run.mjs --polyroute ../polyroute/packages/polyroute
node benchmarks/native-routes/run.mjs --skip-build --rounds 3        # measures the build above
node benchmarks/native-routes/dev-loop.mjs                           # uses the links run.mjs made
```

`--polyroute` takes a built checkout of Polyroute's package. Building the app needs the
[Rust and Blood toolchains](../../docs/src/app/docs/api-routes/page.md#experimental-rust-go-python-and-blood-routes).

## The routes

| Request                            | What it does                                                              |
| ---------------------------------- | ------------------------------------------------------------------------- |
| Near-empty request                 | The primes route with a limit of 2, so nearly all of the time is overhead |
| Count primes below 100,000         | Trial division on 32-bit integers                                         |
| Parse and sort 10,000 JSON numbers | Reads a 72 KB body, sorts it, and returns the sum, median, and range      |
| Fuzzy-search 2,000 names           | Edit distance from the query to each name, then the five nearest          |

Each language has the route as someone would normally write it. TypeScript also has a **tuned**
version of the two routes that handle data, with typed arrays and no intermediate strings. Blood
keeps its overflow and bounds checks, and Rust is a default release build. The **repeated** route is
a copy of the TypeScript one, so the gap between those two is noise.

## Results

2026-12-23, on a virtual machine with two vCPUs of an Intel Xeon at 2.30 GHz: Node.js 22.24.0,
Farm.js 0.2.16 with Blood routes added, Rust 1.97.1 with wstd 0.5.6, and Blood 0.0.21. Each figure
is the median of ten rounds of one second. The order of the routes rotated and reversed. The client
ran on the same machine. All 740,631 measured responses had the expected bytes.

### Ten connections

| Request                            | Route                | Requests/s |      p50 |      p95 | Server CPU per request |
| ---------------------------------- | -------------------- | ---------: | -------: | -------: | ---------------------: |
| Near-empty request                 | TypeScript           |     10,727 |  0.69 ms |  2.04 ms |                0.10 ms |
| Near-empty request                 | TypeScript, repeated |     10,626 |  0.69 ms |  2.11 ms |                0.10 ms |
| Near-empty request                 | Rust                 |      7,077 |  1.06 ms |  2.86 ms |                0.14 ms |
| Near-empty request                 | Blood                |      8,564 |  0.86 ms |  2.42 ms |                0.12 ms |
| Count primes below 100,000         | TypeScript           |        201 | 44.59 ms | 89.23 ms |                4.96 ms |
| Count primes below 100,000         | TypeScript, repeated |        202 | 44.20 ms | 88.00 ms |                4.95 ms |
| Count primes below 100,000         | Rust                 |        198 | 45.40 ms | 90.83 ms |                5.01 ms |
| Count primes below 100,000         | Blood                |        201 | 44.03 ms | 88.07 ms |                4.95 ms |
| Parse and sort 10,000 JSON numbers | TypeScript           |        385 | 21.84 ms | 44.31 ms |                2.71 ms |
| Parse and sort 10,000 JSON numbers | TypeScript, tuned    |        902 |  9.51 ms | 19.53 ms |                1.19 ms |
| Parse and sort 10,000 JSON numbers | Rust                 |      1,077 |  7.87 ms | 16.45 ms |                0.99 ms |
| Parse and sort 10,000 JSON numbers | Blood                |        946 |  9.05 ms | 18.31 ms |                1.14 ms |
| Fuzzy-search 2,000 names           | TypeScript           |        315 | 29.18 ms | 54.33 ms |                3.15 ms |
| Fuzzy-search 2,000 names           | TypeScript, tuned    |      1,176 |  7.52 ms | 15.05 ms |                0.86 ms |
| Fuzzy-search 2,000 names           | Rust                 |      1,126 |  7.82 ms | 15.65 ms |                0.89 ms |
| Fuzzy-search 2,000 names           | Blood                |        785 | 11.19 ms | 22.36 ms |                1.27 ms |

### One connection

| Request                            | Route                | Requests/s |     p50 |     p95 | Server CPU per request |
| ---------------------------------- | -------------------- | ---------: | ------: | ------: | ---------------------: |
| Near-empty request                 | TypeScript           |      7,200 | 0.11 ms | 0.20 ms |                0.10 ms |
| Near-empty request                 | TypeScript, repeated |      6,978 | 0.11 ms | 0.20 ms |                0.10 ms |
| Near-empty request                 | Rust                 |      4,962 | 0.15 ms | 0.33 ms |                0.16 ms |
| Near-empty request                 | Blood                |      5,798 | 0.13 ms | 0.26 ms |                0.13 ms |
| Count primes below 100,000         | TypeScript           |        197 | 4.95 ms | 5.69 ms |                4.94 ms |
| Count primes below 100,000         | TypeScript, repeated |        198 | 4.91 ms | 5.48 ms |                4.90 ms |
| Count primes below 100,000         | Rust                 |        198 | 4.93 ms | 5.37 ms |                4.89 ms |
| Count primes below 100,000         | Blood                |        197 | 4.94 ms | 5.38 ms |                4.92 ms |
| Parse and sort 10,000 JSON numbers | TypeScript           |        373 | 2.46 ms | 3.80 ms |                2.77 ms |
| Parse and sort 10,000 JSON numbers | TypeScript, tuned    |        732 | 1.17 ms | 1.62 ms |                1.30 ms |
| Parse and sort 10,000 JSON numbers | Rust                 |        732 | 0.99 ms | 3.50 ms |                1.58 ms |
| Parse and sort 10,000 JSON numbers | Blood                |        690 | 1.11 ms | 3.68 ms |                1.68 ms |
| Fuzzy-search 2,000 names           | TypeScript           |        311 | 3.05 ms | 3.79 ms |                3.11 ms |
| Fuzzy-search 2,000 names           | TypeScript, tuned    |      1,019 | 0.92 ms | 1.04 ms |                0.88 ms |
| Fuzzy-search 2,000 names           | Rust                 |        995 | 0.95 ms | 1.15 ms |                0.89 ms |
| Fuzzy-search 2,000 names           | Blood                |        734 | 1.31 ms | 1.49 ms |                1.26 ms |

### What it says

- **Against TypeScript as most people write it,** Blood served about 2.5 times the requests on both
  routes that handle data, in all ten rounds.
- **Against tuned TypeScript,** Blood tied on the JSON route and lost the fuzzy search, where
  TypeScript served 50% more. Most of the plain JSON route's time is `sort((a, b) => a - b)` calling
  back into JavaScript. An `Int32Array` sorts without it.
- **Against Rust,** Blood cost less on the near-empty request, 21% more requests/s, and tied on
  primes. Rust served 14% more on the JSON route and 43% more on the fuzzy search.
- **A route that does little should stay in TypeScript.** Blood served 20% fewer near-empty requests.
- **Counting primes is a tie** here, probably because it mostly waits for the CPU to divide. On an
  Apple M1,
  [Rust beat TypeScript on it](https://github.com/farming-labs/polyroute/blob/6ec6f02cac043b21be23f33e19bd5dd70a7212a8/docs/benchmarks/2026-11-26-farm-route-output.md).

### WebAssembly size

Core modules in the server output, in kB of 1,000 bytes. Neither is run through `wasm-opt`.

| Route  |  Blood |   Rust | Blood, gzip | Rust, gzip |
| ------ | -----: | -----: | ----------: | ---------: |
| Primes |  74 KB | 233 KB |       27 KB |      75 KB |
| Stats  |  69 KB | 330 KB |       27 KB |     114 KB |
| Search | 101 KB | 255 KB |       37 KB |      82 KB |

### Working on a route

From `dev-loop.mjs`, on the primes route:

|                                                     | TypeScript |   Rust |  Blood |
| --------------------------------------------------- | ---------: | -----: | -----: |
| Save to the next answer in `farm dev`, median of 10 |      10 ms | 898 ms | 429 ms |
| First build of a route in a project, median of 3    |            | 13.7 s |  1.3 s |

`farm dev` builds Blood routes without optimizing them, and Rust routes as release builds. The first
build compiles wstd and its dependencies for Rust. The toolchains' own caches were warm.

## Limits

- One shared virtual machine. Expect other ratios on other CPUs, above all for primes.
- The Rust `wasm32-wasip2` standard library was built from Ubuntu's Rust 1.97.1 source with wasi-sdk
  33, since rustup couldn't be reached. It uses the options Rust's own releases do.
- Nothing here waits on a database or another service. A route that mostly waits won't get faster in
  any language.
