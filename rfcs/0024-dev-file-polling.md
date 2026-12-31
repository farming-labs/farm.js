# Honor a request to poll files in development

## Problem

On macOS the watcher bundled with Vite can select FSEvents before it reads
`CHOKIDAR_USEPOLLING`. Setting the variable can then leave both flags on.
The native event handler still runs and edits can go missing on a busy volume.

## Decision

When `CHOKIDAR_USEPOLLING` is `1` or `true`, pass `usePolling` to Vite before
it creates the development watcher. This applies to both the default server and
the RSC plugin, which can start without the default server. Keep the app's watch options, including an
explicit polling choice or a disabled watcher. Leave production discovery alone.

Polling costs more filesystem reads. Keep it opt-in and let the existing watcher
own cleanup. If a restart fails after that watcher closes, recheck the config snapshot at
the last server's polling interval. Stop on the next edit or when the caller closes the
server. Unset the variable and restart the server to use its normal defaults.

## Verification

Start real development servers with the variable set and unset. Check the resolved
watch options, a disabled watcher and an explicit choice. Exercise file edits in the
development suites and verify that production discovery still disables watching.
