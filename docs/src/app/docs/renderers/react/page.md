---
title: "React Renderer"
description: "Use Farm.js with the default React renderer, including client hooks, streaming SSR, and the opt-in AOT compiler."
section: "Core"
---

# React Renderer

React is the default Farm.js renderer and has the broadest client-feature support. Existing projects
do not need a renderer option or an additional adapter package.

## Create an app

```bash
pnpm create @farm.js/app my-app --template basic
```

Omitting `renderer` keeps React active:

```ts
import { defineConfig } from "@farm.js/core";

export default defineConfig({});
```

## Route components

React routes use `.tsx` or `.jsx` files:

```text
src/app/layout.tsx
src/app/page.tsx
src/app/products/[id]/page.tsx
```

```tsx
import type { LayoutProps, Metadata } from "@farm.js/core";
import "./globals.css";

export const metadata: Metadata = {
  title: "My Farm.js app",
};

export default function RootLayout({ children }: LayoutProps) {
  return <main>{children}</main>;
}
```

Add `"use client"` to an interactive component. Farm.js keeps ordinary server-rendered routes out of
the browser bundle and hydrates the client boundaries imported by the route.

```tsx
"use client";

import { useState } from "react";

export function Counter() {
  const [count, setCount] = useState(0);
  return <button onClick={() => setCount((value) => value + 1)}>Count: {count}</button>;
}
```

## Shared client state

`createStore` from `@farm.js/core/client` provides an in-memory React store with typed field
selectors. String, numeric, and symbol state keys work with `use`, `get`, `set`, `subscribe`,
and direct field accessors:

```tsx
"use client";

import { useState } from "react";
import { createStore } from "@farm.js/core/client";

const selected = Symbol("selected");

export function Selection() {
  const [store] = useState(() => createStore({ 0: "First item", [selected]: false }));
  const label = store.use(0);
  const active = store[selected]();

  return (
    <button aria-pressed={active} onClick={() => store[selected].set((value) => !value)}>
      {label}
    </button>
  );
}
```

Use `store.use([0, selected])` to select multiple fields. Subscriptions only notify for changed
selected values, including updates through patches, `replace`, or `reset`.

State keys follow these rules:

- **Numeric keys** follow normal object semantics: `0` names the same property as `"0"`.
- **Symbols** retain their identity, even when their descriptions match.
- **State** contains own enumerable properties, including symbols.
- **Reserved names.** String names used by the store API, such as `use`, `set`, and `getSnapshot`,
  remain reserved.

The store is also a `FarmClientStore`: `getSnapshot()` returns the whole state and `subscribe()`
reports changes, so code outside React can read it. Solid, Vue, Svelte, and custom renderers import
the same store without `use()` from `@farm.js/core/renderer-client`; see
[Shared client state](/docs/renderers#shared-client-state).

The example creates one store per mounted component; share that instance through context when
needed. Do not put request-specific server data in a process-global store. This store does not
persist data or serialize symbol keys across server/client boundaries.

### Compiled store fields

With `react({ compiler: true })`, add `"use compiler"` to a component or module to try compiled
store fields. Two components can subscribe to the same field and patch their own text or attributes:

```tsx
"use client";
"use compiler";

import { createStore } from "@farm.js/core/client";

const cart = createStore({ quantity: 0 });

export function CartQuantity() {
  const quantity = cart.use("quantity");
  return <output>{quantity}</output>;
}

export function AddItem() {
  const quantity = cart.use("quantity");
  return <button onClick={() => cart.quantity.set((n) => n + 1)}>Add ({quantity})</button>;
}
```

Put single-field selectors before local declarations. The compiler recognizes literal string and
numeric keys on a module-level `const` created by the imported `createStore(initialState)` in that
module. Imported store instances, stores received as props, and dynamic selectors use ordinary
React.

A selector can be the component's only reactive input. React runs the selector when its field
changes. An eligible primitive snapshot updates the compiled DOM bindings without running the render
plan again. With the compiler disabled, the same code runs as React.

This example starts every server render from an empty cart. For user-specific data, create a
store per request and seed the client with the same initial snapshot.

## AOT compiler

Farm.js's React compiler moves a narrow class of local state-update work from React's
runtime render-and-reconcile path into build-time binding metadata. It is opt-in, disabled by
default, and only affects the React renderer that enables it. Preact, Solid, Vue, Svelte, and
custom renderers do not receive this transform.

The compiler is intentionally conservative. It only transforms a component when it can prove that
the component has one stable host-element tree and that each supported state value maps to known
text or attribute targets. If that proof fails, the original component stays on React.

### Why this compiler exists

An ordinary local `useState` update asks React to run the component again, produce another element
tree, reconcile it with the previous tree, and commit the changed DOM. That general model is needed
for dynamic React applications, but it repeats work when a component's structure is fixed and only
a few text or attribute values can change.

For that safe subset, Farm.js prepares three things ahead of time:

1. local state cells plus read-only cells for eligible primitive props;
2. the DOM path of every state-driven text or attribute binding; and
3. the state-cell dependencies for each binding.

After mount, an eligible local update flushes the changed cells and patches only the affected
bindings.

A parent update still enters through React, but flat destructured `string`, `number`, `boolean`,
`bigint`, `null`, or `undefined` props can reuse the mounted compiled render plan and patch the same
dependency graph after commit. Identity-bearing props and unsupported prop shapes keep the full
React render path.

React still owns initial rendering, component placement, the parent update, events, SSR, hydration,
and unmounting.

### Enable the compiler

Start from the focused compiler starter when you want the compiler option, shared dark starter
UI, a live AOT-versus-React comparison, and a reproducible browser check already wired together:

```bash
pnpm create @farm.js/app compiler-app --template react-compiler
```

You can also clone the standalone
[React Compiler Starter](https://github.com/farming-labs/farmjs-react-compiler-starter).

Install `@farm.js/react` to select the React renderer with compiler options:

```bash
pnpm add @farm.js/react
```

```ts
import { defineConfig } from "@farm.js/core";
import { react } from "@farm.js/react";

export default defineConfig({
  renderer: react({
    compiler: true,
  }),
});
```

`compiler: true` is the recommended starting point. It means automatic
inference with safe React fallback:

```ts
compiler: {
  mode: "infer",
  onUnsupported: "fallback",
  reactivity: "hybrid",
}
```

Omitting `compiler` or setting it to `false` disables the transform.

### Experimental AOT compiler

Upgrading from an experimental beta? The option used to live at
`react({ experimental: { compiler } })`. That form still works as a
deprecated alias: it logs a one-time deprecation warning and behaves exactly like the top-level
option. Setting both keys is an error. This heading preserves existing links to the compiler
guide; use the [AOT compiler](#aot-compiler) section for new links.

### Compatibility and release status

`@farm.js/react` is versioned independently from core. The compiler is stable as of `@farm.js/react`
0.2.0: `react({ compiler })`, the documented compiler options, and the public `List` component
follow the [versioning policy](/docs/stability#versioning-policy). Inference and annotation mode,
hybrid and static reactivity, diagnostics, and reporting are all covered; the advanced options do
not require an experimental flag.

The compiler and `@farm.js/react/compiler-runtime` must come from the same installed package
version. Generated definitions are an implementation protocol, not a cross-version format. After
upgrading:

- Rebuild and deploy the complete server and browser output together.
- Do not mix cached compiled modules from different package versions.

Existing runtime exports remain available; applications should normally write React components
rather than hand-author generated definitions.

Eligibility and the set of compiled components can evolve between releases. React fallback,
documented options, and observable application behavior are the compatibility contract, not an
exact render count, generated helper name, or benchmark score. Unsupported components continue on
React unless `onUnsupported: "error"` deliberately makes them a build error.

### Combine the compiler with isolated hydration

The compiler and [isolated client hydration](/docs/configuration#isolated-client-hydration) optimize
different parts of the same client component:

- **Isolated hydration** keeps the server-owned layout out of the browser graph and hydrates an
  eligible client component as an island with its own root.
- **The compiler** keeps React in charge of that root's SSR, hydration, events, and unmounting, then
  patches compiler-proven state bindings directly after mount.

```ts
import { defineConfig } from "@farm.js/core";
import { react } from "@farm.js/react";

export default defineConfig({
  renderer: react({
    compiler: true,
  }),
  experimental: {
    isolatedClientHydration: "enabled",
  },
});
```

Farm.js's maintained [isolated hydration benchmark](https://github.com/farming-labs/farm.js/blob/main/benchmarks/isolated-hydration/results/latest.md)
builds the same route-wide and isolated fixtures with the compiler off and on. Compiler builds must
prove that every measured component compiled. The cost guard checks initial transfer, hydration,
heap, and repeated state updates separately so a steady-state compiler win cannot hide an isolated
root startup regression.

### Configuration API

```ts
type ReactCompilerMode = "infer" | "annotation";
type ReactCompilerReactivity = "static" | "hybrid";
type UnsupportedCompilerBehavior = "fallback" | "warn" | "error";

interface ReactCompilerOptions {
  mode?: ReactCompilerMode;
  directive?: string;
  onUnsupported?: UnsupportedCompilerBehavior;
  reactivity?: ReactCompilerReactivity;
  report?: boolean;
  reportFile?: string;
  compiledRoot?: boolean;
}
```

| Option          | Values                                | Default                     | Purpose                                                                   |
| --------------- | ------------------------------------- | --------------------------- | ------------------------------------------------------------------------- |
| `compiler`      | `false`, `true`, or an options object | `false`                     | Disables, enables with defaults, or configures the React-only transform.  |
| `mode`          | `"infer"`, `"annotation"`             | `"infer"`                   | Selects components automatically or only through an explicit directive.   |
| `directive`     | non-empty string                      | `"use compiler"`            | Names the module/function directive used by annotation mode.              |
| `onUnsupported` | `"fallback"`, `"warn"`, `"error"`     | `"fallback"`                | Controls what happens outside the current supported subset.               |
| `reactivity`    | `"static"`, `"hybrid"`                | `"hybrid"`                  | Selects complete static dependencies or runtime-narrowed subscriptions.   |
| `report`        | boolean                               | `false`                     | Writes a compiler coverage report after a successful production build.    |
| `reportFile`    | project-relative path                 | `.farm/react-compiler.json` | Changes the report path and enables reporting when provided.              |
| `compiledRoot`  | boolean                               | `true`                      | Mounts the app's own fully compiled `createRoot` roots without React DOM. |

`directive` is valid only when `mode` is `"annotation"`. Invalid compiler, reactivity, or
unsupported-component modes and directives configured in inference mode throw a configuration
error instead of silently changing behavior.

### Roots without React DOM

Compiled components update the DOM themselves, so a tree that is compiled throughout needs React
DOM only to mount. With the compiler on, an app module's `import { createRoot } from
"react-dom/client"` resolves to `@farm.js/react/compiled-root` in the browser build. Its
`createRoot` takes the same arguments and mounts host elements, the compiler's components and
hook-free function components itself, so a fully compiled root never downloads React DOM.

#### What mounts without React DOM

Today the compiled root covers compiled components and keyed lists whose rows hold no React-owned
content, including lists that sit between static sibling elements (keyed ranges).

Rows with `onChange` handlers stay React-owned under React DOM, because React derives `onChange`
from each row's own Fiber. This root instead listens on the list container for the native event
React's `onChange` follows for each control, so those lists need no React DOM either:

- `input` for text fields;
- `change` for checkboxes, radios, selects, and file inputs.

The same holds for `onChange` rows beside or inside conditional content and in lists between static
siblings. Under React DOM their blocks let React render the rows; here they run the rows themselves.

Controlled fields behave as they do under React DOM:

- Fields the root creates get the same `value` and `checked` defaults React sets, so a form reset
  behaves the same.
- Like React DOM, the root puts a controlled field back to its `value` or `checked` after that
  native event, once the event's compiled updates have committed. An edit the state rejects
  disappears, and in a radio group the other radios return too.
- A field whose state took the edit is not written again, so its caret and undo history stay.

Rows with conditional content mount here too when their events can be delegated, as described in
[Compiler-owned host conditionals inside keyed
rows](#compiler-owned-host-conditionals-inside-keyed-rows).

#### What keeps a root on React DOM

These keep the whole root on React DOM:

- compiled parts that still re-render through React, such as conditional sections, child component
  islands (hook-free children in the same module are inlined instead, as described below), and rows
  whose conditional content needs React-owned events;
- anything else in the tree, such as hooks, context, Suspense, portals, or props React DOM handles
  specially like `autoFocus` and `defaultValue`.

React DOM then loads on demand, and React renders the root before anything is shown. React DOM
becomes a separate chunk that only these roots request.

If a mounted compiled component later needs React (for example after a list update produces
duplicate keys), React DOM takes over and renders the root again; that root's compiled state starts
over.

Falling back is silent. The compiler report lists the components it did not compile, and
`onFallback` receives the reason for each root.

#### Fast Refresh and compiled roots

Fast Refresh applies edits only to React DOM roots, so on a development server with Fast Refresh
installed the root uses React DOM, and edits keep their usual state-preserving behaviour. Without
Fast Refresh, an edit reloads the page.

#### Keeping React DOM and passing options

Imports that also name `hydrateRoot`, default or namespace imports, dependencies, and server modules
keep React DOM. Pages that Farm.js renders and hydrates are not affected.

Set `compiledRoot: false` to keep React DOM for every root. That also compiles `onChange` rows
beside or inside conditional content, or in a list between static siblings, to the React-owned list,
which ships less code when no root mounts without React DOM. With `compiledRoot` on, those rows
compile to blocks that React renders under React DOM, as it would the React-owned list.

To pass options such as `onFallback`, call `createCompiledRoot(container, options)` from
`@farm.js/react/compiled-root`.

### Static and hybrid reactivity

Both modes keep the compiler's complete state dependency list as the correctness boundary. They also
build a reverse dependency index once, so a state update goes directly to its candidate bindings
instead of scanning every binding in the component. Both modes cache the last committed
direct-binding value and skip an identical DOM write.

`"static"` uses the full dependency list for every update. It is useful as a deterministic
comparison and diagnostic mode.

`"hybrid"` is the default because it can avoid inactive work while preserving the compiler's safe
fallback and React ownership boundaries. It additionally marks compiler-proven, multi-state
short-circuit expressions and observes the `CompilerCell.get()` calls made by those direct text,
attribute, and style readers after mount. Ordinary bindings stay entirely on the static index.

A reader such as `enabled ? activeValue : inactiveValue` subscribes to `enabled` and only the
selected value. When `enabled` changes, the reader runs and replaces its subscriptions. The
generated binding carries the internal `tracking: "dynamic"` marker; application code never manages
it.

Structural block dependencies remain compiler-defined, and unsupported expressions still fall back
to React; this option does not add a Proxy or make arbitrary JavaScript compiler-safe.

#### Hidden compiled components

When Suspense (or React 19's Activity) temporarily hides a compiled component, Farm.js retains its
pending local state and React-owned text-node snapshots. On reappearance, it synchronizes the
current committed props before rebuilding binding dependencies and drains queued updates in order.

Hiding is not treated as permanent disposal: host refs and refresh subscriptions are detached, while
component-owned state remains available for React to resume.

#### Production build cache

During a production build, identical compiler inputs can reuse results across route discovery, SSR,
and client compilation. This build-local cache:

- retains at most 128 entries and 16 MiB of source-key/result payloads (excluding JavaScript object
  overhead and active compilation work);
- isolates results from each consumer; and
- is discarded after the build, including failures.

Diagnostics and compiler reports still run for every transform. Ordinary development keeps Vite's
existing caching behavior; there is no persistent source cache, configuration flag, or added browser
runtime payload.

### Component selection

#### Automatic inference

`compiler: true` and `mode: "infer"` inspect top-level, capitalized function components in
application `.tsx` and `.jsx` modules under the project root. Dependencies in `node_modules` are not
transformed. Every eligible component is compiled; every unsupported component remains unchanged.

Use the built-in function directive to keep a specific component entirely on React:

```tsx
export function ReactOwnedEditor() {
  "use no compiler";

  // React always owns this component.
}
```

The opt-out is intentionally local. It documents a known ownership boundary without disabling the
compiler for the rest of the module.

#### Annotation mode

Annotation mode is useful for a staged rollout or a strict, reviewed set of components:

```ts
renderer: react({
  compiler: {
    mode: "annotation",
    directive: "use compiler",
    onUnsupported: "warn",
  },
}),
```

Place the configured directive inside one component to select only that component:

```tsx
export function Counter() {
  "use compiler";

  const [count, setCount] = useState(0);
  return <button onClick={() => setCount((value) => value + 1)}>{count}</button>;
}
```

Or place it at the top of a module to select every eligible component in that module:

```tsx
"use compiler";

import { useState } from "react";

export function Counter() {
  const [count, setCount] = useState(0);
  return <button onClick={() => setCount(count + 1)}>{count}</button>;
}
```

The directive name is configurable:

```ts
compiler: {
  mode: "annotation",
  directive: "use optimize",
}
```

An explicitly selected component that cannot be compiled produces a warning even when
`onUnsupported` is `"fallback"`. Explicit selection should not fail silently.

### Unsupported-component behavior

| Value        | Behavior                                                                                 | Good fit                                       |
| ------------ | ---------------------------------------------------------------------------------------- | ---------------------------------------------- |
| `"fallback"` | Keep the original React component. Inferred unsupported candidates are quiet.            | Broad automatic experimentation.               |
| `"warn"`     | Keep the React component and emit a diagnostic containing the component name and reason. | Finding missed optimization opportunities.     |
| `"error"`    | Stop the transform/build when a considered component cannot be compiled.                 | Enforcing a reviewed annotation-mode contract. |

For example, an unsupported keyed list can report:

```text
[react-compiler] KeyedList: dynamic child structures require React reconciliation; using React.
```

Use `"warn"` while exploring the compiler. Use annotation mode with `"error"` when CI should prove
that every explicitly selected component still satisfies the supported contract.

### Compiler coverage report

Console warnings are useful while editing, but a report makes compiler coverage visible across the
production browser graph where compiled DOM updates run. Enable it without changing selection or
fallback behavior:

```ts
renderer: react({
  compiler: {
    report: true,
  },
}),
```

After a successful build, Farm.js writes `.farm/react-compiler.json`:

```json
{
  "version": 1,
  "summary": {
    "modules": 2,
    "componentsConsidered": 4,
    "compiled": 2,
    "fallback": 2,
    "keyedArrayAppendHints": 1,
    "keyedArrayFilterHints": 1,
    "keyedArrayPrependHints": 1,
    "keyedArrayPositionHints": 1,
    "keyedArrayReorderHints": 1,
    "keyedArraySortHints": 1,
    "keyedArrayMappedRollingWindowChainHints": 0,
    "keyedArrayRollingWindowHints": 1,
    "keyedArraySliceHints": 1,
    "keyedCollectionUpdateHints": 3,
    "keyedIdentityTargets": 2,
    "keyedMapLookupTargets": 1,
    "keyedMembershipTargets": 1,
    "keyedMapUpdateHints": 1
  },
  "fallbackReasons": [
    {
      "count": 2,
      "reason": "dynamic child structures require React reconciliation"
    }
  ],
  "modules": [
    {
      "id": "src/Products.tsx",
      "compiled": ["ProductRow"],
      "optimizations": {
        "keyedArrayAppendHints": 1,
        "keyedArrayFilterHints": 1,
        "keyedArrayPrependHints": 1,
        "keyedArrayPositionHints": 1,
        "keyedArrayReorderHints": 1,
        "keyedArraySortHints": 1,
        "keyedArrayMappedRollingWindowChainHints": 0,
        "keyedArrayRollingWindowHints": 1,
        "keyedArraySliceHints": 1,
        "keyedCollectionUpdateHints": 3,
        "keyedIdentityTargets": 2,
        "keyedMapLookupTargets": 1,
        "keyedMembershipTargets": 1,
        "keyedMapUpdateHints": 1
      },
      "fallbacks": [
        {
          "module": "src/Products.tsx",
          "component": "ProductList",
          "reason": "dynamic child structures require React reconciliation",
          "selected": false
        }
      ]
    }
  ]
}
```

Use a different project-relative output path when CI collects artifacts elsewhere:

```ts
compiler: {
  reportFile: "artifacts/react-compiler.json",
}
```

Report paths cannot be absolute or escape the project root. Reporting is observability only: it
does not make unsupported components fail. Use `onUnsupported: "error"` when failure is the desired
policy.

#### Report fields

Three summary fields count components:

| Field                  | Counts                                 |
| ---------------------- | -------------------------------------- |
| `componentsConsidered` | Candidates selected by the active mode |
| `compiled`             | Components using the AOT runtime       |
| `fallback`             | Candidates left on React               |

The remaining fields count keyed-list optimizations. The same counts appear per module.

| Field                                     | Counts                                                                                                                                                             |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `keyedIdentityTargets`                    | Row bindings that can update by looking up the previous and next key directly                                                                                      |
| `keyedMapLookupTargets`                   | Row bindings that can update from changed primitive values in a local native `Map`                                                                                 |
| `keyedMembershipTargets`                  | Row bindings that can update from the changed members of a local native `Set`                                                                                      |
| `keyedCollectionUpdateHints`              | Proven native Set/Map mutation sites that can carry their executed keys to the runtime                                                                             |
| `keyedMapUpdateHints`                     | Map calls where the compiler proved that a direct keyed collection can report its changed row indexes while one or more consecutive immutable `map()` stages run   |
| `keyedArrayAppendHints`                   | Setter sites where the compiler proved a direct keyed array append and can hand the appended suffix to the runtime                                                 |
| `keyedArrayFilterHints`                   | Concise or single-return block-bodied keyed-array filter sites that can report removed positions                                                                   |
| `keyedArrayPrependHints`                  | Setter sites where the compiler proved a direct keyed array prepend and can hand the new prefix to the runtime                                                     |
| `keyedArraySliceHints`                    | Direct keyed-array slices whose compiler-safe bounds identify one exact retained interval after runtime validation                                                 |
| `keyedArrayPositionHints`                 | Compiler-proven native keyed-array insertions, single or contiguous-range removals, single-row replacements, and exact-window replacements with a guarded position |
| `keyedArrayReorderHints`                  | Native keyed-array reverse steps whose complete permutation can be validated, including steps after a supported filter/slice prefix                                |
| `keyedArraySortHints`                     | Native keyed-array sort steps whose resulting permutation can be validated without rebuilding keyed rows, including steps after a supported filter/slice prefix    |
| `keyedArrayMappedRollingWindowChainHints` | Rolling steps retained across compiler-proven multi-window same-key map chains                                                                                     |
| `keyedArrayRollingWindowHints`            | Direct keyed-array updates that retain a proven sliced tail and append an incoming suffix                                                                          |

In a fallback entry, `selected` is `true` when an annotation explicitly requested compilation.

Module paths are relative to the project root, and the output is sorted and contains no timestamp,
so CI can compare reports without machine-specific noise.

### Current supported contract

The current compiler deliberately supports a smaller subset than general React. A component must
satisfy all of these rules:

| Area                | Current supported shape                                                                                                                                                          |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Component discovery | A top-level, capitalized function declaration, function expression, or arrow component in application `.tsx` or `.jsx`.                                                          |
| Function shape      | Synchronous, non-generator, non-generic block body with zero parameters, one props identifier, or object props destructuring without computed keys.                              |
| Props               | Object destructuring supports shorthand names, aliases, defaults, nested object and array patterns, and rest. Referenced primitive values join the dependency graph after mount. |
| Body                | Top-level hook declarations, compiler-safe derived values and named handlers in any order (a derived value cannot read a later state), then one unconditional JSX return.        |
| State               | `const [value, setValue] = useState(initial)`, including lazy initializers, multiple cells, and queued functional updates.                                                       |
| Memoization         | `useMemo(() => value, deps)` and `useCallback(handler, deps)` whose dependency array names every state, prop, and local they read; read as the value or handler itself.          |
| Refs                | `const ref = useRef(initial)`, read and written in handlers, and attached with `ref={ref}` to a static element below the root (not inside a list or conditional).                |
| Effects             | `useEffect` and `useLayoutEffect` with a synchronous callback and an array of names; they close over the render and run after the DOM update.                                    |
| Context             | `const value = useContext(Context)` or React 19 `use(Context)`, or a destructuring with literal defaults, for a module-level context, with destructured props or none.           |
| Root                | Exactly one lowercase host JSX element such as `button`, `section`, `input`, or `div`.                                                                                           |
| Tree                | A statically known host tree around eligible conditional, keyed-list, compiled keyed-row, and component-island boundaries.                                                       |
| Text bindings       | State-driven text in a leaf host element.                                                                                                                                        |
| Attribute bindings  | Basic attributes, controlled form properties, and individual properties in one inline `style` object.                                                                            |
| Events              | Inline handlers and `const` or function-declaration handlers, including async ones, plus inline synchronous events in eligible host-only keyed rows.                             |
| Conditional blocks  | Logical/ternary host branches, or fragments of host elements, in dedicated containers or direct ranges among static host siblings, including the component root.                 |
| Keyed lists         | Item-keyed maps and imported `List`, including safe collection pipelines; eligible rows use direct bindings and recursive host-only conditions.                                  |
| Range siblings      | Stable host siblings beside ranges may patch leaf text, attributes, `className`, and individual inline style properties.                                                         |
| Component islands   | Stable imported or module-level component identifiers with explicit compiler-safe props and no JSX children, spread, `ref`, or `key`.                                            |

This component is eligible:

```tsx
"use client";

import { useState } from "react";

interface StatusButtonProps {
  initial?: number;
  label: string;
}

export function StatusButton({ initial = 0, label: title }: StatusButtonProps) {
  const [count, setCount] = useState(initial);
  const [active, setActive] = useState(false);
  const visibleCount = Math.max(0, count);
  const statusClass = active ? "active" : "idle";
  const visibleLabel = `${title}: ${String(visibleCount)}`;

  function update() {
    setCount((value) => value + 1);
    setActive((value) => !value);
  }

  return (
    <button
      aria-pressed={active}
      className={statusClass}
      data-count={visibleCount}
      onClick={() => update()}
      style={{ opacity: active ? 1 : 0.6 }}
    >
      {visibleLabel}
    </button>
  );
}
```

The compiler records separate dependencies for `count` and `active`. Changing `count` does not
reevaluate bindings that depend only on `active`, and vice versa.

#### Derived values

Derived values are expanded into the generated bindings, so they do not create a runtime scope or
force a component rerender. They may use:

- literals, props, state, operators, optional/member access, conditionals, templates, and earlier
  derived values;
- a small call whitelist: `Boolean`, `Number`, `String`, `JSON.stringify` (without a replacer
  function or array), and `Math.abs`, `ceil`, `floor`, `max`, `min`, `round`, `sign`, and `trunc`.

Safe keyed collections additionally accept the non-mutating pipeline described below. The `length`
of such a pipeline is a derived number, so a count such as
`const open = todos.filter((todo) => !todo.done).length` can feed text, attributes, and other
derived values.

A name is not treated as built-in when the component shadows it. Outside that pipeline, application
helpers, prototype methods, `Math.random`, optional calls, assignments, identity-bearing object or
array literals, functions, JSX, constructors, and other unproven expressions still fall back to
React.

#### Props and named handlers

For destructured props, the original component wrapper still performs JavaScript destructuring on
every parent render. Defaults therefore apply only to `undefined`, aliases keep their normal local
names, and the resolved values are passed to the compiled definition.

A named handler can be a `const` function or function declaration, synchronous or async. It is
expanded when passed directly to a JSX event or called from that event's inline function, including
arguments such as `onClick={() => select(productId)}`.

These still fall back to React: calling a named handler while producing the event prop, exposing it
as a child, using it outside an event, or making it a generator or generic.

A handler that can run code later, because it awaits or contains a nested function such as a
`setTimeout` callback, reads each state value and prop it uses once, when it starts. Code after an
`await` therefore sees the values from the render that created the handler, as it does in React.

#### Context reads

A compiled component reads context through React. The component's own function runs each
`useContext` or `use` declaration as written, so the nearest provider applies, and passes the names
it binds to the compiled component as props.

When the provider changes:

- a string, number, boolean, bigint, `null`, or `undefined` value patches the bindings that read it
  without rendering the component again;
- an object or function value renders it through React, as a changed object prop does.

A custom hook call such as `const theme = useTheme()` counts as a context read when the hook:

- is defined in the same module;
- takes no parameters; and
- only reads context with `useContext` or `use`, optionally throwing when the value is missing,
  before returning it.

Destructure the fields you read, as in `const { tone } = useContext(Theme)`, to keep them on the
patch path. A root without React DOM cannot run hooks, so a root whose tree reads context renders
with React DOM.

#### Primitive prop cells

Flat destructured props referenced by the compiled render are assigned read-only cells after the
component's local state cells. The compiler includes those cell indexes in ordinary text,
attribute, style, conditional, keyed-range, and component-island dependencies. For example:

```tsx
export function Total({ label, price, quantity, enabled }: TotalProps) {
  const [discount, setDiscount] = useState(0);
  const total = price * quantity - discount;

  return (
    <section data-enabled={enabled}>
      <strong>
        {label}: {total}
      </strong>
      {enabled && <span>Ready</span>}
      <button onClick={() => setDiscount((value) => value + 1)}>Discount</button>
    </section>
  );
}
```

When `label`, `price`, `quantity`, or `enabled` changes to another primitive, React commits the
parent update, the compiled wrapper returns its already-mounted element, and the runtime commits
the new prop cells. Only dependent targets or blocks refresh. `discount` and a prop change in the
same turn share one coherent flush, so `total` observes both newest values.

The optimization is deliberately runtime-guarded. No extra option or annotation is required.

- If any tracked value is an object, array, function, symbol, React element, or `children`, the
  definition runs through normal React rendering and reconciliation for that update.
- Components using an identifier props parameter also retain the existing React prop path; flat
  destructuring is the current proof boundary.
- Props used only as `useState` initializers keep React's normal initialize-once semantics and are
  not turned into live state replacements.

Stateful styles use one inline object literal. The compiler creates a separate binding for each
state-dependent camelCase property or CSS custom property, so changing `opacity` does not rewrite
an unrelated `width`. Style spreads, methods, computed names, and conditional whole objects remain
on React because their final property set or precedence can change.

### Conditional DOM blocks

The compiler can isolate logical and ternary child structures when their positions are known at
build time. This optimization is automatic for components selected by the compiler configuration. It
does not require a conditional component, a new annotation, or another option.

```tsx
export function StatusPanel() {
  const [loading, setLoading] = useState(false);
  const [enabled, setEnabled] = useState(true);
  const [updates, setUpdates] = useState(0);

  return (
    <article data-update={updates}>
      <header>Status</header>
      {loading && <p>Loading update {updates}…</p>}
      <section>Stable content · update {updates}</section>
      {enabled ? <strong>Enabled at {updates}</strong> : <span>Disabled at {updates}</span>}
      <footer>
        <button onClick={() => setUpdates((value) => value + 1)}>Update values</button>
        <button onClick={() => setLoading((value) => !value)}>Toggle loading</button>
        <button onClick={() => setEnabled((value) => !value)}>Toggle status</button>
      </footer>
    </article>
  );
}
```

How the blocks update:

- **At build time,** Farm.js records each condition's state cells and prepares a descriptor plus
  exact text/attribute/style bindings for every host branch. It also counts the static host elements
  before each range and after the final range.
- **On the first render,** React still creates the complete initial tree during client rendering,
  SSR, or hydration.
- **After mount,** Farm.js adopts the original container, its static siblings, and any active
  branches. It does not add a wrapper, comment marker, or hydration attribute.
- **When an update keeps the same branch,** Farm.js patches only that branch's changed bindings and
  preserves its DOM identity.
- **When the condition changes,** Farm.js inserts, removes, or replaces only that range.

Multiple ranges are evaluated from one state snapshot and committed from right to left, so adjacent
empty ranges and simultaneous changes keep their original order. Root attributes and ordinary
bindings such as `data-update` above continue to patch the same physical root. The user component
and unchanged static siblings do not execute or remount.

The compiler-owned path is deliberately narrow:

- **Container.** A nested or component-root lowercase host container may contain one or more
  eligible direct conditionals separated by statically known host siblings. A nested container needs
  at least two meaningful children; the existing dedicated one-child optimization handles the
  smaller shape.
- **Siblings.** Every other direct child is a lowercase host subtree. Its text and ordinary
  attributes may use supported bindings, and its event handlers remain React events. Fragments,
  custom components, or another dynamic structure beside a range keep that container on the
  React-owned path.
- **Branches.** Every non-empty branch has one lowercase HTML root and a statically known host-only
  descendant tree. Text, attributes, and individual inline style properties may use supported
  expressions.
- **React-owned shapes.** Branch events, `key`, custom components, fragments, refs, SVG,
  `dangerouslySetInnerHTML`, JSX spreads, interactive keyed rows, unsupported direct-child
  structures, and dynamic text mixed beside nested elements require React ownership.
- **Empty branches.** A ternary may use `null` or `false` for an empty branch. For logical `&&`, a
  numeric falsy value such as `0` can be visible React output, so the runtime remounts that
  container through React instead of incorrectly treating it as empty.
- **Expressions.** The test and every prepared binding must use the same deterministic expression
  subset as other compiler bindings.

A dedicated host container whose conditional is its only meaningful child uses the same branch
descriptor and update behavior. It remains useful when a branch needs one fixed mounting location:

```tsx
<div>{loading && <p>Loading…</p>}</div>
```

### Recursive compiler-owned host blocks

An eligible compiler-owned branch may contain more eligible host-only blocks:

```tsx
<div className="panel-slot">
  {open ? (
    <section>
      <header>Inbox</header>
      <div>{loading && <p>Loading…</p>}</div>
      <ul>
        <li>Fixed row</li>
        {messages.map((message) => (
          <li key={message.id}>{message.title}</li>
        ))}
      </ul>
    </section>
  ) : (
    <aside>Closed</aside>
  )}
</div>
```

The outer `open` condition, nested `loading` range, and keyed `messages` range receive globally
unique block IDs and separate dependency lists. Updating `loading` touches only its host range.
Updating `messages` reuses matching rows, patches their prepared bindings, and applies LIS moves.
Neither update reruns the component or replaces the outer `section`.

If an outer condition and a descendant change in the same microtask, the scheduler commits the
outer block first and suppresses the now-redundant child refresh. Removing an outer branch cleans
every descendant subscription before removing its DOM. Reopening it creates the selected host tree
from current compiler cells, so updates made while closed cannot become stale work.

This recursive path is intentionally host-only:

- Nested conditional ranges may recurse again.
- A nested container may own one or more non-interactive keyed ranges separated by static host
  siblings.
- Hooks, custom components, branch events, refs, SVG, fragments, dangerous HTML, interactive rows,
  or unsupported structure inside an inner keyed row keep React ownership.

React still renders the initial client/SSR tree, hydrates it, reports recoverable mismatches, and
handles every fallback. Duplicate runtime keys or invalid adopted DOM remount the affected outer
container through React; descendant dependencies remain live after that handoff.

### Mixed conditional and keyed ranges

A safe host container may interleave both range kinds in their original order:

```tsx
<section>
  <header>Inventory</header>
  {loading && <p>Loading…</p>}
  <i>Rows</i>
  {items.map((item) => (
    <article key={item.id}>{item.label}</article>
  ))}
  {error ? <strong>Error</strong> : <span>Ready</span>}
  <footer>End</footer>
</section>
```

The compiler emits one mixed-range descriptor rather than competing conditional and list
controllers. Each slot records its kind and the number of static host siblings before it.

On an update, every condition and collection is read from one compiler-cell snapshot:

- Conditional slots mount, replace, or remove one host branch.
- Keyed slots reuse their per-key instances and run LIS independently.
- Reconciliation proceeds from right to left, preserving the exact order when adjacent ranges become
  empty, grow, or change together.

Static header, divider, and footer nodes are never used as synthetic markers and retain their DOM
identity.

#### Stateful static siblings

Those structurally stable siblings may still contain stateful values:

```tsx
<section>
  <header className={loading ? "busy" : "ready"}>{title}</header>
  {loading && <p>Loading…</p>}
  <i data-count={items.length}>Rows: {items.length}</i>
  {items.map((item) => (
    <article key={item.id}>{item.label}</article>
  ))}
  <footer style={{ opacity: enabled ? 1 : 0.5 }}>{summary}</footer>
</section>
```

The build records each sibling binding by static segment, sibling position inside that segment, and
nested host path. Unlike a live `children[index]` address, that coordinate does not shift when an
earlier condition mounts or when an earlier keyed range inserts, removes, or reorders rows.

One compiler flush can therefore patch the header, divider, and footer while also reconciling every
dynamic range, without rerunning the owner or replacing those siblings. Supported bindings are safe
leaf text, ordinary attributes, `className`, and individual properties in one inline style object.

#### Recursion inside mixed ranges

Safe host-only conditionals and keyed ranges may recurse inside a mixed branch or row. Every syntax
site still receives one globally unique block ID and a parent link, so an affected outer mixed block
suppresses redundant descendant refreshes.

Removing a branch or keyed row cleans its nested mixed subscriptions before removing DOM. Recreating
it reads current state, preventing hidden or removed work from becoming stale.

Stateful static-sibling bindings use the same mechanism inside recursively compiled branches and
keyed rows; row-local bindings close over the current row descriptor and are rebound when a
surviving keyed row receives a new item value.

#### Mixed-range requirements

This path requires at least one conditional and one keyed `.map(...)` or `List` range in the same
lowercase host container. Every dynamic branch and row must have a statically known host tree and a
stable item-derived key.

These keep or transfer that complete container to React:

- Hooks, custom components, events inside branches or rows, controlled forms, refs, SVG, fragments,
  spreads, or dangerous HTML;
- duplicate runtime keys or numeric logical output;
- an invalid hydration/adoption shape.

Parent prop and Fast Refresh changes also remount the container through React so the compiler never
retains stale closures or static markup.

Static siblings remain plain lowercase host trees; lifecycle-sensitive components, Hooks, refs,
controlled forms, events requiring compiler DOM ownership, or unproven expressions retain the
existing React fallback.

#### React-owned conditional fallback

The existing React-owned conditional boundary remains the fallback for supported complex shapes. It
can contain event handlers, nested host conditionals, keyed lists, and component islands while still
skipping the surrounding compiled component. Unsupported roots or unprovable behavior keep the
complete original React component.

A parent-prop update, Fast Refresh, invalid adopted DOM, or numeric logical output remounts the
affected range container through React before direct updates resume. In every tier, React remains
responsible for delegated events, error boundaries, Strict Mode, SSR, and hydration semantics.

### Compiled keyed rows and React list boundaries

The compiler automatically recognizes a direct keyed map in a safe, statically known container:

```tsx
export function Inventory() {
  const [items, setItems] = useState(initialItems);

  return (
    <ul>
      {items.map((item) => (
        <li key={item.id}>{item.label}</li>
      ))}
    </ul>
  );
}
```

This dedicated `ul` has one meaningful child and each row is a host-only tree. Farm.js can therefore
prepare the row's host descriptor, key reader, and exact text, attribute, and style bindings at
build time. React still creates the initial elements during client render or hydration. After the
component mounts, Farm.js adopts those elements as keyed row instances.

Updating `items` then does not execute `Inventory` or its JSX row-render callback:

- Surviving rows are found by key and their prepared bindings are patched directly.
- Missing keys remove only their row, and new keys create only their prepared host tree.
- During a reorder, Farm.js calculates the longest increasing subsequence (LIS) of the old row
  positions. Rows in that subsequence stay in place; only the other surviving rows move.

LIS is a runtime move planner over compiler-prepared rows, not a claim that the future contents of
an array are known at build time. For example, changing `[A, B, C, D]` to `[D, A, B, C]` keeps
`[A, B, C]` as the LIS and moves only `D`. Reversing four rows needs three moves because the LIS has
length one.

Insertions and removals still do their necessary DOM work; LIS only minimizes moves among surviving
keys.

When an update keeps every row and changes only a few positions, such as swapping two rows, Farm.js
compares the new keys with the committed order position by position, confirms that the changed
positions only trade rows among themselves, and plans moves over those positions alone. A swap moves
two rows without building a set of every key. Every row's bindings are still reread, as React would
rerender them.

#### Key-directed selection updates

A separate state or primitive prop often identifies one active row while the collection itself
does not change:

```tsx
const [selectedId, setSelectedId] = useState<string | null>(null);

<tbody>
  {rows.map((row) => (
    <tr
      aria-selected={row.id === selectedId}
      className={row.id === selectedId ? "selected" : ""}
      key={row.id}
    >
      <td>{row.label}</td>
    </tr>
  ))}
</tbody>;
```

For an exact `===` or `!==` comparison against the same expression used by `key`, the compiler
records which state or primitive-prop cell supplies the target. After mount, changing `selectedId`
looks up the previously selected key and the next selected key in the existing row-instance map.

Only those rows evaluate the affected class, attribute, style, or leaf-text binding. A 20,000-row
selection therefore performs at most two row-binding evaluations instead of scanning all 20,000
rows. The component and its `map()` callback still do not rerun.

No option or component primitive is required. The compiler report exposes the number of emitted
row-binding proofs as `keyedIdentityTargets`.

**Requirements.** This proof is intentionally narrow:

- The target must be read only as an operand of strict key comparisons.
- The binding must have no second reactive dependency.
- The target must not also change the collection or its key projection.
- The runtime accepts only string, number, bigint, or nullish targets.

Object, array, boolean, ambiguous, mixed structural, React-owned, nested-block, and unsupported
expressions use the existing complete evaluation or React fallback. Missing keys are safe and simply
patch no next row.

**Bundle size.** For plain keyed rows using only one target kind, the compiler includes only that
kind's target runtime: identity, Set membership, or Map lookup. Identity-only selection does not
retain the Set/Map snapshot machinery. These paths keep two target snapshot maps instead of six.

Rows combining target kinds, row conditionals, nested host blocks, or structural update hints
continue using the complete runtime. This changes bundle and bookkeeping costs, not eligibility,
update semantics, or the normal React fallback; there is no new option to enable.

#### Key-directed Set membership updates

Multi-selection usually keeps several row keys in local state:

```tsx
const [markedIds, setMarkedIds] = useState(() => new Set<number>());

<tbody>
  {rows.map((row) => (
    <tr data-marked={markedIds.has(row.id)} key={row.id}>
      <td>{row.label}</td>
    </tr>
  ))}
</tbody>;
```

For an exact `localSet.has(rowKey)` binding, the compiler records the local state cell and the row
key expression. The runtime snapshots the previous and next members and computes their symmetric
difference.

Only rows whose membership changed evaluate that binding. Replacing two marked keys in a 20,000-row
table therefore touches at most four matching row instances instead of scanning every row. The
component and its `map()` callback do not rerun.

No option or component primitive is required. The report exposes the emitted binding count as
`keyedMembershipTargets`.

**Requirements.** The proof accepts only a direct `has()` call on one local `useState` value with
the exact expression used by `key`. At runtime, targeting requires an ordinary native `Set`
containing only string, number, bigint, or nullish members.

Set subclasses, proxies, own `has` overrides, object members, different row fields, extra reactive
dependencies, React-owned rows, nested blocks, and structural key dependencies do not use this path.

If a runtime value fails the native-Set guard, that keyed boundary returns to React before compiled
bindings are evaluated. This keeps custom collection semantics and error handling under React
ownership.

#### Key-directed Map lookup updates

Per-row status and metadata often live in a local Map rather than on the row objects:

```tsx
const [statusById, setStatusById] = useState(() => new Map<number, string>());

<tbody>
  {rows.map((row) => (
    <tr data-status={statusById.get(row.id) ?? "none"} key={row.id}>
      <td>{row.label}</td>
    </tr>
  ))}
</tbody>;
```

For an exact `localMap.get(rowKey)` binding, the compiler records the local state cell and row-key
expression. The runtime snapshots the previous and next entries and compares mapped values with
`Object.is`. Only keys whose visible lookup result changed evaluate the row binding.

Status text, validation messages, progress attributes, classes, and styles can therefore update
without evaluating the same lookup for every row. The component and its `map()` callback do not
rerun.

Snapshot comparison still visits Map entries; this optimization removes the full row-binding and
DOM-target scan, not the application's Map construction or the runtime's entry comparison.

No option or component primitive is required. The report exposes the emitted binding count as
`keyedMapLookupTargets`.

**Requirements.** The proof accepts one local `useState` dependency and a direct `get()` call with
the exact expression used by `key`. At runtime, targeting requires an ordinary native `Map` with:

- string, number, bigint, or nullish keys; and
- string, number, bigint, boolean, or nullish values.

Map subclasses, proxies, own `get` overrides, object values, different row fields, extra reactive
dependencies, React-owned rows, nested blocks, and structural key dependencies do not use this path.
A failed runtime guard returns that keyed boundary to React before compiled bindings run.

**Refreshing several rows.** When a key-directed identity, Set-membership, or Map-lookup refresh
selects multiple binding updates, the runtime prepares every selected value and resolves every
selected DOM target before committing the batch. A reader failure in a later selected row therefore
leaves earlier rows untouched, while an invalid target uses the complete React fallback.

Preparation retains the same changed-key set; it does not scan unaffected rows. Single-binding
refreshes retain the direct path.

#### Producer-side Set and Map deltas

The Set-membership and Map-lookup paths above normally compare complete previous and next
snapshots to discover which keys changed. Farm.js can remove that second collection scan when it can
prove a compiler-owned immutable functional update:

```tsx
setMarkedIds((current) => {
  const next = new Set(current);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
});

setStatusById((current) => new Map(current).set(id, "ready"));
```

The JavaScript written by the application still creates and mutates its fresh collection, so
`new Set(current)` and `new Map(current)` retain their normal cost and semantics. Farm.js removes
only the runtime's rescan:

1. At build time, the compiler wraps only proven native `Set.add`, `Set.delete`, `Map.set`, and
   `Map.delete` calls.
2. The generated metadata contains the keys whose mutations actually executed.
3. At commit, the runtime validates those keys against the previous collection and updates only
   matching keyed-row bindings instead of walking every old and new entry to rediscover the delta.

Supported updaters:

- concise `new Set(current).add(key)` and `new Map(current).set(key, value)` updaters;
- a block updater that may clone `current` once into a `const`, read `has`, `get`, or `size`,
  perform native mutations, and return `current`, that clone, or a fresh same-kind collection.

Queued functional updates compose. Runtime snapshots use persistent change overlays and compact
after a bounded chain, so repeated updates do not build an unlimited lookup history.

**Requirements.** The proof requires a native collection created by the same local `useState`
declaration. Every setter use for that state must be either a fresh same-kind replacement or a
proven updater.

Direct state mutation, unknown setter results, state or draft escape, draft aliases, shadowed
constructors, collection subclasses/proxies, object keys, and object Map values disable the delta
path. A failed proof keeps the existing full snapshot comparison; a failed runtime safety check
returns the boundary to React before compiled binding reads.

This is an internal optimization and adds no component, directive, or configuration. Reports expose
the number of wrapped native mutation sites as `keyedCollectionUpdateHints`.

#### Mutation-aware same-order updates

The compiler can remove the runtime's second full-row scan for a common immutable update:

```tsx
setItems((current) =>
  current
    .map((item) => (item.id === targetId ? { ...item, label: nextLabel } : item))
    .map((item) => (item.id === targetId ? { ...item, selected: !item.selected } : item)),
);
```

This needs no option or component primitive. At build time, Farm.js recognizes a functional setter
on the direct `useState` collection used by a compiled keyed map or `List`.

**The setter** may be concise or use a block containing exactly one value-returning `return`, and
that returned expression may contain one or more consecutive `map()` calls. Extra updater
statements, conditional returns, or a missing return keep complete keyed reconciliation.

**Every mapper** must be an inline arrow whose returning paths are conditional: at least one path
returns the original item and another returns a new object that spreads that item. This may be:

- a concise expression; or
- a structured block made from fully returning `if` or `switch` branches plus immutable local
  `const` aliases. Each alias needs a simple identifier and a compiler-safe initializer.

**A `switch`** needs one `default`, a complete return from every case, and no trailing statements.
Consecutive empty case labels may share the next fully returning body; a case that executes anything
before falling through, or a final label with no body, is rejected. Its discriminant, case tests,
conditions, and replacement values must use the same safe expression subset. For example:

```tsx
setItems((current) =>
  current.map((item) => {
    switch (item.status) {
      case "draft":
      case "queued":
        return { ...item, label: draftLabel };
      case "published":
        return { ...item, label: publishedLabel };
      default:
        return item;
    }
  }),
);
```

Every native `map()` still runs and is still O(n). After the complete chain succeeds, Farm.js:

1. compares the committed and final item identities once;
2. validates the final key and position for every changed row; and
3. patches each final row once.

Intermediate arrays never receive DOM work. The optimization removes the runtime's second full
key-and-binding scan rather than removing the application's map work. Multiple hinted functional
updates queued in one compiler flush are combined.

**Fallbacks.** Farm.js preserves each source property lookup and call. It records metadata only
after an exact native `Array.prototype.map` succeeds on ordinary dense arrays. Native results and
thrown mapper or method errors are preserved.

These use the existing complete keyed reconciliation and LIS path:

- a custom method, sparse or subclassed array, or failed runtime check;
- an unsupported mapper anywhere in the chain;
- a changed key, insert, removal, reorder, or relevant second dependency;
- derived collections, non-functional setters, or referenced callbacks;
- mutable or destructured local declarations, effectful initializers, or other intermediate
  statements;
- partial or dangling fallthrough, mutating replacements, and other unproven shapes.

This is an optimization hint, not a new correctness contract or a way to bypass React fallback
behavior. The compiler report exposes the number of prepared map calls as `keyedMapUpdateHints`. The
hint runtime is retained only in modules where at least one such call is emitted; direct-only and
ordinary keyed builds do not import that capability.

#### Keyed array append hints

A direct keyed `useState` array can also avoid rescanning all existing rows for common immutable
appends:

```tsx
setItems((current) => [...current, nextItem]);
setItems((current) => [...current, ...nextItems]);
setItems((current) => {
  return [...current, ...nextItems];
});
```

**At build time,** Farm.js recognizes a concise functional setter or a setter block containing
exactly one direct value-returning `return`. Its returned array literal must start with exactly
`...current` and have at least one trailing item or spread.

The application still creates its normal immutable array. Generated metadata connects that result to
the last committed array and records where its appended suffix begins. Queued functional appends
form one validated chain.

**At update time,** existing keyed rows already have the same item, key, and index. Farm.js
therefore reads keys, descriptors, and bindings only for the appended suffix, creates only those
host rows, and inserts them together with a document fragment. It does not rerun the owner component
or touch the existing row DOM.

**Fallbacks.** The proof is intentionally narrow. Both values must be native arrays. These keep
complete keyed reconciliation:

- middle insertion, removal, direct replacement, or a copy with no appended entries;
- updater blocks with extra statements, conditional returns, or no value-returning `return`;
- duplicate keys;
- React-owned or nested host-block rows, row conditionals, and rows whose bindings read the
  collection itself.

Keys that read the collection also prevent the compiler from emitting the hint. A preceding unhinted
update, an unrelated dirty dependency, or any failed source/length check also discards the hint.
These fallbacks preserve normal React behavior; the syntax does not opt the component into a
different correctness model.

The compiler report exposes emitted sites as `keyedArrayAppendHints`, and the hinted runtime is
retained only when a module emits at least one append or same-order map hint.

**After a removal.** Adjacent removal and append setters can share the same committed-row proof:

```tsx
setItems((current) => current.filter((item) => item.id !== expiredId));
setItems((current) => [...current, incoming]);

setItems((current) => current.slice(start, end));
setItems((current) => [...current, ...incoming]);

setItems((current) => current.slice(start, end));
setItems((current) => [...current, incoming]);
setItems((current) =>
  current.map((item) => (item.id === targetId ? { ...item, label: nextLabel } : item)),
);

setItems((current) => current.filter((item) => item.id !== expiredId));
setItems((current) =>
  current.map((item) => (item.id === targetId ? { ...item, label: nextLabel } : item)),
);
setItems((current) => [...current, incoming]);
```

The setters still execute in order and still create their normal native arrays. Before changing the
DOM, Farm.js validates the original committed token, every filter or slice survivor, the complete
final length, and every incoming key. Then:

1. It prepares all incoming keys, descriptors, bindings, and detached host rows first.
2. Only then does it remove rejected rows, update survivor indexes, and append the new suffix in one
   fragment.

Existing survivors are neither rebound nor recreated, and additional adjacent append setters are
collapsed into the same final suffix. This keeps the unavoidable native filter or slice work while
removing the keyed runtime's second full scan.

**With maps.** One or more immediately adjacent safe same-key `map()` setters may run between the
filter or slice and the append, after the append, or in both positions. A safe map may also precede
the structural removal. Farm.js carries the original survivor indices or retained interval through
those native maps and records each replacement against its committed row.

Before touching the DOM it validates the complete dense result, every survivor identity, every
changed key and binding, and every incoming row. It then removes only rejected rows, patches only
changed survivors, and creates the suffix from its final values. The owner stays mounted, survivor
DOM identity is preserved, and the suffix is appended once.

**Fallbacks for composed chains.** Only concise updater results and blocks with one direct
value-returning `return` that form one direct chain for the same state array are linked. The row and
key must be compiler-owned and index-independent. These keep complete React reconciliation before a
DOM write:

- a reorder in the structural-append chain;
- an unsupported or non-adjacent map, or an unhinted update to that state;
- another dirty row dependency, or a collection-reading binding;
- a custom, sparse, or subclassed array, or a nested or React-owned row;
- a duplicate final key, or reuse of any committed key in the appended suffix.

A mapped survivor whose key changes also falls back before mutation. No API or configuration is
added. Compiler reports use the existing `keyedArrayFilterHints`, `keyedArraySliceHints`, and
`keyedArrayAppendHints` counts, and modules without both accepted operations omit the composed
runtime.

#### Keyed array prepend hints

A direct keyed `useState` array can avoid rescanning every existing row when new items are inserted
at the beginning:

```tsx
setItems((current) => [nextItem, ...current]);
setItems((current) => [...nextItems, ...current]);
setItems((current) => {
  return [...nextItems, ...current];
});

setItems((current) => current.filter((item) => item.id !== expiredId));
setItems((current) => [nextItem, ...current]);

setItems((current) => current.slice(start, end));
setItems((current) => [...nextItems, ...current]);

setItems((current) => current.filter((item) => item.id !== expiredId));
setItems((current) => [nextItem, ...current]);
setItems((current) =>
  current.map((item) => (item.id === targetId ? { ...item, label: nextLabel } : item)),
);

setItems((current) => current.slice(start, end));
setItems((current) =>
  current.map((item) => (item.id === targetId ? { ...item, label: nextLabel } : item)),
);
setItems((current) => [nextItem, ...current]);
```

**At build time,** Farm.js recognizes a concise functional setter or a setter block containing
exactly one direct value-returning `return`. Its returned array literal must end with exactly
`...current` and have at least one leading item or spread.

The application still creates its normal immutable array. Generated metadata connects the result to
the last committed array and records the prefix length. Multiple hinted prepends queued before one
compiler flush form one validated chain.

**At update time,** Farm.js verifies native arrays, source identity, lengths, and every existing
suffix item before changing the DOM. It reads keys, descriptors, and bindings only for the new
prefix, creates only those host rows, inserts them before the first existing row, and shifts the
stored indexes used by delegated row events. Existing row DOM is neither recreated nor rebound.

**After a removal.** An immediately adjacent compiler-proven `filter()` or bounded `slice()` may
feed one or more of these prepends. Farm.js carries the original survivor positions or retained
interval through the queued setters.

Before mutation it validates the committed token, the complete dense final array, every survivor
identity, and every prefix key, descriptor, and binding. It then removes rejected rows, inserts the
prepared prefix once, and updates survivor event indexes. Surviving rows keep their exact DOM nodes
and do not rerun their bindings.

**With maps.** One or more immediately adjacent safe same-key `map()` setters may run after the
prepend or between the removal and prepend. A safe map may also run immediately before the removal.

Farm.js carries every survivor back to its committed row, validates the complete dense result and
all final keys and bindings before mutation, then patches only changed survivors and creates the
prefix from its final mapped values. The component owner stays mounted and surviving DOM identity is
preserved.

**Fallbacks.** This proof requires compiler-owned host rows whose render callback and key do not
read the row index. These keep complete keyed reconciliation before a DOM write:

- index-aware rows, collection-derived keys, or collection-reading bindings;
- React-owned or nested host-block rows, or row conditionals;
- middle insertion or direct replacement;
- updater blocks with extra statements, conditional returns, or no value-returning `return`;
- a reordered structural chain, or an unsupported or non-adjacent map;
- duplicate final keys, or reuse of any committed key in the prefix;
- custom, sparse, or subclassed arrays;
- an unrelated dirty dependency, or any failed runtime check.

A mapped survivor whose key changes and a prepend queued after an unhinted update also fall back.

Reports expose emitted sites as `keyedArrayPrependHints`; no option or component API is added, and
modules without the accepted removal, prepend, and map chain omit its mapped runtime.

#### Keyed array slice hints

A direct keyed `useState` array can retain a known window without rescanning all surviving rows:

```tsx
setItems((current) => current.slice(1_000));
setItems((current) => current.slice(0, -1_000));
setItems((current) => current.slice(2, 8));
setItems((current) => current.slice(-5));

const trimCount = pageSize * pagesToDiscard;
setItems((current) => current.slice(trimCount));
setItems((current) => current.slice(visible.start, visible.end));
setItems((current) => {
  return current.slice(visible.start, visible.end);
});
```

**At build time,** Farm.js recognizes a concise functional setter or a setter block containing
exactly one direct value-returning `return`. The returned expression must directly call native
`slice()` with one or two safe-integer literals or compiler-safe runtime expressions:

- Identifiers, property reads, side-effect-free arithmetic and conditionals, and safe `Math` calls
  are supported.
- User-defined calls, assignments, update expressions, and other effectful forms are not
  transformed.

Farm.js preserves the original method lookup and argument evaluation order, evaluates each bound
once, and preserves the native call, coercion, return value, and thrown errors. Generated metadata
records the normalized retained interval only when every evaluated bound is already a safe integer,
and links multiple slice or filter updates queued before one compiler flush.

**At update time,** Farm.js validates the native arrays, committed source, queued lengths, interval,
and surviving item identities before changing the DOM. It removes only rows outside the interval,
updates stored indexes used by delegated row events, and preserves every surviving element. A
slice-only chain does not reread surviving keys, descriptors, or bindings, and the owner component
does not rerun.

**Fallbacks.** The proof requires compiler-owned host rows whose render callback and key do not
observe the row index. These keep complete keyed reconciliation:

- effectful bound expressions;
- evaluated bounds that are fractional, non-numeric, or otherwise not safe integers;
- `slice()` without a bound, or a literal no-op `slice(0)`;
- updater blocks with extra statements, directives, conditional returns, or no value-returning
  `return`;
- chained updaters, custom slice methods, or sparse or subclassed arrays;
- collection-derived keys, collection-reading bindings, React-owned row structures, nested host
  blocks, or row conditionals;
- unrelated dirty dependencies, and failed runtime validation.

A runtime bound that evaluates to a no-op still preserves the native result and uses complete
reconciliation. These checks make the metadata an optional optimization rather than a new behavior
contract.

No configuration or component primitive is added. Reports expose emitted sites as
`keyedArraySliceHints`; slice reuses the existing removal-hint runtime so it does not add another
structural runtime combination.

#### Keyed array rolling-window hints

Queues, logs, charts, and fixed-size feeds often expire a prefix while adding new rows:

```tsx
setItems((current) => [...current.slice(1), nextItem]);
setItems((current) => [...current.slice(1_000), ...nextItems]);

const trimCount = pageSize * pagesToExpire;
setItems((current) => [...current.slice(trimCount), ...nextItems]);
setItems((current) => {
  return [...current.slice(trimCount), ...nextItems];
});
```

**At build time,** Farm.js recognizes a concise functional setter or a setter block containing
exactly one direct value-returning `return`. The first array entry must spread a direct native
`current.slice(bound)`, and the remaining entries must be compiler-safe incoming values.

The single bound may be a safe-integer literal or a compiler-safe runtime expression: identifiers,
property reads, side-effect-free arithmetic and conditionals, and safe `Math` calls are supported.
The application still performs the same slice and array construction. Farm.js preserves method
lookup and argument evaluation order, evaluates the bound once, and records only metadata that
connects the final array to its committed source and retained interval.

**At update time,** Farm.js validates native arrays, the complete metadata chain back to the
committed source token, the exact retained tail, every retained item identity, and every final
incoming key before changing the DOM. Then:

- Multiple rolling setters queued before one compiler flush collapse into one cumulative prefix
  removal.
- Rows introduced by an earlier setter are created only if they remain in the final suffix.
- Farm.js removes the expired committed prefix, updates stored event indexes, preserves every
  retained element, and creates only that final incoming suffix.

Incoming keys are checked against the complete committed window; reusing an expired key takes full
keyed reconciliation so React key identity is preserved.

**With maps.** Safe same-key maps may be immediately adjacent before, after, or between one or more
rolling setters in the same synchronous setter segment:

```tsx
setItems((current) =>
  current.map((item) => (item.id === editedId ? { ...item, label: nextLabel } : item)),
);
setItems((current) => [...current.slice(trimCount), ...nextItems]);
setItems((current) =>
  current.map((item) => (item.id === selectedId ? { ...item, selected: true } : item)),
);
setItems((current) => [...current.slice(secondTrimCount), ...laterItems]);
setItems((current) =>
  current.map((item) => (item.id === editedId ? { ...item, status: "ready" } : item)),
);
```

Each map may use a compiler-safe nested conditional to update several retained rows. Farm.js links
mapped retained items back to their committed rows, creates the incoming suffix from its final
mapped values, and prepares every changed binding and incoming row before the first live DOM write.
Unchanged survivors keep their elements, focus, selection, scopes, and delegated-event indexes.

One rolling setter lowers through the existing structural append/map runtime. A segment with
multiple rolling setters retains cumulative rolling-window metadata plus mapped provenance through
an optional runtime dedicated to mapped rolling chains. This adds no public helper, configuration,
or always-loaded browser feature.

**Fallbacks.** The proof remains intentionally narrow: one compiler-safe slice bound, compiler-owned
host rows, and index-independent render and key callbacks. These all keep complete keyed
reconciliation:

- a second slice bound, literal zero, or effectful bound expressions;
- updater blocks with extra statements, directives, conditional returns, or no value-returning
  `return`;
- custom slice behavior, or sparse or subclassed arrays;
- queued chains containing a mixed or unhinted intermediate update;
- collection-reading bindings, index-aware rows, React-owned rows, nested host blocks, or row
  conditionals;
- a statement or unsupported setter inside the segment;
- unrelated dirty dependencies, changed mapped keys, and failed runtime validation.

Runtime bounds that evaluate to a fractional, non-numeric, unsafe, or no-op value preserve native
results and use that fallback. No new component or option is required.

**Reports.** Reports expose:

- each emitted rolling site as `keyedArrayRollingWindowHints`;
- each rolling step retained across a multi-window mapped chain as
  `keyedArrayMappedRollingWindowChainHints`; and
- each safe map as `keyedMapUpdateHints`.

Unmapped rolling modules retain the smaller optional all-hint runtime.

#### Keyed array known-position hints

Native immutable array methods can state an exact insertion, removal, or replacement position:

```tsx
setItems((current) => current.toSpliced(selectedIndex, 0, nextItem));
setItems((current) => current.toSpliced(selectedIndex, 0, nextA, nextB));
setItems((current) => current.toSpliced(selectedIndex, 0, ...incomingItems));
setItems((current) => current.toSpliced(selectedIndex, 1));
setItems((current) => current.toSpliced(selectedIndex, 25));
setItems((current) => current.toSpliced(selectedIndex, 1, replacement));
setItems((current) => current.toSpliced(selectedIndex, 25, ...replacements));
setItems((current) => current.with(selectedIndex, replacement));
setItems((current) => {
  return current.toSpliced(selectedIndex, 0, nextItem);
});
setItems((current) => {
  return current.with(selectedIndex, replacement);
});

const deleteCount = visibleRows.length;
setItems((current) => current.toSpliced(selectedIndex, deleteCount, ...replacements));

// Two same-key windows may be queued before one compiler flush.
setItems((current) => current.toSpliced(firstIndex, 25, ...firstRefresh));
setItems((current) => current.toSpliced(secondIndex, 25, ...secondRefresh));
```

**At build time,** Farm.js recognizes concise functional setters or setter blocks containing exactly
one direct `return`. The position—and, for `toSpliced()`, delete count—must be a safe-integer
literal or compiler-safe runtime expression. Identifiers, property reads, side-effect-free
arithmetic and conditionals, and safe `Math` calls are supported. User-defined calls, assignments,
update expressions, and other effectful forms are not transformed.

The accepted shapes:

- `toSpliced()` may insert compiler-safe items with a literal zero delete count, remove one item or
  a contiguous range, replace exactly one item, or replace a positive window with compiler-safe
  explicit items or a safe spread.
- `with()` must replace exactly one item.

Some `toSpliced()` calls select a dedicated path:

| `toSpliced()` call                                                                          | Path                                                             |
| ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Literal zero delete count with an explicit pair or a safe spread such as `...incomingItems` | Batch insertion, when at least two items are produced at runtime |
| Literal delete count above one with any incoming item                                       | Exact-window replacement                                         |
| Positive literal count with multiple items or a spread                                      | Exact-window replacement                                         |
| Any compiler-safe runtime delete count                                                      | Exact-window replacement                                         |

For exact-window replacement, the spread may evaluate to zero, one, or many items.

Farm.js preserves the original method lookup, evaluates every argument once in its original order,
and preserves the native call, return value, coercion, and thrown errors.

The runtime records metadata only after the native call proves that the evaluated position is
already a safe integer and the evaluated delete count is already a positive safe integer. A custom
method or a count that is zero, negative, fractional, non-numeric, or otherwise unsafe still runs
normally but takes complete keyed reconciliation.

**At update time,** Farm.js validates the committed native source, result length, source token,
normalized position, clamped removal count, and any incoming key before changing the DOM. The owner
component does not rerun, and surviving row keys, descriptors, and bindings are not reread. Each
operation then does only its own work:

- **A single insertion** creates one row at that position.
- **A removal** cleans up and removes only the known row or contiguous range while preserving every
  surviving element.
- **A same-key replacement** patches that row in place; a new-key replacement creates and swaps one
  host row.

**Batch insertion.** Farm.js checks existing-key collisions against the committed row map and keeps
a temporary set of only the incoming batch's keys. It does not copy every existing key into that
set. Complete source-row validation still runs, and Farm.js computes every incoming key, descriptor,
binding snapshot, and detached host row before mutating the live tree.

Duplicate incoming keys or collisions with existing keys therefore take complete reconciliation
without a partial insertion. Valid rows are mounted in one document fragment; surrounding elements
remain connected and only stored suffix indexes shift.

**Exact-window replacement** with fresh keys removes only the proven old interval after every
incoming row is prepared.

**Same-key window refresh.** If the incoming interval has the same length and exactly the same keys
in the same order, Farm.js first evaluates all keys and binding snapshots and resolves every changed
target across the complete interval. It then patches only changed bindings in place and updates each
stored row object, so later delegated or cached handlers observe the latest data.

No descriptor or DOM row is created, and every row keeps its identity, focus, and text selection.

Validated same-key row and window refreshes also keep the existing row map and element lookup, and
skip redundant cache cleanup after the bindings are patched. Source and key validation still run,
and each flush commits the new collection token so subsequent updates use current state. Structural
changes retain index rebuilding and cache cleanup.

**Window that grows, shrinks, or reorders.** A window may instead grow or shrink while it reorders
keys from inside its own removed interval and mixes them with globally fresh keys. Farm.js prepares
all reused binding updates, new descriptors, binding snapshots, and detached rows before the first
DOM write. It then:

- removes only retired rows;
- preserves each reused row;
- batches adjacent new rows in a fragment;
- updates shifted suffix indexes; and
- applies LIS only to the reused part of that interval, so it moves the fewest connected rows needed
  by the local permutation.

Rows outside the interval are not rerendered or rebound.

**Queued same-length windows.** Multiple length-preserving same-key windows queued before one
compiler flush compose into one atomic refresh. Fixed-length queued windows may mix same-key rows
with globally new final keys, and both disjoint and overlapping windows are supported. An
overlapping position uses the last queued value; intermediate identities are never mounted.

Farm.js validates the complete chain and final key set, using the committed row map directly for key
collisions instead of copying every existing key into a temporary set. For length-preserving queued
windows, it sorts the window ranges and walks them alongside the rows, without building a set of
touched positions or sorting those positions. Overlapping and contained ranges prepare each final
position once, in row order.

This removes bookkeeping, not the full-chain or untouched-row checks: every row is still validated
before preparation. It then prepares every touched key, binding value, DOM target, new descriptor,
binding snapshot, and disconnected DOM row before the first write. It patches same-key positions and
swaps only final fresh-key positions. Untouched rows retain their identity.

Duplicate final keys and keys reused from outside a single removed interval take complete
reconciliation before fast-path mutation.

**Queued windows that grow or shrink.** A queued chain may also contain disjoint grow or shrink
windows. Farm.js maps every immediate-source position through earlier length changes, proves that
the source and final intervals remain disjoint, and prepares all local key reuse, fresh rows,
binding updates, cleanup, and per-window LIS moves before changing the DOM.

Adjacent windows and empty incoming intervals remain eligible. An overlapping structural window or a
key transferred between windows keeps complete reconciliation.

**Fallbacks.** The proof requires compiler-owned host rows whose render and key do not observe the
row index. These keep complete keyed reconciliation:

- effectful position or delete-count expressions;
- runtime positions that are fractional or otherwise not safe integers;
- runtime delete counts that are zero, negative, fractional, non-numeric, or otherwise not positive
  safe integers;
- other `toSpliced()` shapes;
- updater blocks with extra statements, directives, conditional returns, or no value-returning
  `return`;
- unsafe incoming expressions, or custom methods;
- overlapping queued structural windows, or unhinted intermediate updates;
- an existing key moved from outside its local removed interval or between queued windows, or
  duplicate final keys;
- collection-reading bindings, React-owned rows, nested host blocks, or row conditionals;
- unrelated dirty dependencies, and failed runtime checks.

Negative safe-integer positions and counts larger than the remaining suffix use the native method's
normal clamping rules. No new option or component is required.

**Reports and bundle size.** Reports expose emitted sites as `keyedArrayPositionHints`. Batch
insertion and exact-window replacement select progressively separate optional runtime capabilities,
so modules with only single-row operations or batch insertion retain no window-replacement runtime.

When every keyed list in a component is plain and has no identity, `Set` membership, or `Map` lookup
targets, single-item position hints (including range removal) select a smaller runtime without
target tracking. Ordinary map and append updates and complete reconciliation remain available.

Any sibling with targets, conditional content, host scopes, or broader structural hints retains the
corresponding full-capability runtime. Batch insertion and window replacement keep their existing
runtimes. This changes payload size, not array-method or React behavior.

#### Keyed array reorder hints

A direct native reverse states the complete next order without changing keyed row identity:

```tsx
setItems((current) => current.toReversed());
setItems((current) => {
  return current.toReversed();
});
```

Farm.js recognizes the concise functional-setter form and a setter block containing exactly one
direct `return`. It preserves the original method lookup, native call, returned array, and thrown
errors.

Metadata is recorded only when the result is an ordinary native array, the executed method is the
native `toReversed()` method, and the reorder chain starts at the committed collection. A custom or
unavailable method therefore keeps its normal behavior and never enters the fast path.

At update time, Farm.js verifies the committed source token, equal lengths, every source row
identity, and the exact reversed result before moving the DOM.

The runtime leaves one row in place and moves the other rows through connected `insertBefore()`
operations, the minimum `n - 1` moves for a reverse. It does not call row keys, recreate
descriptors, reread bindings, or run the generic LIS calculation. Existing elements, handlers, form
state, and focus stay attached to their keys.

Multiple concise native reorder setters may run before the same compiler flush:

```tsx
setItems((current) => current.toSorted((left, right) => left.rank - right.rank));
setItems((current) => current.toReversed());
```

Each setter still executes in order with normal JavaScript semantics. Farm.js carries the original
committed token through consecutive native `toSorted()` and `toReversed()` results, validates the
final array as the exact same set of unique item identities, and reconciles that final order once.
Intermediate orders never reach the DOM.

For a chain made only of reversals, Farm.js tracks whether the final order is exactly the committed
order or its reverse:

- **An even count** validates identity and does not build the generic item map, run LIS, or move a
  DOM node.
- **An odd count** validates reverse and uses the specialized minimum `n - 1` move path.
- **Any sort** makes the final order a general permutation, so that path still uses LIS.

The same proof also works when two or more native reorder operations are chained inside one concise
functional setter or a setter block containing exactly one direct value-returning `return`:

```tsx
setItems((current) => current.toSorted((left, right) => left.rank - right.rank).toReversed());
setItems((current) => {
  return current.toSorted((left, right) => left.rank - right.rank).toReversed();
});
```

Farm.js prepares this pipeline at build time and evaluates each property lookup, inline comparator,
and native call in its original JavaScript order. The intermediate arrays do not reach the DOM.
The runtime validates only the final order against the committed collection. A cancelling
`current.toReversed().toReversed()` pipeline uses the exact-identity path described above; mixed
sort/reverse pipelines apply one LIS-based reconciliation.

A compiler-safe `filter()` or bounded `slice()` prefix may run before one or more native reorder
steps in the same concise setter or exact one-return block. The filter predicate may itself be a
concise expression or an exact one-return block:

```tsx
setItems((current) =>
  current
    .filter((item) => {
      return item.visible;
    })
    .toSorted((left, right) => left.rank - right.rank)
    .toReversed(),
);
```

Farm.js executes every native method normally, carries the structural survivor proof into the final
reorder result, and validates the complete operation before touching the DOM. It removes only
rejected rows, uses LIS once for the surviving final order, and preserves every surviving element,
handler, and form control without recreating descriptors or rereading bindings. Concise or exact
one-return filter/slice and reorder setters in the same batch use the same proof.

**Fallbacks.** The first proof requires compiler-owned host rows whose render and key do not observe
the index. These use complete keyed reconciliation:

- arguments to `toReversed()`, referenced comparators, or computed methods;
- chains containing a method outside the supported `filter()`/`slice()` prefix and
  `toSorted()`/`toReversed()` suffix;
- updater blocks with extra statements, directives, conditional returns, or no returned value;
- subclassed or sparse behavior, or custom methods;
- collection-reading bindings;
- structural calls after reordering, or an unhinted intermediate update;
- React-owned rows, nested host blocks, or row conditionals;
- unrelated dirty dependencies, and any identity mismatch.

No option or component is added. Reports count every compiled structural and reorder step in its
existing hint counter; modules without those steps do not retain their optional runtimes. The
application runtime must provide `Array.prototype.toReversed`; Farm.js does not polyfill it.

**Bundle size.** When every compiled keyed-row plan in a component is plain and has no identity,
`Set`, or `Map` target bindings, reverse and sort hints omit the unused target-update runtime from
the bundle. Separate map and append updates and complete reconciliation remain available. Components
that need target bindings, nested host blocks, row conditionals, or combined structural hints retain
their existing runtime capabilities. No new option is required.

#### Same-key map and reorder pipelines

A common data-table update changes one row and immediately restores a sorted order:

```tsx
setItems((current) =>
  current
    .map((item) => (item.id === editedId ? { ...item, label: nextLabel } : item))
    .map((item) => (item.id === editedId ? { ...item, rank: nextRank } : item))
    .toSorted((left, right) => left.rank - right.rank),
);
```

For a concise functional setter or a setter block containing exactly one direct `return`, Farm.js
can prepare one or more consecutive safe same-key `map()` calls before or after native `toSorted()`
or `toReversed()` calls as one update pipeline.

JavaScript still performs every map and reorder normally. For two or more accepted maps, the
compiler runtime checks each native call as it completes but records replacement lineage only once,
by comparing the input and final result of each consecutive map segment.

The intermediate arrays need no separate full scan, and the final replacements still point directly
to their committed source rows. The complete pipeline then needs one final keyed reconciliation
rather than a growing chain of intermediate snapshots.

One callback may select several rows with nested expressions, structured early returns, or a fully
returning `switch`:

```tsx
setItems((current) =>
  current.map((item) => {
    const matchesReviewed = item.id === reviewedId;
    if (matchesReviewed) return { ...item, status: "reviewed" };
    const matchesEscalated = item.id === escalatedId;
    if (matchesEscalated) {
      return { ...item, status: "escalated", priority: 1 };
    }
    return item;
  }),
);
```

The compiler recursively proves every condition and leaf:

- Each leaf must return the original item or a compiler-safe object spread of that item, with at
  least one unchanged and one replacement path.
- Block bodies may also introduce local `const` aliases with simple identifier bindings and
  compiler-safe initializers.
- Mutable or destructured declarations, object/array/function literals, unknown calls, loops,
  mutation, partial or dangling fallthrough, and any other effectful or ambiguous control flow keep
  complete keyed reconciliation.

Runtime key validation remains atomic, so a replacement that changes its key falls back before the
first DOM write.

Before changing the DOM, the runtime verifies ordinary dense arrays, exact native methods, the
committed collection token, equal lengths, a unique one-to-one source-item match, and the key of
every replacement item. It then:

1. prepares all changed binding values and DOM targets first;
2. runs one LIS reconciliation for the final order; and
3. patches bindings only for rows whose item identity changed.

Unchanged rows need no second key or binding read. Existing row elements, delegated handlers,
controlled inputs, focus, and text selection stay attached to their keys. Multiple supported
map-and-reorder setters queued before one compiler flush compose against the same committed
collection and expose only the final state.

#### Maps with filter and slice steps

Safe maps can also appear before, between, or after index-independent filter and slice steps. A
final native reorder is optional:

```tsx
setItems((current) =>
  current
    .filter((item) => item.visible)
    .map((item) => (item.id === editedId ? { ...item, label: nextLabel } : item))
    .slice(0, limit)
    .toSorted((left, right) => left.rank - right.rank),
);

setItems((current) =>
  current
    .map((item) => (item.id === editedId ? { ...item, label: nextLabel } : item))
    .filter((item) => item.visible)
    .slice(0, limit),
);
```

Each callback still evaluates in normal JavaScript order. Farm.js carries both proofs across the
pipeline: which committed rows survived and which surviving items replaced their source items. It
validates every survivor and key before the first DOM write, removes rejected rows, performs LIS
moves only when a reorder needs them, and patches bindings only for changed survivors. A changed
item that a later structural step removes needs no row patch.

Structural and map work may also be split across adjacent setter calls in either order:

```tsx
// Map, then structural work.
setItems((current) =>
  current.map((item) => (item.id === editedId ? { ...item, label: nextLabel } : item)),
);
setItems((current) => current.filter((item) => item.visible));
setItems((current) => current.slice(0, limit));

// Structural work, then maps.
setItems((current) => current.filter((item) => item.visible));
setItems((current) => current.slice(0, limit));
setItems((current) =>
  current.map((item) => (item.id === editedId ? { ...item, label: nextLabel } : item)),
);
setItems((current) =>
  current.map((item) => (item.id === editedId ? { ...item, rank: nextRank } : item)),
);
```

Farm.js links only consecutive calls to the same setter:

- A leading map retains its first committed source through later structural work.
- A terminal map consumes the saved survivor lineage from the preceding filter or slice.
- Multiple safe steps in either segment may share the proof, and mixed map/structural/map sequences
  compose.

Every result and key is validated before the queued commit touches the DOM. An intervening
statement, another setter, an unsupported callback, a changed key, or any failed runtime proof keeps
complete reconciliation.

That survivor proof may continue through adjacent native reorder setters too:

```tsx
setItems((current) => current.filter((item) => item.visible));
setItems((current) =>
  current.map((item) => (item.id === editedId ? { ...item, rank: nextRank } : item)),
);
setItems((current) => current.toSorted((left, right) => left.rank - right.rank));
setItems((current) => current.toReversed());
```

Farm.js keeps the retained-row positions and same-key replacements attached to the same committed
collection. The final update removes rejected rows, patches changed survivors, and applies the
resulting order in one validated DOM transaction. Exact reverse chains use the minimum-move reverse
path; an arbitrary sort uses one source lookup and LIS.

The native setters still run in order. If the calls are not adjacent, target another state value,
use an unsupported callback or method, or fail a runtime shape/key check, Farm.js discards the proof
and performs complete reconciliation.

#### Maps after a reorder

A safe map may also be the final pipeline step:

```tsx
setItems((current) =>
  current
    .toReversed()
    .map((item) => (item.id === editedId ? { ...item, label: nextLabel } : item))
    .map((item) => (item.id === editedId ? { ...item, rank: nextRank } : item)),
);
```

Here the maps retain the preceding reorder lineage instead of turning the final value into an
unhinted snapshot.

An exact reverse uses the direct minimum-move reverse path and patches only changed rows. An earlier
sort retains its general permutation proof, so Farm.js creates one source-item lookup, runs LIS
once, and still skips key and binding reads for unchanged rows. Map segments on both sides of a
reorder flatten replacements back to the same committed source rows.

The same proof can cross adjacent setter calls in one synchronous block:

```tsx
setItems((current) => current.toReversed());
setItems((current) =>
  current.map((item) => (item.id === editedId ? { ...item, label: nextLabel } : item)),
);
setItems((current) =>
  current.map((item) => (item.id === editedId ? { ...item, rank: nextRank } : item)),
);
```

Farm.js links only consecutive concise calls to the same setter. Each accepted standalone map keeps
the earlier reorder token, so an exact reverse still takes the direct minimum-move path and a sort
still performs one validated lookup and LIS. Adjacent compiler-safe filter or slice work switches
the chain to the structural proof described above.

An intervening statement, a different setter, an unsupported map, or host-backed/nested row
structure ends the specialized chain and preserves the existing complete fallback. Map-only
components do not retain the optional map-and-reorder runtime.

The maps may come first as separate queued setters too:

```tsx
setItems((current) =>
  current.map((item) => (item.id === editedId ? { ...item, label: nextLabel } : item)),
);
setItems((current) =>
  current.map((item) => (item.id === editedId ? { ...item, rank: nextRank } : item)),
);
setItems((current) => current.toReversed());
```

Farm.js records safe replacement lineage from the committed collection, then carries it into the
following native reverse or sort. This produces the same final result as React's queued functional
setters while reconciling the keyed block once. Only adjacent concise calls to the same setter are
linked; any statement or unsupported update between them keeps the existing fallback.

The mapped lineage can continue through more than one adjacent native reorder setter:

```tsx
setItems((current) =>
  current.map((item) => (item.id === editedId ? { ...item, rank: nextRank } : item)),
);
setItems((current) => current.toReversed());
setItems((current) => current.toSorted((left, right) => left.rank - right.rank));
setItems((current) => current.toReversed());
```

Farm.js still executes every updater and native method in order. Each accepted reverse or sort
carries the same committed-row proof forward, so the final value needs one validated keyed
reconciliation rather than losing map lineage after the first reorder.

A `map().toReversed()` pipeline can start the same adjacent chain. Adjacent compiler-safe filter or
slice work changes this into a structural chain while retaining the committed source. An intervening
statement, another setter, or an unsupported method ends the chain before later setters are
considered.

Exact reverse proof can also cross a setter boundary in the same batch:

```tsx
setItems((current) => current.toReversed());
setItems((current) =>
  current.map((item) => (item.id === editedId ? { ...item, label: nextLabel } : item)).toReversed(),
);
```

When the maps are followed directly by `toReversed()`, their same-order lineage proves the exact
final permutation. Farm.js validates each mirrored source item and every changed replacement before
the first DOM write, then uses the minimum-move reverse operation directly. It does not allocate a
second source-item lookup map or run LIS for that case.

Further exact reversals toggle the proof: two reversals patch changed rows in committed order with
zero DOM moves, while three use the exact reverse path.

The runtime now retains that exact identity-or-reverse proof across separate queued setters too. For
example, a queued reverse followed by a safe map and another reverse patches the changed row in
committed order without moving DOM rows or constructing the generic source map. A sort or any other
order ambiguity keeps the general permutation path.

#### Pipeline requirements and reports

The setter may be concise or a block with exactly one direct value-returning `return`. The proof
requires:

- every map callback to be inline, synchronous, compiler-safe, and to return the original item on
  one conditional path and an object-spread replacement on another. Concise expressions and
  structured blocks containing proven local `const` aliases plus fully returning `if` or `switch`
  branches are accepted.
- compiler-owned host rows whose render and key do not observe the index.

These use complete keyed reconciliation before any fast-path DOM write:

- referenced callbacks; mutable, destructured, or effectful declarations; or other intermediate
  statements;
- partial or dangling fallthrough, unconditional replacements, or changed or duplicate keys;
- `thisArg`, maps after structural steps, or computed or custom methods;
- sparse or subclassed arrays;
- collection-reading bindings, React-owned rows, nested host blocks, or row conditionals;
- unrelated dirty dependencies, or failed runtime validation.

No API or option is added. Reports count the prepared map and reorder calls through the existing
`keyedMapUpdateHints`, `keyedArraySortHints`, and `keyedArrayReorderHints` fields. Modules that do
not contain a supported map-and-reorder pipeline do not retain its optional runtime.

When every keyed list in a component is target-free, the compiler also omits identity-selection,
membership, and map-lookup target machinery. A target used by any sibling list keeps the full target
runtime; map, append, reorder, and complete-reconciliation behavior is unchanged. Farm.js does not
polyfill `Array.prototype.toSorted` or `Array.prototype.toReversed`.

#### Keyed array sort hints

A direct native immutable sort can reuse every keyed row while changing only its DOM position:

```tsx
setItems((current) => current.toSorted((left, right) => left.rank - right.rank));
setLabels((current) => current.toSorted());
setItems((current) => {
  return current.toSorted((left, right) => left.rank - right.rank);
});
```

Farm.js recognizes a concise functional setter or a setter block containing exactly one direct
`return`, with either no comparator or an inline synchronous comparator from the compiler's safe
expression subset. It preserves the original method lookup, comparator execution, native result,
stable-sort behavior, and thrown errors. The native sort still does the comparison work; this
optimization removes repeated keyed-row work after the result is known.

At commit time, Farm.js verifies an ordinary dense array whose reorder chain starts at the committed
collection, the native `toSorted()` method, equal lengths, and a one-to-one identity match between
the committed and final items. It then computes the longest increasing subsequence of the resulting
permutation and moves only the rows outside that subsequence.

Consecutive concise native sorts and reverses queued before one flush, or chained in one concise
updater, share this final reconciliation. Keys, descriptors, and bindings are not reread, the owner
component does not rerun, and existing elements, handlers, form state, focus, and text selection
remain attached to their rows.

**Fallbacks.** This proof requires compiler-owned host rows whose render and key do not observe the
row index. These keep complete keyed reconciliation:

- referenced comparators, computed methods, or custom methods;
- updater blocks with extra statements, directives, conditional returns, or no returned value;
- sparse or subclassed arrays, or duplicate item identities;
- collection-reading bindings;
- an unhinted intermediate update, or structural calls after reordering;
- React-owned rows, nested host blocks, or row conditionals;
- unrelated dirty dependencies, and failed validation.

Native sort/reverse chains may start with compiler-safe `filter()` and bounded `slice()` calls;
other chained calls fall back. Reports count each compiled sort step as a `keyedArraySortHints`
entry. Sort shares the optional reorder runtime, and Farm.js does not polyfill
`Array.prototype.toSorted`.

#### Keyed array filter hints

A concise or single-return block-bodied immutable filter on a direct keyed `useState` array can
remove rows without rebuilding every surviving row:

```tsx
setItems((current) => current.filter((item) => item.id !== removedId));
setItems((current) => {
  return current.filter((item) => item.id !== removedId);
});
setItems((current) =>
  current.filter((item) => {
    return item.id !== removedId;
  }),
);
```

At build time, Farm.js recognizes a concise functional setter or a setter block containing exactly
one direct value-returning `return`. The returned expression must directly call native `filter()`
with a synchronous, one-parameter predicate from the compiler's safe expression subset. The
predicate may be a concise expression or a block containing exactly one direct value-returning
`return`.

The native `filter()` still runs normally. Its generated wrapper records rejected positions and
links queued filters to the last committed array.

At update time, Farm.js validates the native-array chain, result lengths, surviving item identities,
and surviving keys before changing the DOM. It then removes only rejected row elements, updates
the stored positions used by delegated row events, and keeps all surviving elements in place. Row
descriptors and bindings are not recreated or reread, and the owner component does not rerun.

**Fallbacks.** The proof applies only to compiler-owned host rows whose render callback and key do
not observe the row index. These keep complete keyed reconciliation:

- an index-aware row or predicate, or a collection-derived key;
- an updater or predicate block with extra statements, directives, conditional returns, or no
  value-returning `return`;
- a custom filter method, or a sparse or subclassed array;
- a binding that reads the collection, a React-owned row structure, a nested host block, or a row
  conditional;
- an unrelated dirty dependency, or failed runtime validation.

A filter queued after an unhinted update also falls back. These checks make the hint an internal
optimization rather than a new behavior contract. Reports expose emitted sites as
`keyedArrayFilterHints`; the optional hinted runtime is retained only when a module emits a
supported update hint.

#### Interactive host rows

An otherwise eligible host-only row may contain inline synchronous React events:

```tsx
export function Inventory() {
  const [items, setItems] = useState(initialItems);

  return (
    <ul>
      {items.map((item, index) => (
        <li data-selected={item.selected} key={item.id}>
          <span>{item.label}</span>
          <button
            data-index={index}
            onClick={(event) => {
              event.stopPropagation();
              setItems((current) =>
                current.map((row) =>
                  row.id === item.id ? { ...row, selected: !item.selected } : row,
                ),
              );
            }}
            type="button"
          >
            Toggle
          </button>
        </li>
      ))}
    </ul>
  );
}
```

This uses a hybrid ownership model:

- **React** creates or hydrates every row, installs the event props, and performs every structural
  insert, removal, or reorder. Farm.js does not call `addEventListener` and does not create an
  eventful row outside React's Fiber tree.
- **The compiler**, at build time, replaces each eligible row event prop with a stable keyed proxy
  and prepares the row's ordinary bindings.

When React dispatches the event, the proxy resolves that key's current row instance and passes the
latest item and index to the original handler. Replacing `{ id: "a", label: "Alpha" }` with a new
object for key `"a"`, or moving it to a new index, therefore cannot leave the handler with the item
or index captured by an older map execution.

How updates apply:

- **If an update keeps the exact key sequence,** Farm.js patches changed text, attributes, and
  styles without executing the owner component or map callback.
- **If keys are inserted, removed, or reordered,** the internal boundary renders once and lets React
  reconcile. After that commit, Farm.js validates and re-adopts the host rows, reapplies every
  current binding, and resumes direct same-key updates.

The reapply step is important because React compares its next props with its previous virtual props,
which may predate a direct DOM patch.

The initial event contract is deliberately conservative:

- The row and descendants must still be a statically known HTML host tree.
- The handler must be inline, synchronous, and free of Hooks, `this`, `super`, and `arguments`.
- Non-inline or async handlers, custom row components, fragments, refs, SVG, spreads, and other
  unproven shapes use the React-owned keyed boundary.

The same hybrid path is available to an eligible inline host row rendered through `List`.

#### Controlled fields in keyed rows

An eligible host row can contain ordinary controlled form fields:

```tsx
<ul>
  {items.map((item) => (
    <li key={item.id}>
      <input
        value={item.label}
        onChange={(event) =>
          setItems((current) =>
            current.map((row) =>
              row.id === item.id ? { ...row, label: event.currentTarget.value } : row,
            ),
          )
        }
      />
      <input
        type="checkbox"
        checked={item.done}
        onChange={(event) =>
          setItems((current) =>
            current.map((row) =>
              row.id === item.id ? { ...row, done: event.currentTarget.checked } : row,
            ),
          )
        }
      />
      <select value={item.priority} onChange={/* the same keyed update pattern */}>
        <option value="low">Low</option>
        <option value="high">High</option>
      </select>
    </li>
  ))}
</ul>
```

React still creates or hydrates the controls, dispatches `change`, `input`, selection, and
composition events, and reconciles any key insertion, removal, or reorder. Farm.js prepares the
`value` and `checked` property bindings at build time.

A same-key edit flushes the collection cell, looks up that row instance, and writes only the
affected form properties and dependent row output; the owner component and map do not execute again.

This is property-based rather than attribute-only:

- Text inputs and textareas update `.value`.
- Checkboxes and radios update `.checked`.
- Controlled single or multiple selects update their selected options.

The runtime avoids assigning an equal value, captures the focused text control's selection before
the compiler microtask, and restores the range after its keyed boundary commits. Composition
handlers remain React event props, so IME event order is unchanged.

Controlled input `value` updates also synchronize the native reset value, so a form reset uses
the latest committed value. React-owned focused number inputs defer this synchronization to
React's blur handling to preserve editing behavior. Checkbox and radio `defaultChecked` behavior
is unchanged.

React exposes `event.currentTarget` only while an event handler is running. If a functional
compiler-state updater refers to one of its properties, the transform snapshots that property read
before queuing the updater. This preserves the common keyed update shown above without retaining or
replaying the SyntheticEvent, and it prevents React's controlled-field restoration from changing a
deferred `.value` or `.checked` read.

The initial optimized contract requires a static input `type` and static `<option>`/`<optgroup>`
attributes. File input values, dynamic input types, dynamic option state, `contentEditable`, refs,
custom controls, async or non-inline handlers, and a controlled textarea that also has children use
the React fallback.

Duplicate keys discovered at runtime also switch that mounted list to React. These limits apply
equally to automatically detected maps and inline host rows inside `List`.

#### Compiler-owned host conditionals inside keyed rows

A non-interactive keyed host row may contain logical or ternary host branches. The branches may
sit beside static host siblings and may contain deeper safe host-only conditions:

```tsx
<ul>
  {items.map((item) => (
    <li key={item.id}>
      <span>{item.label}</span>

      <div className="status-slot">
        <i>State</i>
        {item.done ? (
          <article>
            <strong>{item.label} complete</strong>
            <div>{item.details && <small>{item.description}</small>}</div>
          </article>
        ) : (
          <span>In progress</span>
        )}
        <b>Prepared</b>
      </div>

      <section className="details-slot">{item.expanded && <p>{item.description}</p>}</section>
    </li>
  ))}
</ul>
```

At build time, the compiler prepares the complete lowercase host descriptor for one row, including
the tests, static sibling counts, branch factories, text/attribute/style bindings, and recursively
nested conditionals. React still renders or hydrates the initial list.

After mount, each key owns one row instance and its nested host scopes. A same-key update creates
the next lightweight descriptor, patches a surviving branch in place, mounts or removes only a
changed branch, and leaves the row and static siblings untouched. The user component and map
callback do not rerun.

Insertions and removals create or clean only the affected row scopes. Reorders use the same LIS pass
as ordinary compiler-owned keyed rows, so a condition change and a reorder queued in one event are
committed from the same latest collection. Block IDs remain unique in the component graph, while
the runtime scopes repeated row descriptors by their stable key. No marker nodes or extra wrappers
are added to SSR output.

This compiler-owned tier requires a lowercase host row. It applies to automatic keyed `.map(...)`
syntax and inline host rows rendered by `List`. Branches may use:

- logical or ternary expressions;
- multiple known locations and static siblings;
- nested lowercase host conditions; and
- safe text, attribute, or inline-style expressions.

The list's container may be the component's returned root element when the list is its only child
and the container's attributes do not depend on state. A root list beside static siblings keeps its
React-owned rows when they hold conditional content.

The row may also hold inline synchronous events, on its static elements and inside its branches,
such as a toggle button beside the conditional and an undo action inside it:

```tsx
<ul>
  {todos.map((todo) => (
    <li key={todo.id}>
      <button onClick={() => toggle(todo.id)}>Toggle</button>
      {todo.done ? <s onClick={() => toggle(todo.id)}>{todo.title}</s> : <span>{todo.title}</span>}
    </li>
  ))}
</ul>
```

**How the events run.** The list container receives each event and runs the handler of every row
element that contains the target, innermost first (outermost first for capture handlers). Each
handler runs with the row's current item and index and with `currentTarget` set to that element;
`stopPropagation()` stops the remaining row handlers.

Each element's descriptor lists its events, and the runtime records them when it mounts the element:

- when it adopts the first render;
- when a state change mounts a branch; and
- when a row is added.

An element with events may therefore sit in a branch, in a nested branch, or after a conditional or
a nested list.

**Events that keep the row React-owned.** Events the container cannot receive the way React does
keep the row React-owned:

- events that do not bubble, such as `onMouseEnter`;
- handlers in the rows of a nested list.

**`onChange`.** React derives `onChange` from each row's own Fiber, so it runs through the container
only on a [root without React DOM](#roots-without-react-dom), in a branch or not. Under React DOM
the block lets React render the rows, and with `compiledRoot: false` they keep the React-owned list.
That root restores a controlled field after a rejected change, as React DOM does.

**Form fields** in these rows meet the same rules as in other keyed rows: a controlled input needs a
static `type`, and file inputs with a `value`, controlled textareas with children, and controlled
selects with dynamic options keep the React-owned list.

**Other shapes.** Hooks, custom components, refs, SVG, fragments, JSX spreads, dangerous HTML, and
any unproven shape stay on React.

Interactive rows outside that event contract keep their React-owned conditional-slot behavior:
Farm.js compares row snapshots and asks React to refresh a changed slot, while React retains event,
Fiber, hydration, and structural-list ownership. Duplicate runtime keys or an invalid adopted shape
also switch the complete mounted list to React.

#### Nested keyed lists inside keyed rows

A non-interactive outer row may own one or more inner keyed ranges in known host containers:

```tsx
<div>
  {projects.map((project) => (
    <section key={project.id}>
      <h2>{project.name}</h2>
      <ul>
        <li className="heading">Tasks</li>
        {project.tasks.map((task, taskIndex) => (
          <li key={task.id} data-index={taskIndex}>
            {task.title}
          </li>
        ))}
        <li className="footer">End</li>
      </ul>
    </section>
  ))}
</div>
```

The build emits one outer keyed-row descriptor and embeds an inner keyed-range descriptor in that
row. At runtime every stable `project.id` owns a separate inner key table for its tasks:

- Reordering projects applies LIS to the outer list.
- Reordering one project's tasks applies a second LIS pass only inside that project.

A surviving project, task, and every static sibling keep their DOM identity; updating the inner task
does not rerun the component or either map callback.

When the complete inner key order is unchanged, the nested scope reuses its row table and skips
position-map construction and LIS planning. Every key is still validated and every child scope
and binding is still updated. Insertions, removals, and reorders use the existing structural path.
The same rule applies to keyed ranges beside host-only conditions in nested mixed ranges; it does
not expand which row shapes the compiler accepts.

The inner scope moves with its outer key and is cleaned when that project is removed. React still
renders or hydrates the original nested lists, after which the compiler adopts the existing DOM.
An outer and inner update queued together are read from the same latest collection. Duplicate keys
at either level, or DOM that cannot be adopted safely, transfer the complete mounted outer list to
its original React render.

The nested contract accepts:

- automatic `.map(...)` and inline `List` ranges;
- multiple ranges separated by static host siblings;
- item-derived keys; and
- safe text, attribute, and inline style bindings.

The outer row may also contain eligible host-only conditional blocks in other known locations. Inner
rows remain lowercase, non-interactive host trees. Events, controlled fields, Hooks, custom
components, fragments, refs, SVG, JSX spreads, dangerous HTML, and index keys keep the outer row on
React's safe fallback.

#### Recursive keyed scopes

The same analysis continues through every safe keyed host row; there is no special two-level
syntax:

```tsx
<div>
  {boards.map((board) => (
    <section key={board.id}>
      <h2>{board.name}</h2>
      <div>
        {board.columns.map((column) => (
          <article key={column.id}>
            <h3>{column.name}</h3>
            <ul>
              {column.cards.map((card) => (
                <li key={card.id}>{card.title}</li>
              ))}
            </ul>
          </article>
        ))}
      </div>
    </section>
  ))}
</div>
```

Build-time recursion assigns a globally unique block ID and parent relationship to every keyed
container. At runtime the hierarchy is scoped by stable keys: a board instance owns its column
controller, and each column instance owns its card controller.

Every controller keeps an isolated key table and performs LIS only inside its own container. A
simultaneous board, column, and card rotation therefore preserves all surviving DOM identities and
runs one independent move plan at each affected depth without rerunning the component or map
callbacks.

Removing a parent recursively unsubscribes and removes all descendant scopes. Parent and local
updates use the latest complete descriptor tree, and SSR or hydrated DOM is adopted from the
outside inward. Duplicate keys or an invalid adopted shape at any level transfer the complete
mounted outer keyed boundary to React, where subsequent updates remain live.

Recursion does not widen the safety contract. Every optimized row must still be a non-interactive
lowercase host tree with an explicit item-derived key. An event, controlled field, Hook, custom
component, fragment, ref, SVG, spread, dangerous HTML, index key, or other unproven structure at
the deepest level keeps the outer row on React rather than partially compiling an unsafe tree.

#### Derived collection pipelines

The collection may be prepared through an inline, non-mutating pipeline before the final keyed
`.map(...)` or before it is passed to `List`:

```tsx
const visibleItems = items.filter((item) => item.visible && item.rank >= minimumRank);
const orderedItems = visibleItems.toSorted((left, right) => left.rank - right.rank);
const pageItems = orderedItems.slice(offset, offset + pageSize).toReversed();

return (
  <ul>
    {pageItems.map((item) => (
      <li key={item.id}>{item.label}</li>
    ))}
  </ul>
);
```

The compiler expands those derived locals, records the state cells used by the collection,
predicate, comparator, and window arguments, and subscribes the keyed boundary to only those
dependencies. When one changes, the pipeline runs once to produce the next collection.

The existing keyed-row runtime then reuses surviving rows, patches their bindings, and applies LIS
to the new key order. An unrelated state update does not rerun the pipeline or the outer component.

The initial pipeline contract supports:

- `filter` with one synchronous inline callback using an item and optional index;
- `slice` with up to two compiler-safe arguments;
- `toSorted` with no comparator or one synchronous inline two-item comparator;
- `toReversed` without arguments; and
- any sequence of those methods followed by one keyed `.map(...)` or used as `List each`.

The collection may also be an inline array literal of strings, numbers, booleans, or `null`, such as
`["all", "active", "done"].map((name) => ...)`. When every callback in the chain is inline and takes
at most an item and an index, nothing can observe or mutate that array, so the compiler moves it to
a module constant and compiles the list like one over any other constant.

Literals with objects, spreads, or holes, and callbacks that receive the array, keep the original
component.

Callback bodies must contain one compiler-safe returned expression. Assignments, Hooks, async
callbacks, spread arguments, calls to unproven helpers or prototype methods, external callbacks, and
mutating methods such as `sort`, `reverse`, and `splice` keep the original React component.

The compiler does not claim that filtering or sorting is free: it avoids unrelated component
execution and React reconciliation, while the necessary collection work still runs when one of its
own dependencies changes.

Farm.js leaves these standard methods in the generated JavaScript; it does not inject a polyfill.
Applications using `toSorted` or `toReversed` must target runtimes that provide them and include an
ES2023 TypeScript library. `filter` and `slice` do not require that newer library.

#### The `List` component

Use the public `List` component when the key should be separate from the row renderer, or when rows
are custom components:

```tsx
import { List } from "@farm.js/react/list";

export function Inventory() {
  const [items, setItems] = useState(initialItems);

  return (
    <div className="inventory">
      <List each={items} by={(item) => item.id}>
        {(item) => <InventoryRow item={item} />}
      </List>
    </div>
  );
}

function InventoryRow({ item }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <button onClick={() => setExpanded((value) => !value)}>
      {item.label}: {expanded ? "open" : "closed"}
    </button>
  );
}
```

`List` is an ordinary React component, not compiler-only syntax. It:

- accepts an `Iterable`, `null`, or `undefined`;
- calls `by(item, index)` to create each React key; and
- requires its child function to return one React element.

It therefore renders correctly when the compiler is off or when this particular use cannot be
optimized.

The `InventoryRow` example stays in a React-owned keyed boundary because a custom component may
contain Hooks, events, context, effects, and local state. The surrounding compiled component can
still avoid executing again. Hooks belong inside a row component such as `InventoryRow`, never
directly inside the `List` child function or a `.map()` callback.

#### Keyed-list tiers

The compiler uses four keyed-list tiers:

1. A dedicated nested host container with one direct map or one `List`, returning a non-interactive
   host-only row, becomes compiler-owned keyed row instances. Farm.js patches bindings and uses LIS;
   eligible outer rows may carry separately scoped nested keyed ranges.
2. A nested or component-root host container with one or more non-interactive keyed host ranges
   becomes one compiler-owned range block. Farm.js preserves any static segments and applies the
   same row descriptors and LIS reconciliation independently inside each range.
3. The dedicated single-list shape with eligible inline events or other React-owned row-local slots
   keeps React event and structural ownership, while Farm.js patches same-key row bindings and
   refreshes only changed conditional boundaries.
4. A safe keyed map or `List` that cannot use an optimized row shape becomes a small React-owned
   keyed boundary. React reconciles its rows, while the outer user component still avoids rerunning.

#### Keyed DOM ranges

Static siblings no longer force ordinary host rows onto the React-owned list tier:

```tsx
<ul>
  <li className="heading">Primary</li>
  {primary.map((item) => (
    <li key={item.id}>{item.label}</li>
  ))}

  <li className="heading">Secondary</li>
  {secondary.map((item) => (
    <li key={item.id}>{item.label}</li>
  ))}

  <li>{primary.length + secondary.length} total</li>
</ul>
```

React renders or hydrates the original `ul` without wrapper elements or marker nodes. After mount,
the range block partitions its direct element children into static segments and keyed ranges using
the build-time shape and current collection lengths:

- Static header, divider, and footer elements retain their DOM identity.
- Each range keeps its own key-to-row table and LIS calculation, so an update in one range cannot
  reorder another range or its surrounding static elements.
- Stateful text, attributes, `className`, and individual inline styles inside the static host
  siblings are attached to the range controller through stable segment addresses, so they patch in
  the same flush as the keyed rows without replacing the sibling.

The `ul` above may be the component's returned root. The generated root range block forwards that
physical `ul` to the outer binding runtime, so stateful root attributes and styles still patch the
same element. A root containing only one eligible map or `List` is supported as a range with no
static segments. The compiler does not insert an extra parent merely to host the block.

**Requirements.** Every meaningful direct child of the container must be either a lowercase host
element or an eligible keyed map/`List`, and every range must return a statically known host tree
without row-local conditional slots.

**Row events.** Rows may carry the same inline event handlers keyed rows delegate, such as `onClick`
on a filter button beside a static "Clear" button. React renders a row's handlers only while it owns
the rows. Otherwise the container runs the handler for the row the event came from with that row's
current item, innermost element first, stopping at `stopPropagation()`. Static siblings keep their
own handlers.

Row `onChange` handlers run through the container only on a
[root without React DOM](#roots-without-react-dom); under React DOM, React renders those rows, and
with `compiledRoot: false` they keep the React-owned list.

**Fallbacks.** A container with its own event handlers, fragments, components between ranges,
controlled rows, and nested dynamic structures use the existing React-owned boundaries. Parent prop
or compatible Fast Refresh changes remount this one range container through React so static markup
cannot become stale. Duplicate keys or a mount/hydration shape that cannot be adopted also switch
the complete container to React before later updates.

#### Host-row contract

The optimized host-row contract is deliberately narrow:

- The map must use one synchronous inline callback returning one React element and an explicit
  item-derived `key`. Its collection may be direct or use the supported non-mutating pipeline.
- An array-index key is rejected for compiler isolation because it does not preserve item identity
  across insertion, removal, or reordering.
- The optimized `List` shape uses inline `by` and child functions, a compiler-safe `each`
  expression, and an item-derived key.
- A single interactive list must be the only meaningful child of its nested lowercase host
  container. Non-interactive host rows may instead occupy one or more ranges separated by direct
  host siblings, either in a nested container or the component's returned host root.
- The row is a statically known HTML host tree. Dynamic leaf text, attributes, controlled host
  properties, and individual inline style properties are supported.
- A dedicated non-interactive map/`List` may contain multiple logical or ternary host branches,
  including recursively nested branches and branches beside static host siblings. The compiler
  mounts, replaces, or removes only those host blocks within each keyed row instance.
- A dedicated non-interactive row may recursively contain keyed map/`List` ranges in known host
  containers. Each stable parent key receives an isolated child key table and LIS pass.
- Inline synchronous row events run through the rows container or the hybrid React-owned row
  path; rows whose branches compiler-owned host blocks render also run the events inside those
  branches through the container. Inner-row events, non-inline or async handlers, file inputs,
  dynamic form control types or options, custom components, fragments, refs, SVG, attribute
  spreads, dangerous HTML, and dynamic text mixed beside nested elements stay React-owned.
- Unsupported or mutating collection methods, spread children, Hooks in callbacks, and other
  unproven shapes fall back to normal React.

Keyed rows build their DOM-element lookup only when delegated row events need it. Rows without
events and rows using ordinary React callbacks skip that lookup; ordinary callbacks still resolve
the current item and index through the keyed row table. The lookup is rebuilt when a delegated event
definition is adopted, including after compatible Fast Refresh.

#### Duplicate keys and React handoff

Stable keys must be unique among siblings and come from the item's identity, such as a database ID.
If duplicate keys appear at runtime, Farm.js remounts that list container through its original React
render instead of guessing which row owns the identity. Later updates remain on the React fallback
for that mounted list.

Interactive fallback handlers use ordinary per-render item/index closures, not ambiguous keyed
lookup. Unsupported source shapes also keep React ownership from the beginning.

**Handing a container back to React.** When a parent-prop change or compatible Fast Refresh hands a
compiled keyed-row container back to React, Farm.js checks its direct row elements against the last
React adoption. If compiler updates have inserted, removed, replaced, or reordered those elements,
Farm.js remounts that container once before React reconciles it, then adopts the new tree.

This preserves the compiled component's local state, but the stale container's DOM identity, focus,
selection, and uncontrolled form values reset at that handoff. A current row structure is not
remounted; same-key binding updates and later React-owned updates retain their existing controls and
user state. Ordinary compiler updates do not perform this handoff check.

**Updates on the React fallback.** Once a keyed list or keyed-range container is on React fallback,
updates with unique keys reconcile in place. Unchanged form controls, user-entered values, focus,
selection, local component state, and DOM identity therefore survive later safe updates.

A render containing duplicate keys still forces a complete remount, as does the first unique-key
render after it; that recovery reset prevents React from reusing an identity made ambiguous by the
preceding duplicate keys. Farm.js applies the same check when the collection changes through
compiler state or through new parent props.

**Mixed and nested ranges.** Mixed conditional-and-keyed range containers use the same recovery rule
for their direct keyed ranges. Once React owns the fallback subtree, branch changes and uniquely
keyed list updates keep unaffected controls, focus, selection, child state, and DOM identity.
Duplicate or unreadable keys still reset the subtree, followed by one recovery reset when the keys
become safe again.

The same rule applies recursively to keyed ranges nested inside conditional branches, mixed ranges,
and keyed rows: Farm.js inspects every live nested row before reuse, while any duplicate, unreadable
key, or failed descriptor read keeps the complete React reset.

### React component islands

Ordinary child components can stay under React while the compiler owns the surrounding update
graph:

```tsx
import { Chart } from "./chart";
import { Header } from "./header";

export function Dashboard() {
  const [count, setCount] = useState(0);

  return (
    <main>
      <Header title="Dashboard" />
      <button onClick={() => setCount((value) => value + 1)}>Count: {count}</button>
      <Chart value={count} />
    </main>
  );
}
```

`Header` has no dependency on `count`, so a compiled local update leaves it mounted without
rendering it again. `Chart` depends on `count`, so the compiler replaces that location with a small
internal component boundary and records the exact state dependency. When `count` changes, the
button binding is patched directly and only the `Chart` boundary asks React to update. The
`Dashboard` function does not execute again.

This does not compile or inspect `Chart`. React continues to own its render, Hooks, context, local
state, effects, events, lifecycle, reconciliation, errors, SSR, and hydration. Keeping the same
component type and boundary position preserves child state across parent-cell updates. Context
updates still reach consumers inside the island even when the compiled owner is memoized.

The first supported shape is intentionally conservative:

- The component name is one direct imported or module-level identifier such as `Chart`.
- Props are explicit strings, booleans, or compiler-safe expressions. Inline event handlers may
  call supported setters.
- A prop that depends on local compiler state makes the component a subscribed island. A component
  with no local-state dependency remains an ordinary, unchanged React child.
- The child may internally return `null`, fragments, multiple elements, or other components.
- JSX children, spreads, `ref`, `key`, member expressions such as `UI.Chart`, prop-selected dynamic
  component types, render props, and inline object/array/JSX values fall back to normal React.

Direct DOM bindings now use generated private callback refs instead of depending only on sibling
indexes. This matters when an earlier React-owned child changes its number of DOM nodes: the
compiler still holds the exact target element and cannot accidentally patch a different sibling.
The refs produce no `data-*` marker or other extra server markup.

#### Hook-free children in the same module

A child defined in the same module that calls no Hooks and returns one JSX element does not need an
island:

```tsx
function Footer({ remaining, onClear }) {
  return (
    <footer>
      <span>{remaining} left</span>
      <button onClick={onClear}>Clear</button>
    </footer>
  );
}
```

`<Footer remaining={open} onClear={() => setTodos([])} />` is replaced by Footer's JSX with the
props substituted, so the parent compiles as one template and Footer's text and attributes update
directly. The child's definition stays in the module for any other caller. The compiler inlines a
child only when doing so cannot change what React would render:

- the child is a module-level function or `const` arrow with at most one destructured props
  parameter, no Hooks, no `this` or `arguments`, and a single returned JSX element;
- the child is referenced only as a JSX tag, so `Child.defaultProps` and similar uses keep it a
  component;
- the usage passes no JSX children, spread, `key`, or `ref`, and no prop is used as a JSX tag;
- names the child reads resolve to the same bindings at the use site, and the child's own callbacks
  do not rebind a name a prop reads; and
- a prop read more than once, or not read at all, is compiler-safe, so inlining never repeats or
  drops an effect.

Imported children, and children that do not meet these conditions, keep the island behaviour above.

### Composable block graph

Conditional, compiler-owned host-conditional, keyed-list, keyed-row, and component-island
boundaries are analyzed together. The compiler assigns every boundary a component-wide ID, so IDs
remain unique even when several block types share a container or are nested inside one conditional
branch. Nested bindings also record the ID of their nearest outer conditional.

When one update affects an outer conditional and one or more descendants, the runtime refreshes the
mounted outer boundary once and suppresses redundant descendant refreshes for that flush. React then
unmounts or replaces the branch normally.

Inner boundaries unsubscribe during that unmount, so later updates while the branch is hidden do not
target stale components. If the branch appears again, each boundary subscribes again and renders
from the latest compiler-cell values.

Safe host-only conditions and keyed ranges inside a non-interactive keyed row receive globally
unique build-time block IDs, while the runtime creates a separate scope for each stable outer row
key. The outer keyed block drives those scopes, so a row can update a nested branch or inner list
without a component rerun or a separate global subscription for every row.

Each inner list keeps its own key table and LIS pass. The scope moves with the outer row and is
cleaned when its key disappears.

Eligible inline events use the hybrid React-event path and retain React-owned row-local conditional
Fibers. Component islands, Hooks, custom components, interactive or otherwise unsupported nested
lists, and other unproven dynamic structure remain on the complete React-owned row path; put Hooks
inside a keyed row component.

### What falls back to React

| Unsupported shape                                                                                                                     | Why React keeps ownership                                                          |
| ------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Unkeyed/index-keyed maps, unsupported or mutating collection pipelines, or element arrays                                             | Their structure, purity, or item identity is outside the keyed-list contract.      |
| Unsupported row events/forms, components, fragments, refs, SVG, interactive nested lists, or unsafe conditional branches              | Their event, lifecycle, or structure contract requires the React-owned row path.   |
| Interactive ranges beside siblings or non-host range siblings                                                                         | The range owner requires a host container and non-interactive host rows.           |
| Branch events, keys, components, fragments, refs, SVG, interactive rows, or unsupported nested blocks in a compiled conditional range | They require the React-owned conditional path rather than compiler-created hosts.  |
| Dynamic/member component types, component spreads, refs, keys, or children                                                            | Their identity or ownership is outside the first component-island contract.        |
| Hooks other than state, ref, memo, and effect hooks; async effects; memoization with incomplete dependencies                          | Their lifecycle and ordering must remain under React's hook dispatcher.            |
| A ref read during render, on the root element, or in a list or conditional, other refs, or `dangerouslySetInnerHTML`                  | They directly participate in DOM ownership.                                        |
| Stateful `children` or `key` bindings outside an eligible boundary                                                                    | These need structure or identity semantics.                                        |
| Conditional style objects, style spreads, methods, or computed names                                                                  | The final property set or precedence cannot be prepared statically.                |
| JSX attribute spreads or namespaced attributes                                                                                        | The compiler cannot currently enumerate a stable binding contract.                 |
| Multiple/conditional returns or impure/control-flow statements                                                                        | The compiler only lowers a single, statically analyzable render path.              |
| Derived calls, assignments, identity-bearing values, functions, or JSX                                                                | Their evaluation timing, side effects, or identity cannot yet be preserved safely. |
| Nested, computed, or rest props destructuring                                                                                         | These patterns need additional parameter-shape and identity analysis.              |
| Object, array, function, symbol, React-element, or `children` prop updates                                                            | Identity and child ownership stay on the full React render path.                   |
| Async/generator/generic handlers or named handlers outside JSX events                                                                 | Their scheduling, identity, or closure semantics are outside the current lowering. |
| Async/generator or generic components                                                                                                 | These function shapes are outside the current lowering.                            |
| Setters called outside JSX event handlers                                                                                             | The compiler only controls and batches event-driven local updates.                 |

Keys do not make list work disappear. A key identifies the row that survives an insert, removal, or
move. Each path uses it differently:

- **On the non-interactive compiler-owned host path,** Farm.js compares those keys, reuses matching
  row instances, and applies LIS to minimize moves.
- **On the hybrid interactive path,** React compares the keyed elements for structural changes while
  Farm.js uses the same key to find the newest row data for direct same-key bindings and event
  dispatch.
- **On the fallback path,** React owns the complete row update.

Calling a Hook directly inside a list iteration is invalid React because the number or order of
calls can change. Put the Hook inside a keyed child component instead; that custom row intentionally
uses the React-owned path.

### Build-time transformation

The React renderer installs `farm:react-aot-compiler` as a pre-transform. The current implementation
is a Babel AST transform, not a Rust compiler pass. It parses application TSX/JSX before ordinary
JSX lowering, discovers candidate components, validates the full supported contract, and emits
source maps with the transformed module.

Local state, setters, derived values, props, and handlers retain JavaScript's lexical scoping,
including names that shadow globals such as `Math`, `Map`, or `NaN`. Nested callback parameters
still shadow outer bindings. A shadowed global is not treated as a whitelisted built-in call;
unsupported usage retains the ordinary React fallback.

For each eligible component, the transform conceptually emits a definition like this:

```ts
createCompiledComponentWithFeatures(
  {
    initialize: (props) => [props.initial],
    readProps: (props) => [props.label],
    render: (_props, state) => <button>{state[1].get()}: {state[0].get()}</button>,
    bindings: [
      {
        kind: "text",
        path: [],
        target: 0,
        dependencies: [0, 1],
        read: (_props, state) => [state[1].get(), ": ", state[0].get()],
      },
    ],
  },
  [],
);
```

The empty capability array means this component needs only direct bindings. A component with a
conditional, keyed list, keyed row, range, or component island receives the matching statically
imported feature. Plain keyed rows select a smaller implementation than rows with React-owned
conditional slots or recursively compiler-owned host blocks.

The selection uses ordinary build-time imports rather than loading code after an interaction, so SSR
and hydration remain synchronous.

The actual output imports `createCompiledComponentWithFeatures` and only its required feature
exports from `@farm.js/react/compiler-runtime` in modules where at least one component compiled.
Unused feature exports are tree-shaken from the production browser bundle. Unsupported modules keep
their original source and do not receive the runtime import.

Runtime features are also part of the Fast Refresh compatibility signature; changing a component
into a new structural kind cannot reuse an instance that lacks the new runtime.

### Runtime behavior

The generated runtime wrapper is still a React component. Its responsibilities are split as
follows:

| React owns                                                | Compiler runtime owns                                                        |
| --------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Initial element creation, SSR markup, and hydration       | Local compiler-cell values                                                   |
| JSX event registration and dispatch, including row events | Queuing local setter calls into one microtask                                |
| Parent update scheduling and commit                       | Primitive prop cells and their dependency-indexed patches                    |
| Identity-bearing and unsupported prop reconciliation      | Reusing the mounted render plan for compiler-safe primitive prop updates     |
| Unsupported trees, hooks, refs, handlers, and lifecycles  | Patching stable ref-owned text, attribute, and style targets                 |
| Complex conditional branches, events, and nested blocks   | Host-only conditional identity, range placement, bindings, and replacement   |
| Interactive or conditional-row structure and reorders     | Same-key row bindings, latest-item events, and changed conditional snapshots |
| React-owned custom or structurally complex keyed rows     | Non-interactive host-row identity, bindings, insertion, removal, and LIS     |
| Component render, Hooks, context, and lifecycle           | Refreshing only a dependent React component-island boundary                  |
| Unmounting and the surrounding component tree             | Committing prop and local cells together after a parent-driven update        |

#### Setter batching and DOM writes

Queued functional setters preserve the event's state snapshot. Two calls such as
`setCount(value => value + 1)` are applied in order during the same microtask flush, while reads
inside the event still see the previous snapshot. If the final value is `Object.is`-equal to the
previous value, no binding is patched.

Attribute updates preserve important DOM behavior:

- `className` and `htmlFor` map to `class` and `for`;
- input and textarea `value`, select values, input `checked`, option `selected`, and element
  `disabled` use DOM properties;
- controlled single and multiple selects update their selected options;
- style bindings patch one property, add `px` where React expects it, preserve unitless numbers and
  CSS custom properties, and clear nullish values;
- `data-*` and `aria-*` booleans are stringified; and
- nullish values and ordinary false boolean attributes are removed.

Focused input and textarea updates capture and restore the current selection around the compiler
microtask. Composition events remain React-owned, so IME input keeps its normal event ordering while
the resulting value, selection, and dependent bindings are patched together.

#### Server output and hydration

The server output is ordinary React HTML and contains no compiler marker. React hydrates that markup
normally; direct binding updates begin after the component mounts.

Eligible conditional and keyed-row containers validate and adopt their already-hydrated child
elements, so valid server DOM is not replaced during hydration. Interactive rows keep their React
event props throughout this process. A hydration mismatch stays on React's recoverable-error path;
Farm.js adopts only the host shape React committed.

#### Strict Mode replay

In development, React 18 and React 19 Strict Mode can replay mount lifecycles. Eligible keyed-row
containers re-adopt their existing DOM after that replay instead of switching permanently to React
fallback. A real unmount still clears the host ref, disposes subscriptions, and ignores queued work
or stale setters from the removed owner.

Direct text, attribute, style, and controlled-input bindings also retain their attached DOM refs
during Strict Mode's lifecycle replay. Local updates keep working before a parent renders again,
including after hydration. React's ref-detach callbacks clear those references on a real unmount;
queued updates and stale setters cannot update a removed component or its replacement.

Host conditionals and conditional, keyed, and mixed range containers follow the same replay rule.
They re-adopt the existing container, static siblings, and eligible branches or rows, including
server-rendered nodes. Nested subscriptions are disposed and re-established during replay; hiding
a branch or unmounting the component still disposes its scopes. Unsupported shapes keep the
existing React fallback behavior.

React-owned conditional boundaries also retain their attached-root registration during replay.
Path-based bindings continue to skip those branches, so a nearby text or input update reaches
its intended element. Hiding or replacing a branch and real unmounts remove the old registration;
disposed owners cannot update the detached nodes or a new component instance.

#### Host conditionals on React fallback

If a host conditional or conditional-range container has already requested React fallback, Strict
Mode replay restores its nested fallback subscriptions instead of attempting compiled adoption
again. The existing fallback eligibility rules are unchanged.

Each committed fallback render also refreshes that subscription set:

- A nested block introduced by a parent, local condition, or compatible Fast Refresh becomes live
  immediately, and a removed block stops receiving work.
- Descendant-only updates remain live, including after hydration, and real unmounts still dispose
  those subscriptions.
- Subscription discovery follows only the branch React actually rendered: hidden branches are not
  evaluated, and their descendants remain unsubscribed until that branch is shown.
- Refreshing the active set keeps listeners whose block IDs did not change, removes only stale IDs,
  and subscribes only newly mounted IDs instead of rebuilding every listener after each render.

Host conditional and conditional-range containers keep a stable key after entering React fallback
when their descendants are either React-owned or conditional-only compiled blocks. Later updates
preserve unchanged form controls, user-entered values, focus, selection, and React child state. The
first fallback still resets DOM ownership. A keyed descendant retains the full reset path for safe
recovery, including duplicate-key recovery, while removing a branch still follows normal React
unmount behavior.

#### Fast Refresh in development

During development, compiled components receive a module-and-component identity plus a state-layout
signature. A compatible Fast Refresh replaces the compiled definition while retaining the React
component type and its local cells. If the compiler-owned state layout changes, the identity is not
reused and React remounts it instead of preserving incompatible state.

On a compatible refresh:

- **An interactive keyed boundary** lets React commit the refreshed event layout before Farm.js
  re-adopts it, and keyed proxies read the current definition, so a refreshed handler cannot keep
  executing its older closure.
- **Compiler-owned host conditionals, keyed rows, and conditional, keyed, and mixed ranges** also
  move their update subscription when the refreshed definition assigns that mounted boundary a
  different internal block ID. Later local updates cannot remain routed to the previous definition.
- **The same compiler-owned boundaries** also pass through React once when their definition changes,
  then Farm.js re-adopts them. This refreshes their static markup even when binding values are
  unchanged while preserving matching branch, range, and keyed DOM identity, except for the stale
  keyed-row container handoff described above.
- **React-owned conditional boundaries** move their retained root registration with the same ID
  change, so neighboring path-based bindings continue to skip the branch React preserved.

**Validation before DOM writes.** Bindings are checked and prepared in this order:

- Interactive keyed rows validate the complete refreshed row set before Farm.js reapplies bindings;
  a later invalid row therefore returns the container to React without first patching an earlier
  row.
- Conditional, keyed, and mixed range owners likewise validate every static binding target before
  applying any binding update, so a later invalid target cannot partially change an earlier static
  sibling before React takes over. They also evaluate and normalize every static binding value
  before the first DOM write, so a later throwing reader reaches the nearest React error boundary
  without exposing an earlier sibling update.
- An ordinary surviving keyed row likewise evaluates and normalizes every binding in that row before
  updating its binding cache or the DOM. A later throwing reader therefore leaves that row
  untouched; single-row refreshes with one binding retain the direct single-binding path.
- Stable multi-row refreshes whose row structure is unchanged additionally prepare every row's
  binding updates before committing any row, so a reader failure in a later row leaves earlier rows
  untouched.
- Single-removal refreshes with multiple static survivors use the same preflight before committing
  survivor bindings or detaching the removed row. Other removal-only refreshes with static survivors
  also preflight the complete surviving row set before detaching any stale row.
- Conditional branch bindings and keyed-row bindings inside nested keyed or mixed ranges are also
  read and prepared without DOM writes until every sibling range has passed adoption. A later
  invalid range therefore cannot partially patch an earlier branch or keyed row before React takes
  over.

#### Binding errors

If a direct binding evaluation throws, the runtime schedules a React update and rethrows from the
component render. This lets the nearest React error boundary handle the failure through React's
normal recovery path.

### Safety reasoning

The compiler uses fallback as a semantic boundary, not as an error-recovery trick. Unsupported
dynamic component types, refs, effects, and other unproven shapes keep React ownership; fallback is
the optimization's correctness mechanism.

How each kind of boundary stays correct:

- **Direct DOM targets.** Generated callback refs keep direct DOM targets stable even when a React
  component island returns `null`, a fragment, or multiple nodes.
- **React-owned boundaries.** React-owned conditional, keyed-list, and component boundaries give
  complex dynamic structure back to React.
- **Compiler-owned branches and rows.** Compiler-owned branches and non-interactive rows are limited
  to complete host-only containers because manually inserted DOM has no React Fiber for events,
  components, or Hooks.
- **Interactive rows.** Interactive rows and other rows that require local conditional Fibers
  therefore never use the manual insertion/removal/LIS path: React reconciles their structure, and
  Farm.js only adopts committed host elements for binding patches and row-local snapshot refreshes.
  Proven non-interactive host conditions are part of the keyed descriptor instead, so their scopes
  can move safely with the existing LIS path.

Parent-driven updates remain React updates, but not every update needs a new compiled element tree.
For compiler-emitted flat primitive prop cells:

1. Render-phase reads use a pending snapshot without mutating committed cells. React can abandon
   that render safely.
2. After a successful commit, the runtime publishes the cells and refreshes their indexed bindings
   and blocks.

Identity-bearing values skip this reuse path and receive normal React reconciliation. This split
keeps prop changes and local state coherent without moving an imperative DOM write into React's
abortable render phase.

### Verification and benchmark scope

The package and example test suites verify more than generated code. The checks are grouped by area
below.

#### Core update checks

- compiled local updates change the same text and attributes as base React;
- one eligible update adds no React render or commit, while the equivalent base component adds one;
- server-rendered markup hydrates and remains interactive;
- lazy initialization, event snapshots, and batched functional setters are preserved;
- multiple state cells update only their dependent bindings;
- whitelisted calculations, per-property styles, handler wrappers, textarea/select/checkbox
  properties, and multiple-select values update without rerunning the component;
- Strict Mode mounting, queued-unmount cleanup, bubbled events, controlled input selection, and
  composition events preserve their React behavior;
- simultaneous parent-prop and compiled-local updates remain coherent;
- flat primitive prop transitions patch direct bindings and host conditionals without rebuilding
  the compiled render plan, preserve focused selection and DOM identity, and match React across
  deterministic string, number, boolean, and nullish transitions;
- object and function prop identities retain the full React render path, while SSR hydration and
  Strict Mode preserve the primitive prop optimization afterward;
- nested fallback blocks read one coherent render snapshot, and an abandoned concurrent render
  cannot publish prop cells or replace the last committed compiled element;
- compatible Fast Refresh preserves state, while binding errors reach React error boundaries;
- hydration mismatches follow React's recoverable-error path and remain interactive;
- object, array, and nullish state transitions match normal React across 3,000 deterministic
  randomized updates;
- boolean `data-*` and `aria-*` attributes keep React-compatible string values.

#### Conditional and range checks

- host conditional and conditional-range fallbacks rebind changing descendant listeners in static
  and hybrid modes after mount or hydration, drop removed listeners, and dispose the active set on
  unmount;
- fallback subscription discovery skips hidden direct and nested branches in static and hybrid
  modes after mount or hydration;
- stable fallback descendants retain their existing listeners across committed host-conditional,
  conditional-range, and mixed-range updates;
- compiler-owned conditionals preserve a same-branch DOM instance, patch nested text, attributes,
  styles, and focused input selection, replace only a changed branch, and fall back for numeric
  logical output or any unproven structure;
- 3,000 deterministic compiler-owned conditional transitions produce the same host output as
  normal React while the compiled owner stays at one execution;
- conditional DOM ranges preserve an exact component root and every static sibling, mount adjacent
  empty slots in source order without marker nodes, and commit simultaneous range changes from one
  state snapshot;
- stateful static siblings patch text, classes, attributes, and individual styles through stable
  segment/sibling/path addresses while conditional mounts and keyed LIS moves change nearby child
  indexes; their DOM identity survives every update;
- 3,000 deterministic nested-range updates and 3,000 component-root-range updates match normal
  React while unchanged branches, static siblings, and the compiled owner keep their identity;
- recursive host scopes preserve an outer branch and static siblings while independently updating
  nested conditions, deeper conditions, and LIS-keyed ranges;
- 3,000 deterministic recursive updates match normal React across outer toggles, nested branch
  changes, inserts, removals, binding edits, reversals, and rotations without rerunning the owner;
- recursive scopes clean queued work on unmount and outer removal, rebind on combined parent-prop
  and local updates, adopt exact SSR output, recover after hydration mismatches, and keep React
  fallback live after duplicate runtime keys, while nested binding failures reach React error
  boundaries;
- keyed DOM ranges preserve static siblings around multiple lists, support adjacent empty ranges
  and exact component roots, apply LIS independently per range, and remount the complete container
  through React when keys or parent-driven static markup invalidate adoption;
- 2,000 deterministic updates each for nested and component-root keyed ranges match normal React
  while every static sibling and surviving row keeps its DOM identity and the owner stays at one
  execution;
- mixed conditional/keyed containers:
  - match normal React across 3,000 deterministic branch, reorder, insertion, removal, binding, and
    recursively nested list transitions;
  - have additional Strict Mode, simultaneous parent/local, duplicate-key fallback, error-boundary,
    queued-unmount, SSR, and recoverable-hydration coverage; and
  - have fallback state-preservation coverage that also spans static and hybrid reactivity, nested
    and component-root ownership, uncontrolled controls, focus, selection, local child state,
    duplicate keys, and unique-key recovery.

#### Component island checks

- component islands update only dependent children, preserve child-local state and context, route
  failures through React error boundaries, hydrate in Strict Mode, and safely drop queued updates
  after unmount;
- stable ref targets remain correct when an earlier island switches among `null`, one node, and a
  multi-node fragment;
- 1,000 deterministic object, array, and nullish component-prop transitions match normal React.

#### Keyed list and row checks

- automatic keyed maps and explicit `List` boundaries preserve keyed DOM nodes and stateful row
  identity across inserts, removals, updates, and reorders without rerunning the outer component;
- compiler-owned host rows patch text, attributes, and styles in place, preserve focus and text
  selection, use the LIS minimum for measured rotations and reversals, and remount through React
  when runtime keys are duplicated;
- interactive host rows keep React event propagation and `currentTarget`, resolve the latest item
  and index after same-key replacements and reorders, let React own structural commits, and resume
  direct binding patches without stale virtual-prop output;
- editable keyed rows preserve input and row identity, focused selection, IME ordering, checkbox,
  radio, textarea, and select state while direct same-key edits add no owner or map executions;
- interactive rows stay coherent across combined parent/local updates, Strict Mode, compatible Fast
  Refresh, recoverable hydration mismatches, and an unmount before the compiler microtask flush;
- row-local host conditionals refresh only changed keyed slots, remain coherent with inline events
  and parent updates, preserve row identity through React reorders, switch duplicate keys to React,
  route failures through error boundaries, and clean subscriptions on unmount;
- non-interactive keyed rows own multiple and recursively nested host conditionals, patch a
  surviving branch without a React commit, combine condition changes with LIS reorders, preserve
  row, branch, and static-sibling identity, and clean every nested scope when a row disappears;
- 2,000 deterministic compiler-owned row/branch/order transitions match normal React while the
  compiled owner remains at one execution, with additional Strict Mode, parent/local,
  error-boundary, duplicate-key, queued-unmount, SSR, and recoverable-hydration coverage;
- nested keyed rows apply independent outer and inner LIS passes while preserving project, task,
  and static-sibling DOM identity, including simultaneous updates at both levels;
- 2,500 deterministic two-level reorder, insert, remove, binding, and boolean transitions match
  normal React while the compiled owner remains at one execution, with additional Strict Mode,
  parent/local, duplicate-inner-key, Fast Refresh, queued-unmount, SSR, and hydration coverage;
- recursive keyed scopes apply independent LIS passes at board, column, and card depth while
  preserving every surviving row and static sibling;
- 3,000 deterministic three-level reorder, insert, remove, binding, and boolean transitions match
  normal React while the compiled owner remains at one execution, with additional Strict Mode,
  parent/local, deepest-duplicate-key, error-boundary, Fast Refresh, queued-unmount, SSR, and
  hydration coverage;
- 1,000 deterministic randomized compiler-owned list operations produce the same ordered output as
  normal React while the list owner stays at one execution;
- 5,000 deterministic filter, sort, slice, reverse, insertion, removal, and row-update transitions
  produce the same keyed output as normal React while preserving surviving DOM rows;
- 4,000 deterministic interactive data, structure, and event transitions match normal React while
  the compiled owner remains at one execution;
- 2,000 deterministic controlled-form and structural transitions match normal React across text,
  textarea, checkbox, radio, and select properties while the compiled owner stays at one execution;
- 2,000 deterministic row-conditional data and structural transitions match normal React while the
  compiled owner remains at one execution;
- the public `List` renders iterable and nullish collections correctly with the compiler off.

#### Keyed collection and array hint checks

Each update hint has its own deterministic and targeted tests:

- **Same-order maps.** Mutation-aware keyed `map()` updates compose consecutive safe stages, compare
  the committed and final row identities once, patch each final same-key row once, compose queued
  hints across multiple keyed boundaries, ignore unrelated state in the same flush, and reject key
  changes, custom methods, sparse or subclassed arrays, or mixed unhinted updates into the complete
  reconciliation path.
  - A 2,048-row instrumentation test changes one item through two maps with one key read and one
    binding read; separate stages that change two rows read exactly those two keys and bindings.
  - 2,000 deterministic queued two-map updates match normal React with one compiled owner execution.
- **Set and Map updaters.** Compiler-proven immutable Set/Map updaters carry exact native mutation
  keys across queued updates, compact long persistent snapshot chains, and fall back before binding
  reads for unsafe keys, values, collections, or ownership. 2,000 deterministic hinted Set mutations
  and 2,000 deterministic hinted Map mutations match normal React while evaluating only changed
  present-row keys.
- **Appends.** 2,000 deterministic keyed-array appends match normal React. Targeted tests require
  key, descriptor, and binding reads to equal only the appended suffix and cover queued updates,
  multi-boundary sharing, StrictMode hydration/unmount, and conservative fallback.
- **Removal, append, and map chains.** 2,000 randomized queued filter-or-slice, append, and map
  transitions plus 2,000 transitions with maps before the append match normal React, with both
  structural sources retaining their committed survivor positions through the composed fast path.

  Targeted tests require survivor DOM identity, changed-survivor-only binding writes, mixed
  filter/slice chains, controlled-input focus and selection, multiple maps, multi-boundary sharing,
  Strict Mode hydration, nested unmount cleanup, changed-key and removed-key reuse fallback, and
  atomic validation before mutation.

- **Prepends:**
  - 2,000 deterministic keyed-array prepends match normal React. Targeted tests require key,
    descriptor, and binding reads to equal only the inserted prefix, preserve every existing DOM
    row, update delegated event indexes, and cover queued updates, StrictMode hydration, unmount,
    invalid metadata, custom arrays, and conservative fallback.
  - Another 2,000 randomized queued filter-or-slice followed by prepend transitions match normal
    React, while targeted tests preserve survivor identity, controlled-input focus and selection,
    and atomic fallback.
  - 2,000 additional randomized removal, prepend, and same-key map transitions verify
    changed-survivor-only binding writes, final mapped prefix creation, Strict Mode hydration,
    external mutation, and changed-key fallback.
- **Slices:**
  - 2,000 deterministic queued keyed-array slices and 1,000 randomized runtime-bound slices match
    normal React.
  - Compiler tests cover literal and compiler-safe runtime bounds while rejecting calls and
    mutations.
  - Targeted tests require zero surviving key, descriptor, and binding reads, preserve focused
    controlled-input identity and selection, update delegated event indexes, and cover native
    evaluation and coercion, unsafe evaluated bounds, queued slice/filter chains, Strict Mode
    hydration, unmount cleanup, custom methods, proxies, and conservative fallback.
- **Rolling windows:**
  - 250 committed fixed-bound, 1,000 randomized runtime-bound, 1,000 randomized queued, 2,000
    randomized mapped single-window, and 2,000 randomized mapped multi-window commits match normal
    React.
  - Targeted tests require work to equal only the final incoming suffix plus changed committed
    survivor bindings, preserve retained DOM identity, update delegated indexes, and preserve
    controlled focus and selection. They cover changed mapped keys, unsafe evaluated bounds, reused
    or discarded intermediate keys, custom slices, mixed queued chains, collection-dependent rows,
    Strict Mode hydration, React 18/19, and unmount cleanup.
  - Compiler tests accept recursively proven `if` and fully returning `switch` maps, including
    grouped empty labels, while rejecting effectful leaves, partial or dangling fallthrough, and
    callbacks that replace every row.
- **Filter removals.** 2,000 deterministic randomized keyed-array removals match normal React.
  Targeted tests require zero surviving descriptor and binding reads, preserve DOM identity, and
  cover queued filters, unhinted-chain fallback, collection-reading rows, StrictMode hydration, and
  unmount cleanup.
- **Removals followed by a reorder.** 2,000 deterministic randomized removals followed by native
  sorting and reversal match normal React. Targeted tests cover filter/slice/reorder pipelines,
  queued filter-then-sort updates, surviving controlled-input focus and selection, exact DOM
  identity, custom-method and identity fallback, StrictMode hydration, and unmount-before-flush
  cleanup.
- **Same-key edits followed by a sort.** 2,000 deterministic same-key edits followed by native
  sorting match normal React.

  Targeted tests require one source-to-final descriptor scan for consecutive maps and one
  changed-row binding read, preserve every keyed DOM node, compose queued map/sort and
  map/sort/reverse pipelines, dispatch moved-row events with the newest item and index, and preserve
  controlled-input focus and selection. They cover changed-key, custom-method, and Array-subclass
  fallback, Strict Mode hydration, and unmount-before-flush cleanup.

- **Maps with structural steps:**
  - 2,000 deterministic mapped structural removals, another 2,000 randomized updates with maps
    interleaved between filter/slice steps and a final reorder, 2,000 randomized terminal
    structural-map transitions, 2,000 randomized map-before-terminal-filter/slice transitions, and
    separate 2,000-transition adjacent-setter runs with map/structural work in both orders match
    normal React.
  - Targeted tests preserve surviving DOM identity and controlled-input focus/selection, patch only
    changed survivors, and cover multiple terminal maps, adjacency boundaries, changed-key and
    custom-method fallback, Strict Mode hydration, and unmount-before-flush cleanup.
- **Reorders followed by maps:**
  - 2,000 deterministic native reversals or sorts followed by consecutive same-key edits match
    normal React. Targeted tests require exact reversal to use `n - 1` direct DOM moves without a
    generic source-item map, require ambiguous sorting to use one validated keyed reconciliation,
    and cover changed keys, custom methods, Strict Mode hydration, and unmount-before-flush cleanup.
  - Another 2,000 deterministic reverse-or-sort operations followed by two adjacent standalone map
    setters match normal React. Compiler tests cover same-state adjacency and conservative
    boundaries, while targeted tests preserve DOM identity, exact reverse moves, one changed-row
    binding read, Strict Mode hydration, and unmount-before-flush cleanup.
- **Known positions:**
  - 1,000 deterministic exact-position insertions, single and contiguous-range removals, single-row
    replacements, and exact-window replacements match normal React.
  - Compiler tests cover guarded runtime positions plus literal and compiler-safe runtime delete
    counts.
  - Targeted removal tests require zero surviving key, descriptor, or binding reads, preserve
    focused input and surrounding DOM identity, and cover native evaluation and coercion, clamping,
    unsafe runtime positions and counts, custom methods, queued updates, collection-reading rows,
    StrictMode hydration, and cleanup.
  - Targeted window tests additionally require fresh-key work to equal only the incoming window, and
    a 4,096-row same-key refresh to perform zero descriptor creation while preserving all 64
    refreshed DOM rows.
  - A 4,096-row mixed window reuses and reorders 48 keyed rows, creates only 16 descriptors,
    evaluates only the 64 local keys and bindings, and performs the exact 47 local LIS moves plus
    one fresh-row fragment.
  - A separate 4,096-row sequence grows a 64-row interval to 80 rows and then shrinks it to 40 while
    preserving both surrounding anchors, reusing every retained row, creating only fresh rows, and
    performing the exact local LIS moves.
  - Another 1,000 randomized variable-length mixed-window updates match normal React.
  - 1,000 queued disjoint grow/shrink updates also match React, while targeted tests cover both
    source orders, adjacent and empty windows, atomic preparation across every window, exact local
    LIS moves, current delegated event indexes, focus, selection, hydration, Strict Mode, cleanup,
    and overlapping structural or cross-window key-move fallback. Tests also cover duplicate and
    outside-window key fallback.
  - Another 1,000 deterministic queued same-key window refreshes match normal React, while disjoint
    and overlapping targeted tests preserve row identity and perform no descriptor work.
  - 1,000 queued mixed fresh-key and same-key replacements also match React, while targeted tests
    require only the 64 incoming descriptors, preserve every untouched row, and prepare all new rows
    before mutation.
  - Another 1,000 queued overlapping fresh-key replacements match React, while targeted tests
    require work to equal only the final touched union, preserve untouched DOM identity, and cover
    atomic preparation, existing-key-move fallback, Strict Mode hydration, and unmount cleanup.
- **Reversal batches:**
  - 2,000 deterministic batches of two to four reversals match normal React with zero key reads.
  - A 4,096-row direct test requires exactly `n - 1` connected DOM moves, while double-reverse and
    fallback tests cover zero-move cancellation, custom or unhinted chains, collection-reading rows,
    StrictMode hydration, and unmount cleanup.
  - Validated reorders reuse the runtime-owned row map instead of copying it again, with repeated
    single and queued reversals checked in both static and hybrid modes.
  - When every row survives, their element lookup stays valid because the same instances hold the
    current item and index. Structural removals still rebuild the lookup and prune removed-row
    listeners, with delegated clicks checked after successive commits.
- **Sort batches.** 2,000 deterministic batches of two to four randomized sorts match normal React
  with zero key reads. A 4,096-row direct test requires exactly `n - LIS` connected DOM moves, while
  mixed sort/reverse chains, native semantics, focus and selection, fallback cases, StrictMode
  hydration, and cleanup are covered.

#### Production and package checks

- the production browser experiment derives a keyed window from 2,048 source rows without
  rerunning the owner component or corrupting the existing compiler experiments;
- the package reactivity benchmark updates one prop across 2,048 bindings, requires identical
  first/last DOM output, and verifies one compiled render plan against 251 control render plans;
- production-size fixtures verify that direct components omit every structural runtime, plain keyed
  rows omit conditional-row support, and the core-only gzip premium remains at least 50% below the
  complete compatibility runtime; the checked result is persisted in
  `packages/farm-react/RUNTIME_SIZE_RESULTS.json`;
- the production browser experiment also replaces and reorders interactive items, verifies current
  keyed DOM identity and capture/stop-propagation behavior, and observes zero owner update
  executions;
- the production browser experiment rotates 1,000 compiler-owned host rows with one LIS move,
  updates outer and nested row conditions, preserves surviving row and branch identity, removes and
  inserts a row, and observes zero owner update executions;
- the production 10,000/20,000-row benchmark:
  - requires nonzero `keyedIdentityTargets`, `keyedMapLookupTargets`, `keyedMembershipTargets`,
    `keyedCollectionUpdateHints`, and `keyedMapUpdateHints`, `keyedArrayAppendHints`,
    `keyedArrayPrependHints`, `keyedArrayFilterHints`, `keyedArrayPositionHints`,
    `keyedArrayReorderHints`, `keyedArraySortHints`, `keyedArrayMappedRollingWindowChainHints`,
    `keyedArrayRollingWindowHints`, and `keyedArraySliceHints` report counts;
  - preserves the keyed-update speedup floor;
  - checks that scalar selection, Set membership, and Map lookups remain key-directed at scale;
  - compares dense hinted Set/Map updates with equivalent compiled snapshot controls;
  - requires separate single-row and contiguous-range removal speedup floors;
  - requires a mixed local-window reuse/reorder gate to remain at least 4× faster than React and
    1.5× faster than its compiled snapshot control; and
  - passes DOM correctness, React-relative regression, direct-delta, and normalized scalability
    gates;
- the packaged runtime, including a keyed-range component root, editable and interactive keyed-row
  events, row-local conditions, reorders, identity, selection, and hydration, is exercised
  separately with React 18.3 and React 19;
- unsupported list shapes, effects, refs, and unsupported dynamic component-island shapes remain
  on React without corrupting output.

#### Heavy example benchmark

The heavy example measures both a fixed 768-host-node tree with sparse bindings and a component
island beside a React-owned 768-node static component. Its compiler-off → compiler-on crossover run
measures deliberately favorable supported workloads.

An Apple M1 and Chromium 145 reference run measured these medians:

| Median                                | Without the compiler | With the compiler | Change                                                             |
| ------------------------------------- | -------------------- | ----------------- | ------------------------------------------------------------------ |
| Direct binding                        | `0.175 ms`           | `0.015 ms`        | 91.4% lower, or 11.7× faster, with zero added component executions |
| Component-island child-commit latency | `0.165 ms`           | `0.025 ms`        | 84.8% lower, or 6.6× faster                                        |

The component-island result separately includes the dependent child React render and verifies that
the static sibling and compiled owner add zero update executions. These are warm update-path
measurements, not page load, build, layout, paint, network, or general React performance claims.

Run the benchmark on target devices before using its timing as a product estimate. The more stable
structural result is zero owner and unchanged-sibling executions; direct bindings also avoid a
React commit, while a dependent component island still performs its required child commit.

### Recommended rollout

1. Start with `compiler: true` and confirm the application behaves normally.
2. Enable `report` to record coverage across the complete production build.
3. Change `onUnsupported` to `"warn"` to see fallback reasons while editing.
4. Add `"use no compiler"` to known React-owned boundaries when the reason is intentional.
5. Use annotation mode for components whose compiler ownership should be explicit.
6. Use annotation mode with `onUnsupported: "error"` when CI must enforce that selected components
   remain eligible.

The [`examples/react-compiler`](https://github.com/farming-labs/farm.js/tree/main/examples/react-compiler)
app contains batching, multiple-binding, common-syntax, calculated-style, controlled-form,
primitive-prop, automatic and explicit keyed-list, component-island, compiler-on/off, and
heavy-interaction experiments. The standalone starter intentionally keeps the first experience
focused.

## React-specific Farm.js APIs

Choose React when the application needs the complete built-in client layer:

- `Link`, `useRouter`, `useNavigation`, and scroll restoration;
- `useAction`, fetcher forms, mutations, and server-query hooks;
- `useTheme`, `useLocale`, translations, and the built-in auth hook;
- integration providers and generated integration UI;
- interactive islands inside Markdown pages, and the docs adapter;
- experimental React Server Components and optimized Strata boundaries.

Server APIs such as endpoints, server functions, middleware, storage, caching, observability, and
deployment use the same contracts described in the renderer overview.

## Production rendering

The React adapter uses `renderToPipeableStream` on Node deployment targets and
`renderToReadableStream` on edge targets. Farm.js resolves the matching React DOM server entry while
building the target and validates that the promised primitive is present. Static generation, ISR,
PPR, and ordinary dynamic rendering continue to follow route configuration rather than the
component extension.

See [Rendering Model](/docs/server-rendering) for rendering modes and
[Renderers](/docs/renderers) for the cross-renderer support matrix.
