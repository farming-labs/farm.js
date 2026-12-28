# Keep the current page when a resource hint fails

Status: Implemented.

## Problem

A button can import an optional formatter and show plain text if the import fails.
The production bundler can add a module preload for the same file. When the file fails
to load, the browser reports a resource error on the link. Reloading in the capture
listener discards the document and unsaved input even if the import has a fallback.

## Decision

Keep classifying failed preload links as chunk errors for observers. A preload alone
does not request an automatic reload or spend the session guard. Let the consumer handle
the failed import. An unhandled import failure, a failed module script or an applied
stylesheet can still trigger the existing guarded recovery. Match link relations as
case-insensitive tokens, including a link that also applies a stylesheet.

## Consequences

Speculation cannot discard user input. An application that handles a rejected dynamic
import owns the fallback and any retry. Waiting a fixed time for the application to
handle the error would race with rendering and still reload an otherwise usable page.

## Verification

Use a production build with a guarded dynamic import and a draft input. Block the chunk,
check the plain text and the draft, then separately exercise unhandled import errors and
required resources. Verify that the first real failure can still use the recovery guard.
