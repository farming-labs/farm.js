# Farm.js Mini and other SSR servers

One page, rendered again on every request, by Farm.js Mini, Hono, SvelteKit, Astro, TanStack Start,
Nuxt, Next.js, the full Farm.js framework, and a `node:http` server written by hand.

```bash
pnpm --filter @farm.js/mini build
node benchmarks/mini-ssr/run.mjs                  # installs, builds and measures
node benchmarks/mini-ssr/run.mjs --skip-build     # measures the builds above again
node benchmarks/mini-ssr/run.mjs --save           # also writes results/latest.json
```

It needs Node.js 24, pnpm and about 1.5 GB of disk. The apps are built in the system's temp folder,
because inside this repository some of them would resolve its copies of Vite, Nitro and Rolldown.

## What it measures

Every server sends the same heading, CSS and 120-item list, and renders them with `Date.now()` in
the page. The sources come from [`benchmarks/frameworks`](../frameworks/README.md). `apps` pins the
versions and adds Mini, Hono and Astro. Each server is one Node.js process running that framework's
own production build.

The figure is **server CPU per request**: the CPU time the server process used for a batch of
requests, divided by the batch. It includes HTTP, and it holds up on a busy machine, where requests
per second do not. Each round warms a server with 200 requests and then measures 500 over eight
connections. The order rotates and reverses over 33 rounds, and the first round is discarded.

Every response must hold all 120 rows in order and a timestamp from during its own request. A wrong
or cached page stops the run. The second copy of Mini is the noise control.

## What it does not show

- **The same work.** Mini, Hono, Astro and the server written by hand send plain HTML. The others
  also send the scripts and data that make a page interactive. `scripts` counts those tags.
- **Latency over a network**, streaming, a large page, or a page that waits for a database.

## Results

An Apple M1 with Node.js 24.21.0 on January 1, 2027. Mini comes from this repository, and the others
are Farm.js 0.2.20, Next.js 16.5.3, Nuxt 4.7.1, SvelteKit 3.7.1, TanStack Start 1.170.3, Astro 7.5.8
and Hono 5.0.7. The laptop was busy: its load average moved between 21 and 40.

| Server                     | CPU per request |             Range | Compared with Mini | Mini used less in | HTML bytes | Scripts | Installed |
| -------------------------- | --------------: | ----------------: | -----------------: | ----------------: | ---------: | ------: | --------: |
| Farm.js Mini + React       |          161 µs |      82 to 279 µs |              1.00× |                   |      7,634 |       0 |     21 MB |
| Farm.js Mini + React, copy |          163 µs |      86 to 250 µs |              1.05× |          19 of 33 |      7,634 |       0 |     21 MB |
| Farm.js Mini + Preact      |          172 µs |      93 to 253 µs |              1.04× |          21 of 33 |      7,634 |       0 |     21 MB |
| node:http + React, by hand |          159 µs |      76 to 225 µs |              0.98× |          15 of 33 |      7,634 |       0 |     21 MB |
| Hono JSX                   |          254 µs |     134 to 405 µs |              1.66× |          31 of 33 |      7,586 |       0 |     12 MB |
| SvelteKit                  |          340 µs |     114 to 766 µs |              2.07× |          29 of 33 |      9,276 |       1 |     44 MB |
| Farm.js                    |          375 µs |     188 to 530 µs |              2.29× |          33 of 33 |      8,278 |       3 |     96 MB |
| Astro                      |          419 µs |     154 to 673 µs |              2.61× |          33 of 33 |      8,171 |       0 |    145 MB |
| TanStack Start             |          664 µs |   308 to 1,383 µs |              4.41× |          33 of 33 |      9,392 |       3 |    103 MB |
| Nuxt                       |          909 µs |   462 to 1,538 µs |              5.19× |          33 of 33 |      8,344 |       4 |    173 MB |
| Next.js                    |        3,771 µs | 2,190 to 6,107 µs |             24.92× |          33 of 33 |     30,751 |       9 |    333 MB |

"Compared with Mini" is the median of the ratios in each round, so it does not have to match the
first column exactly. The copy of Mini shows the noise. Treat Mini with Preact and the server written
by hand as ties. "Installed" is `node_modules` without TypeScript. Mini's includes React, Preact and
esbuild.

Three runs before this one used 12 rounds of 1,000 requests, at loads from 21 to 160. Each put the
servers in the same groups: Hono at 1.5× to 1.7×, SvelteKit, Farm.js and Astro at 2.0× to 2.7×,
TanStack Start at 4.2× to 5.3×, Nuxt at 6.4× to 7.2× and Next.js at 21× to 24×. Every sample of the
run in the table is in [`results/latest.json`](results/latest.json).
