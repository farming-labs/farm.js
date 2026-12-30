# Honor a request to poll files in development

## Problem

On macOS the watcher bundled with Vite can select FSEvents before it reads
`CHOKIDAR_USEPOLLING`. Setting the variable can then leave both flags on.
The native event handler still runs and edits can go missing on a busy volume.

## Decision

When `CHOKIDAR_USEPOLLING` is `1` or `true`, pass `usePolling` to Vite before
it creates the development watcher. Keep the app's watch options, including an
explicit polling choice or a disabled watcher. Leave production discovery alone.

Polling costs more filesystem reads. Keep it opt-in and let the existing watcher
own cleanup. Unset the variable and restart the server to use its normal defaults.

## Verification

Start real development servers with the variable set and unset. Check the resolved
watch options, a disabled watcher and an explicit choice. Exercise file edits in the
development suites and verify that production discovery still disables watching.
