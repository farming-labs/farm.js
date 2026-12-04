# Compiling shared store fields in React

Status: experimental prototype.

## Problem

Two components can already share a field from `createStore`. Its React selector uses
`useSyncExternalStore` to notify consumers of that field. The AOT compiler recognizes
component-local state, but a component whose only input is a store field misses the DOM
binding path. Applications should be able to keep the same source with the compiler on or off.

## Scope

Opt in with the existing `"use compiler"` directive on the module or component.
Start with leading `const count = store.use("count")` declarations and a store created
in the same module through the public `createStore` import. Keep the original selector call
in the React wrapper. Pass its snapshot through the compiler's existing prop cells. React
owns the subscription, server snapshot, hydration, and unmount. Farm owns eligible DOM
bindings after commit. An isolated compiled root must hand this hook to React DOM.

This gives up one potential optimization: the subscribing wrapper still runs for a changed
field. In exchange, store writes participate in React's external-store consistency checks.
Direct subscriptions that mutate the DOM outside React's commit would need a separate design
for interrupted renders, Suspense, abandoned work, and hydration.

## Acceptance and verification

Compile real source with two readers of one field and a reader of a different field.
Compare the DOM with ordinary React, count render plans after mount, exercise unmount and
hydration, and check unsupported sources retain their original behavior. Verify a production
bundle through the published entry points. Execution counts describe work for this fixture.
A claim about elapsed time relative to Solid requires a separate matched benchmark.

A module-level store can hold shared client state. Create request-specific stores per request
and initialize the browser with the same snapshot. Such stores can use the ordinary React path.

## Prototype measurements

Two components display a shared counter. A third displays a different field. A write runs
both subscribed wrappers once, skips the third, updates the two DOM values, and runs zero
additional compiled render plans. Equal writes cause zero selector calls in this fixture.

The browser benchmark measures from a store write through DOM mutation observation and
correctness checks. Each number is microseconds per write, reported as median / p95 across
40 sample averages of 256 writes after 8 warmup samples. The runner rotates variant order.
React A and B use the same bundle as a noise control.

| Static siblings per reader | React A     | Farm compiled | Solid     | React B     |
| -------------------------- | ----------- | ------------- | --------- | ----------- |
| 0                          | 6.6 / 9.0   | 7.4 / 10.5    | 2.3 / 2.7 | 6.6 / 9.0   |
| 128                        | 39.1 / 40.6 | 9.0 / 11.7    | 2.3 / 2.7 | 39.1 / 41.0 |

Apple M1, Darwin 25.2.0, Chrome 157.0.8103.79, Node 24.21.0, React 19.2.8, Solid 1.9.18.
The compiled path saved work as static JSX grew. Solid remained faster in both fixtures.
These measurements cover in-memory writes through DOM updates, excluding paint and user input.
Keep the optimization explicitly annotated while measuring representative applications.
See the [benchmark instructions](../benchmarks/react-optimizer/README.md#shared-store-field-updates).
