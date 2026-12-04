#!/bin/sh
# Build the workspace packages the site runs on, plus the Prisma client, at the same time.
# They are independent: the CLI keeps @farm.js/core external, devtools imports only core's
# types, and webmcp emits with `tsc --noCheck`. Every build runs to the end, and the script
# fails if any of them failed.
set -u
pnpm --filter @farm.js/core build:runtime & core=$!
pnpm --filter @farm.js/cli build & cli=$!
pnpm --filter @farm.js/devtools build:runtime & devtools=$!
pnpm --filter @farm.js/webmcp build:runtime & webmcp=$!
pnpm run prisma:generate & prisma=$!
status=0
for pid in $core $cli $devtools $webmcp $prisma; do
  wait "$pid" || status=1
done
exit "$status"
