# Static RSC prerendering

**Both workloads produced identical HTML, RSC payloads and Vercel routing configuration at
concurrency 1 and 8.** Median prerender time fell on both workloads. Median peak RSS rose by
6 MiB and 13 MiB respectively.

These are in-process measurements. The host denied loopback binds, so the benchmark used
`env-runner`'s `SelfEnvRunner` for both builds. The normal Nitro worker's startup, HTTP transport
and memory use remain unmeasured.

## Results

Each cell gives the median and nearest-rank p95 for ten builds. The A/A pair ran the same
serial build twice to measure noise. With ten samples the p95 is the largest observation.

| Page data  | Build      | Prerender (ms) | Total build (ms) | Peak RSS (MiB) |
| ---------- | ---------- | -------------: | ---------------: | -------------: |
| CPU only   | Serial     |  413.6 / 433.6 |  2086.2 / 2332.1 |  529.4 / 538.2 |
| CPU only   | Concurrent |  300.0 / 305.7 |  1981.0 / 2024.3 |  535.6 / 567.4 |
| CPU only   | A/A first  |  409.0 / 478.3 |  2072.1 / 2180.2 |  534.8 / 601.3 |
| CPU only   | A/A second |  419.2 / 487.1 |  2087.6 / 2386.4 |  529.8 / 537.5 |
| Local file | Serial     |  498.1 / 513.0 |  2188.3 / 2248.0 |  573.4 / 643.5 |
| Local file | Concurrent |  283.8 / 289.1 |  1946.1 / 2049.1 |  586.8 / 604.0 |
| Local file | A/A first  |  498.2 / 533.1 |  2178.7 / 2229.2 |  576.3 / 589.4 |
| Local file | A/A second |  486.8 / 518.2 |  2158.2 / 2202.7 |  580.1 / 602.2 |

## Method

- Apple M1, eight logical CPUs, macOS 26.2 arm64, Node 24.21.0, pnpm 8.12.1.
- Compare the plugin before #3993 (`cbcf6616d`) with the revised default. Run Vite's
  `createBuilder().buildApp()` and `buildRscNitro` with the Vercel preset and deployment ID
  `prerender-benchmark` in a fresh Node process per build. Time the process from spawn to exit,
  the prerender phase from `prerender:init` to `prerender:done`, and read `process.resourceUsage().maxRSS`.
- Generate 128 static params for `/[slug]` from 0 through 127. Each page renders a shared
  client component inside `<main>`. The CPU case constructs the label `item-N` in memory.
  The local case reads a 1 MiB file with `readFile` on every page and payload render, then
  selects and trims the 8 KiB row containing `file-N`. No artificial delay.
- Warm each variant once per workload. Interleave the two serial controls, serial baseline
  and concurrent build, reversing the order each round. No samples were discarded.

## SHA-256

Check each label, then hash each workload's HTML and payload bytes separately in numeric slug
order. Hash the raw Vercel `config.json` separately. All 88 builds matched within each workload.

| Output                        | Digest                                                             |
| ----------------------------- | ------------------------------------------------------------------ |
| CPU HTML                      | `d39fa6865c6cea4e51a1a614c896ed6f7bc32e533bad5618dffa29b03498966a` |
| CPU RSC                       | `869a2f2db5ef05cc9921acf3c6105a6ca00b5dc80f98e69d48a53189a176a83b` |
| Local HTML                    | `4f58554a033ee3156cbfb1034445d97482ac0715da53682af7c9ea2234c23ad9` |
| Local RSC                     | `95937ed3a825691c5a57d930e9f53c6087da8b30e7a630b58afbeb4028674f24` |
| Vercel config, both workloads | `d0b0c4ff7e527e0e30a4792c950e48c1650efce094f2ccb1153b1c020f6c9453` |
