# React optimizer benchmark

This benchmark compares normal React, React Compiler, Million.js automatic compilation,
Million.js's recommended manual list primitives, and Farm's React compiler. It uses production Vite
builds, the same React version, the same browser, and the same keyed dashboard workload.

## Variants

- **React**: the unmodified React source and no optimizer.
- **React Compiler**: the same source through `babel-plugin-react-compiler` in
  `@vitejs/plugin-react`'s Babel pass, with its default options.
- **Million auto**: the same source with Million.js automatic mode and a zero eligibility threshold.
- **Million For**: a disclosed source-level variant using Million's documented `<For>` list
  primitive with inline rows.
- **Million For + block**: a second disclosed variant combining `<For>` with a `block()` row, as
  shown in Million's manual-mode guide.
- **Farm AOT**: the same source as React with Farm's inferred compiler mode.

The runner fails unless every automatic compiler proves that it transformed the workload. Farm's
machine-readable compiler report must list `Bench` as compiled, and the transformed module must use
the compiler-owned `_farmBlocks.KeyedRows` block: Farm can compile a component and still leave its
rows to a React-rendered list. React Compiler's proof requires the `react/compiler-runtime` import in the
transformed module, and a post-transform Million proof verifies the generated `compiledBlock`
import. The manual Million variants verify that their documented
primitives survive the build and are reported separately because they are not same-source
comparisons. A manual variant that fails the browser correctness control is retained in the report
but excluded from timing; a same-source variant that fails it stops the run.

The current Million auto transform compiles the stable outer shell but leaves `rows.map(...)` as a
React portal. The proof artifact records that fact instead of implying that Million lowered the
keyed list itself.

## Workload and correctness control

Each cycle creates 1,000 keyed rows, updates every tenth label, changes selection, swaps two rows,
appends 100 rows, removes every tenth row, and clears the list. Before timing, every variant must
pass a browser correctness pass that checks:

- row counts, labels, selection, swap order, and unique keys;
- DOM identity for every row that survives an action: each key present after create must still be
  the node create rendered for it, including the swapped pair;
- uncontrolled input value, focus, and selection preservation.

The row's input has no `defaultValue`. Farm leaves keyed rows with `defaultValue` or
`defaultChecked` to React, because its row runtime writes props as attributes and an appended row
would lose the value (#2476). After create, the correctness pass sets one input's `value`, focuses
it, and selects part of its text instead, then checks all three after update, select, swap,
append, and remove. Clear removes the input, so it is not checked there.

Timing comes from a Chrome trace of the measured cycles. Each action's window runs from the start of
the task that dispatched its click to the start of the next click's task, and every main-thread
task inside it counts: the update, any follow-up tasks, and the frame that painted it. The report
gives that total and the part outside Chrome's rendering events (`UpdateLayoutTree`, `Layout`,
`PrePaint`, `Paint`, `Layerize`, `Commit`). The harness waits for a painted frame between actions,
so a window never holds two updates. Timing does not use `Performance.getMetrics`, whose
`ScriptDuration` leaves out script that runs in promise reactions, where Farm's compiled updates
flush. The runner reads it after each trial only for the heap and DOM counters.

The runner rotates variant order across trials, opens a fresh browser context for every trial, and
also records production JavaScript bytes and post-GC browser memory counters.

## Run

```bash
cd benchmarks/react-optimizer
npm install
npm run bench
```

Defaults are five trials, five warm-up cycles, and twenty measured cycles per trial. Playwright's
Chromium is the default browser; `BENCH_BROWSER_CHANNEL=chrome` uses the installed Google Chrome
instead. For a smoke run, lower the counts explicitly:

```bash
BENCH_TRIALS=1 BENCH_WARMUPS=1 BENCH_ITERATIONS=2 npm run bench
```

Results are written to `results/latest.json` and `results/latest.md`. The repository's format
check covers them, so run `pnpm exec oxfmt benchmarks/react-optimizer/results` from the repository
root before committing a new result. The exact React, React Compiler, and Million versions are
pinned in `package.json`; Farm is built from the enclosing checkout. Vite is pinned to the version
shipped by core.

## What Farm should carry forward

Million's useful idea is to move stable host structure out of React's ordinary reconciliation
loop. Its automatic compiler decides eligibility with a static-to-dynamic score and lowers the
component to a block with dynamic edits and React portals. Farm should keep the same broad goal,
but retain its stricter proof-based model:

- compile keyed collections as owned host rows, while keeping React as the component and lifecycle
  boundary;
- index bindings by state dependency so an unrelated update never scans every dynamic expression;
- emit operation-specific append, removal, reorder, and map hints only when the compiler can prove
  their preconditions, with the complete keyed reconciler as the fallback;
- preserve DOM identity, native input state, focus, selection, hydration, and Strict Mode before
  accepting a speedup;
- split optional runtimes aggressively. On the recorded reference run Farm was faster, but its
  production JavaScript payload was larger than Million auto, making payload reduction the clearest
  next target.

The checked-in [reference result](./results/latest.md) records the machine, runtime, browser,
correctness outcome, raw bundle sizes, and aggregate timings. Its correctness messages come from the
commit it names, whose identity check compared one surviving row; the four timed variants have since
passed the every-row check, and Million For now fails it at the swap instead of the removal. Raw
trial samples are in [`latest.json`](./results/latest.json).

## Scope

This is a reconciliation-heavy benchmark, not a claim about whole-app performance. It does not
measure networking, server rendering, hydration, application data work, or user-perceived frame
rates. Million itself describes js-framework-benchmark-style table tests as intentionally
unrealistic, so the result should guide runtime work rather than become a universal headline.

Sources: [Million repository](https://github.com/aidenybai/million),
[Million block virtual DOM explanation](https://github.com/aidenybai/million/blob/main/website/pages/blog/virtual-dom.en-US.mdx),
and [Million `<For>` documentation](https://github.com/aidenybai/million/blob/main/website/pages/docs/manual-mode/for.en-US.mdx).

## Shared store field updates

From an installed workspace with the core client built, run:

```sh
pnpm --filter @farm.js/react build
node benchmarks/react-optimizer/store-fields.mjs
```

Use `FARM_EXPERIMENT_BROWSER_PATH` to select a local Chrome executable, or install Chromium
with `pnpm exec playwright install chromium`. The runner packs the renderer and loads its
public Vite plugin, verifies that both components compiled, and runs production React, Farm,
and Solid bundles. The store has two subscribers to the changing field and one to an unrelated
field. A second layout adds 128 static elements inside each changing reader.

The measurement includes the write, DOM update, mutation notification, and per-write
correctness checks. It excludes paint. The JSON contains the median and p95 of the per-sample
average in milliseconds per write. Identical React A/B builds provide the noise control.
