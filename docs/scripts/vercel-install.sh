#!/bin/sh
# Vercel's install step: install only what the farmjs.dev build uses. A plain
# `pnpm install` installs every workspace project, and Vercel then archives all of
# those node_modules folders into the build cache after each deploy.
#
# - `farmjs-docs...` selects the site and the workspace packages it depends on.
# - `farm-example-agent` is selected because src/app/api/examples/quote/route.ts
#   re-exports that example's route, which resolves `@farm.js/core` and `zod` from
#   the example's own folder.
# - pnpm 8 installs every project despite `--filter` while dedupe-peer-dependents
#   is on (pnpm/pnpm#6858). The lockfile is frozen, so turning it off changes no
#   resolved version.
set -eu
exec pnpm install --frozen-lockfile --config.dedupe-peer-dependents=false \
  --filter "farmjs-docs..." --filter farm-example-agent
