# Use the same client identity for request traces and analytics

Status: Implemented in [#3830](https://github.com/farming-labs/farm.js/pull/3830).

## Problem

A trace for a request from `MistralAI-User` can say `human` while Farm.js Infra reports
an agent. A missing or ambiguous header cannot establish that a human visited the app.
A shared history can also keep paths from an earlier development session after tracing stops.

## Decision

Keep `observability.tracing.classifyTraffic` off by default. Use the request identity
from `classifyFarmClient`, including fetch metadata and MCP headers. Refine a recognized
AI crawler to `training-crawler` or `search-crawler` when its name belongs to that
`agent.crawlers` group. Preserve all other categories, including `unknown`. The
`robots.txt` policy and the client names used by analytics stay unchanged.

Attach the category and, for AI traffic, the known name to request spans in both modes.
Each development server with DevTools enabled collects its own history. Keep counts and the
last 100 completed requests, excluding DevTools and ignored paths. Discard the history
on reconfiguration, reset or shutdown, including requests still running at that point.
Keep the recognized client name alongside each local record so a developer can
distinguish scripts and browsers without storing the raw User-Agent. A name is a
claim. It cannot establish the sender's identity or how the response was used.
Filtering and ranking use only these recent records. The session counter stays
independent of the filters. This adds no fields to production spans or analytics.
The public summary is empty when there is no single active server to report on.

## Alternatives and consequences

A second user-agent matcher misses clients that identify themselves through other headers.
Using a production environment variable to decide whether to save history can retain paths
when a server starts without that variable. Give the development server ownership instead.
Clients declare their identity. The labels are useful for diagnostics and grant no access.

## Verification

Check classification against analytics, preserve generated crawler rules, and exercise
disable, restart, concurrent requests, failures and the history limit. Test real request
spans in development and a Node production build. Inspect the DevTools view with real
requests at desktop and phone widths and verify production serves no DevTools endpoints.
