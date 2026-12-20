# Merge islands' shared client code by the routes that load it

Status: Implemented for islands mode's production web client. Replaces the
`experimental.clientChunkGroups` proposal in #3765, which asked the app to list the client modules
that start together.

## Problem

In islands mode the client build has one entry, and every island (client component) is a dynamic
entry. Rolldown makes one chunk per distinct set of entries that reach a module, so islands that
always render together on the same routes still split the code they share into a chunk per
combination of islands.

A large docs site in islands mode (Farm.js 0.2.12, React) loaded 150 to 350 script files per page:
353 requests on its home page, 248 on `/docs` and 288 on `/playground`, and 154 of the home page's
340 files were under 500 B brotli. Farm.js's default copies shared chunks under 32 KB into each
reader (`experimentalInlineCommonChunks`), but in islands mode a route loads several islands that
each carry their own copy of the same modules; on that site the copies grew first-load JavaScript
by about 5%, so it turned the default off.

Merging chunks by hand shows the size of the win and its two traps. Merging every chunk whose
first-load routes (sampled from 765 built pages) were identical, with
`includeDependenciesRecursively: false`, cut those pages to 192, 128 and 160 requests and 5% to 10%
less gzip. But the sampled signature missed lazy imports, so the search dialog, which imports one
member of a merged chunk, loaded the whole chunk (+12 KB), and it missed render states, so one route
loaded 158 KB more. With Rolldown's default `includeDependenciesRecursively: true`, merged groups
pulled in dependencies every route shares and one route grew by 413 KB.

## Design

The client build knows each island's routes before it chunks: the hydration plans list, for every
client route, the islands its page, layouts and route slots reach through server imports, stopping
at `"use client"` boundaries. `collectFarmIslandRoutes` turns that list into
`{ [islandModulePath]: routePatterns[] }`, plain data computed from the app's sources on each build.

`createFarmRouteChunkGroup` adds one `codeSplitting` group after islands mode's React group. On its
first `name(moduleId, context)` call it walks the module graph through `context.getModuleInfo` and
gives each module a signature:

- the union of the routes of the islands that reach it;
- each other dynamic entry (a lazy import, the client's own runtime chunks) that reaches it; and
- each entry (the client entry, the islands boot) that reaches it.

Modules with equal signatures share a chunk, named `routes-<hash of the signature>`. A route loads a
merged chunk only when its islands reach every module in it, and a lazy import loads one only when
it reaches every module in it, which closes both leaks of the sampled signature.

The walk follows bindings, as tree shaking does. A module that the bundler keeps runs and imports
what its import declarations name. A name asked of a module passes through its re-exports to the
module that declares it, so an island that imports one icon through a side-effect-free barrel
reaches that icon only. Import and export declarations are read from each module's code with
es-module-lexer and paired with `importedIds`, which Rolldown lists in the order the code first names
each specifier. When the code can't be read or the specifiers don't pair up, the walk follows every
import of that module, so a module's readers are never fewer than the bundler's.

The group captures a signature only when automatic chunking would have split it, that is when its
modules have two or more distinct sets of start points. Every other module stays with automatic
chunking and the 32 KB copy: entry and dynamic-entry modules, styles, React, Rolldown's runtime,
modules no island reaches, and signatures that would make the same chunk anyway. The group sets
`includeDependenciesRecursively: false`, so a module shared by more routes keeps its own signature
instead of joining a smaller set's chunk.

### When it runs

Only the production web client in islands mode, when the output is ES modules without
`preserveModules` and with strict execution order, which the plugin turns on. As with the copying,
an app that sets `codeSplitting`, `advancedChunks`, `manualChunks` or `inlineDynamicImports`, in its
config or from a Vite plugin, keeps its own split. The group is renderer-neutral; only the React
group is React-specific.

### Unknown readers

- A build that couldn't inspect a page or layout file may render any island anywhere, so it passes
  no routes and keeps automatic chunking.
- A docs adapter renders its routes under the app's layouts without a client route. Islands of the
  layouts and route slots that apply to such a route get no routes.
- Each URL of a dynamic route renders its own share of the islands its page reaches, so those
  islands get no routes either.
- An island without routes counts as a lazy entry: a chunk it loads holds only modules it reaches.

### Lazy readers with bounded routes

A lazy entry that can load only on routes that load a module anyway doesn't count in that module's
signature: on those routes, loading it fetches nothing the route's islands didn't. A dynamic route's
page island can load only on the client routes that reach it. A lazy import (`import()`) can load
only where one of its importers runs, which is bounded when each importer is an island with routes,
a page island of a dynamic route, or a module that only such readers and other bounded lazy entries
reach. An importer that an entry reaches, an island of a docs adapter's layouts, or a cycle of lazy
entries can load anywhere, and keeps its reader.

On a 765-page islands docs app, a docs page's library code was split by the dozens of samples,
docs components and dialogs that its catch-all docs page renders or that islands load with
`import()`. Bounding them cut the JavaScript files a page loads by 7 or 8 (a docs page 96 to 88,
the home page 129 to 122) and 3 to 8 KB brotli per page. The client-chunking benchmark, whose only
lazy import loads code no island shares, builds the same output.

### The 32 KB copy

The copy stays for the modules the group leaves. On the client-chunking benchmark in islands mode
(337 routes), dropping it when merging applies gave a route 67 script files at the median against
16 with it, and 15.0 KB more gzip at the median.

With route chunks, a copied chunk also has a bound on its repeats: it stays a file once its copies
beyond the first would add 32 KB (Rolldown's `maxDuplicatedSize`, the chunk's size times its extra
copies). Each island's chunk and route chunk that reads a shared chunk gets a copy, and a page that
loads several of them loads each copy. On a 765-page islands docs app, 524 pages loaded more
JavaScript with route chunks than without them before the bound, and 755 load less with it (median
13.0 KB brotli); the first-load JavaScript of all its docs pages together went from 1,362 KB gzip to
1,080 KB (1,119 KB at a 64 KB bound). On the client-chunking benchmark, a route preloads 26 files at
the median instead of 16, for 185.0 KB gzip instead of 182.0 KB, and the client output goes from
4.2 MB to 2.0 MB. Builds without route chunks keep the copy unbounded: there, the bound made the
benchmark's pages preload 33 files instead of 6 and load 17% more JavaScript.

## Results

On the client-chunking benchmark in islands mode (`benchmarks/client-chunking`, Apple M1, Chrome
159 over HTTP/1.1), against copying alone: 336 of 337 routes download less JavaScript (median
-109.6 KB gzip, 293.1 KB to 182.0 KB), each route preloads 3 more files at the median (13 to 16),
and hydration is 16% to 24% faster (mobile, heaviest route: 2,096 ms to 1,589 ms). These numbers
predate the bound on copies described above, which moves the median route to 26 files and 185.0 KB.
The fixture assigns components to pages at random, so it merges less than an app whose islands
render together.

### Islands that hydrate together

The islands themselves are dynamic entries, one file each. An island that hydrates on load
(`collectFarmEagerIslands`: `load` wherever it renders), that only the client's island loader
imports, and whose routes are known shares a file, `islands-<hash of its routes>`, with the other
such islands on the same routes. A route renders all of them, so it loads no code it didn't load
before; it makes one request for them instead of one each. Under strict execution order each
island's module still runs when its own import does. Islands that wait for `idle`, `visible` or
`interaction` keep their own files, so a merged file never makes one download earlier.

## Limits

- A route loads the code of every island it reaches statically, including an island that a
  particular response doesn't render (a conditional branch, a closed dialog).
- An island that hydrates late (`visible`, `idle`, `interaction`) can load a merged chunk earlier
  than its own modules would have, when an island that hydrates at load shares it. So can a lazy
  entry with bounded routes, which loads the merged chunk the route's islands would load.
- A module that the bundler keeps for another reader counts as run by every importer, so a mixed
  module (its own code plus re-exports) can add its whole import list to an importer's reach. That
  only widens a signature: the affected module may load on a route that doesn't need it.
- A side-effectful module re-exported (`export *`) by a module that runs is not followed.
- Editing one member of a merged chunk changes that chunk's file for every route that loads it.

## Alternatives

- **An app-declared list of modules that start together** (#3765). Correct only when the app lists
  every startup state, and nothing checks it. The hydration plans already know each island's routes.
- **Route sets sampled from built HTML.** Misses lazy imports and render states (both leaks above),
  and needs a built and crawled app.
- **Dropping the 32 KB copy in islands mode.** Measured above: more requests and more bytes.
