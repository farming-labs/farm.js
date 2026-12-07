# Meta-framework benchmark

Generated 2026-12-07T07:21:04.438Z at Farm commit 955e5c76ed96.

| Framework               | First dev page | Warm dev | Fixture build | Production boot | Production response p50 / p95 | Decoded HTML | Encoded body | Actual encoding (dev / prod) |
| ----------------------- | -------------: | -------: | ------------: | --------------: | ----------------------------: | -----------: | -----------: | ---------------------------- |
| Farm.js 0.2.5           |          566ms |   2.33ms |         667ms |            86ms |               0.70ms / 1.86ms |      8,253 B |      8,253 B | identity / identity          |
| Next.js 16.2.10         |          3.14s |     30ms |         3.40s |           328ms |               3.53ms / 7.41ms |     30,842 B |     30,842 B | identity / identity          |
| SvelteKit 2.70.1        |          1.13s |   2.21ms |         1.93s |            72ms |               0.75ms / 1.70ms |      8,356 B |      8,356 B | identity / identity          |
| Nuxt 4.5.0              |          3.95s |   3.83ms |         6.29s |           134ms |               1.25ms / 1.99ms |      8,527 B |      8,527 B | identity / identity          |
| TanStack Start 1.168.32 |          1.54s |   5.11ms |         791ms |            90ms |               1.27ms / 3.20ms |      9,285 B |      9,285 B | identity / identity          |

Lower is better. Values are medians unless a percentile is named.

## Scope

- Fixture: One dynamic SSR route rendering the same 120-item list and shared CSS in each framework.
- Requested Accept-Encoding: identity. Identity fallback is recorded, not treated as compressed output.
- Transport: Node HTTP/1.1 with explicit decoding (v2; not directly comparable to the prior Fetch transport).
- Body sizes: Encoded and decoded HTTP body bytes; excludes headers, chunk framing, and TLS. responseBytes is the legacy decoded-size alias.
- Build metric: complete fixture-project production build; local Farm package preparation is excluded.
- Warm responses: 30 equal warm-up requests per server and round are excluded from the samples.
- Runs: 1 discarded burn-in plus 7 measured rounds; order: seeded, position-balanced cyclic schedule.
- Cache policy: Generated framework caches removed before dev and build; OS filesystem and any product-enabled Node compile cache warm.
- Machine: Apple M1, 16 GB, macOS 26.2.
- Runtime: Node 24.21.0, pnpm 8.12.1.
- Benchmark input SHA-256: ac7a047d10eb1f848600f92c44126a02eabb3c5abf93462232c09574cd6248c9.
- Known generator-owned outputs are excluded from source identity and fingerprinted separately in JSON; authored inputs remain guarded.
- Benchmark inputs dirty: no.
- Farm source dirty: no.
- Root lockfile dirty: no.
- Workspace dirty: no.
- Correlated-contention assessment: not detected (not proof of an idle host).
- Publication eligible: yes.

See ../README.md for metric boundaries, controls, limitations, and reproduction steps. The complete samples are in latest.json.
