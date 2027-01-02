# Native document writers

**Rust and Blood versions of the step that assembles Mini's HTML document.**

They are experiments for this repository. Each one is an addon that only works on the operating
system and CPU type it was compiled for. The npm package ships no addons, so it leaves these
entries out.

The Node handler always uses JavaScript. For individual pages the entry point selects
the writer. Pages and renderer config stay the same. JavaScript runs the page, validates
the fields and creates the Web `Response` for `renderPage`. For a custom shell, it escapes
each metadata value once. Each native writer escapes plain body text and assembles the
UTF-8 output in one synchronous addon call.

| Import                | Local workspace build                     | `renderDocument` output |
| --------------------- | ----------------------------------------- | ----------------------- |
| `@farm.js/mini`       | `pnpm --filter @farm.js/mini build`       | `string`                |
| `@farm.js/mini/node`  | `pnpm --filter @farm.js/mini build`       | `Buffer`                |
| `@farm.js/mini/rust`  | `pnpm --filter @farm.js/mini build:rust`  | `Uint8Array`            |
| `@farm.js/mini/blood` | `pnpm --filter @farm.js/mini build:blood` | `Uint8Array`            |

The ordinary workspace build compiles only TypeScript. Native builds also compile the
TypeScript entry points. No install or request compiles or downloads an addon. A missing
or incompatible native writer throws `MiniError` with code `WRITER_UNAVAILABLE` at app
creation. A failed native render rejects the request. `@farm.js/mini` and
`@farm.js/mini/node` never load native code.

For Blood, use Blood 0.0.27, Clang, Node headers and a built
[blood-js checkout](https://github.com/farming-labs/blood-js/tree/1fae54d7f9dd802e0bfeb48187f1a1c811f61f8f).
Put `blood` on PATH and set `BLOOD_JS` to that checkout. Fetch the locked HTML library once.

```sh
(cd packages/farm-mini/native && blood pkg fetch && blood check && blood lint && blood test)
pnpm --filter @farm.js/mini build:blood
```

Each addon in `dist` is named by writer, OS and architecture. A plain `build` clears `dist`,
addons included. `pnpm pack` leaves every native file out.

## Check the boundary

For the optional benchmark, use Node with `process.threadCpuUsage()` (tested on
Node 24.21). The package itself supports Node 22.13 and newer.

After `pnpm --filter @farm.js/mini build`, run the two JavaScript writers without
native dependencies. This checks byte parity first, then compares Web responses
and direct UTF-8 output. The shared shell case uses a fixed list of navigation
links and a prepared article. It measures the writer only, excluding React and HTTP.

```sh
NODE_ENV=production node --no-addons packages/farm-mini/bench.mjs --node --compare
```

For live React rendering, build Core once and run `--react`. This uses the
same React DOM component on every call. A handwritten shell, the Core template
helper and Mini must produce identical UTF-8 documents. The benchmark checks
the render count and reports median and p95 batch averages with a second run
of each case interleaved to show noise. It excludes routing and HTTP.

```sh
pnpm --filter @farm.js/core build
NODE_ENV=production node --no-addons packages/farm-mini/bench.mjs --react
```

To compare whole servers, routing and HTTP included, run
[`benchmarks/mini-ssr`](../../../benchmarks/mini-ssr/README.md). It renders one page in Mini,
Hono, SvelteKit, Astro, TanStack Start, Nuxt, Next.js and Farm.js.

For the complete package and optional native checks, run

```sh
pnpm --filter @farm.js/core build
pnpm --filter @farm.js/mini type-check
pnpm --filter @farm.js/mini test
pnpm --filter farm-mini-example test:node
(cd packages/farm-mini/native/rust && cargo fmt --all --check && cargo clippy --all-targets -- -D warnings && cargo test --locked)
pnpm --filter @farm.js/mini test:native
# With the workspace React and Preact adapters built
pnpm --filter @farm.js/mini test:renderers
NODE_ENV=production pnpm --filter @farm.js/mini bench
NODE_ENV=production pnpm --filter @farm.js/mini bench --compare
```

The portable tests compile a separate TypeScript consumer against a packed tarball
and run it with native addons disabled. They also compare each page's head with the one
`@farm.js/core` writes for the same metadata. The native suite builds both writers in release
mode, type-checks their entries and checks byte equality against JavaScript. The
renderer suite checks real Farm.js descriptors separately from the standalone libraries.
