# Group shared client modules with the same startup requirements

Status: Experimental, opt-in.

## Problem

A page loads two client entries together. The first reads a set of small modules. The
second loads actions on demand, each reading a different one of those modules. Automatic
splitting can put each shared module in its own file. Grouping all of them by package can
make a single action pay for every other action on a page that loads only the second entry.

## Decision

An app can declare which client modules start together in `experimental.clientChunkGroups`.
Resolve the paths against the project root. Create the Rolldown group inside the production
web client build, after app groups. This leaves the configuration as data the whole-build
cache can fingerprint. Putting a callback in the app's Vite config disables that cache.
List every alternative, including an entry that sometimes starts alone. This is an explicit
contract like a manual split. Farm.js cannot infer these sets from a sample of HTML responses.

Use only the current build's graph. Group side-effect-free ES module leaves whose direct
eager readers all have identical startup sets. Each leaf can have one additional lazy reader.
Rolldown must still count at least two readers after tree shaking, so at least one eager
reader remains. Check that every way to load the action starts an eager reader too.
Keep other entries, unlisted importers, styles, virtual modules, renderer packages and
uncertain ownership out of the group.
Never pull dependencies into it recursively. Respect the existing inline threshold so the
group cannot turn a leaf that already inlines into a separate request. Limit each leaf to
64 KiB and ask the bundler to split groups above 128 KiB to bound cache invalidation.
The bundler keeps control of module identity and evaluation.

## Alternatives and limits

A previous build's manifest can miss a conditional render or refer to a stale module.
Running another client build to collect a profile repeats transforms and plugin effects.
Neither is needed for this narrower rule. An app that cannot enumerate its startup states
should keep automatic splitting. A change to one leaf can invalidate the combined file.

The default web split, mobile build, server rendering, route preloads and development server
do not need new behavior. Verify the emitted files and lazy entry points before considering
any wider default.
